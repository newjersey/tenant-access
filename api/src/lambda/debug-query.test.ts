import { beforeEach, describe, expect, it, vi } from "vitest";
import { handler } from "./debug-query.js";

const { getClientMock, queryMock, endMock, s3SendMock } = vi.hoisted(() => ({
  getClientMock: vi.fn(),
  queryMock: vi.fn(),
  endMock: vi.fn(),
  s3SendMock: vi.fn(),
}));

vi.mock("./db.js", () => ({
  getClient: getClientMock,
}));

vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send = s3SendMock;
  },
  PutObjectCommand: class {
    constructor(public input: { Bucket: string; Key: string; Body: string }) {}
  },
}));

const sampleRow = { uid: 1002997, city: "Jersey City" };
const bigRow = { blob: "x".repeat(6 * 1024 * 1024) };

describe("debug-query handler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BUCKET_NAME = "test-bucket";
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    // getClient resolves to a connected client stub.
    getClientMock.mockResolvedValue({ query: queryMock, end: endMock });
    queryMock.mockResolvedValue({ rowCount: 1, rows: [sampleRow] });
    endMock.mockResolvedValue(undefined);
    s3SendMock.mockResolvedValue({});
  });

  it("requires sql, without connecting", async () => {
    const result = await handler();

    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body).error).toMatch(/"sql"/);
    expect(getClientMock).not.toHaveBeenCalled();
  });

  it("runs the sql in a read-only transaction and returns small results directly", async () => {
    const result = await handler({ sql: "SELECT 1" });

    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ success: true, count: 1, rows: [sampleRow] });
    expect(queryMock.mock.calls.map(([query]) => query)).toEqual([
      "BEGIN READ ONLY",
      "SET LOCAL statement_timeout = '30s'",
      { name: "debug-query", text: "SELECT 1" },
      "ROLLBACK",
    ]);
    expect(s3SendMock).not.toHaveBeenCalled();
    expect(endMock).toHaveBeenCalledOnce();
  });

  it("writes results too big to return to S3 and returns their location", async () => {
    queryMock.mockResolvedValue({ rowCount: 1, rows: [bigRow] });

    const result = await handler({ sql: "SELECT big" });

    const body = JSON.parse(result.body);
    expect(result.statusCode).toBe(200);
    expect(body).toMatchObject({ success: true, count: 1 });
    expect(body).not.toHaveProperty("rows");
    expect(body.location).toMatch(/^s3:\/\/test-bucket\/query-results\/.+\.json$/);

    const { input } = s3SendMock.mock.calls[0][0];
    expect(`s3://${input.Bucket}/${input.Key}`).toBe(body.location);
    expect(JSON.parse(input.Body)).toEqual([bigRow]);
    expect(queryMock).toHaveBeenLastCalledWith("ROLLBACK");
    expect(endMock).toHaveBeenCalledOnce();
  });

  it("returns a 500 with the message, and still rolls back and closes, when the query fails", async () => {
    queryMock.mockImplementation(async (query) => {
      if (typeof query === "object") throw new Error('relation "nope" does not exist');
      return {};
    });

    const result = await handler({ sql: "SELECT * FROM nope" });

    expect(result.statusCode).toBe(500);
    expect(JSON.parse(result.body)).toEqual({
      success: false,
      error: 'relation "nope" does not exist',
    });
    expect(queryMock).toHaveBeenLastCalledWith("ROLLBACK");
    expect(endMock).toHaveBeenCalledOnce();
  });

  it("fails loudly without a bucket to write big results to", async () => {
    delete process.env.BUCKET_NAME;

    await expect(handler({ sql: "SELECT 1" })).rejects.toThrow("BUCKET_NAME is not set");
  });
});
