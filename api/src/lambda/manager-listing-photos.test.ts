import type { APIGatewayProxyEvent } from "aws-lambda";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findSessionMock, queryMock, sendMock } = vi.hoisted(() => ({
  findSessionMock: vi.fn(),
  queryMock: vi.fn(),
  sendMock: vi.fn(),
}));

vi.mock("./property-manager-sessions.js", () => ({ findSession: findSessionMock }));
vi.mock("./db.js", () => ({ getPool: async () => ({ query: queryMock }) }));
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send = sendMock;
  },
  PutObjectCommand: class {
    kind = "put";
    constructor(public input: Record<string, unknown>) {}
  },
  DeleteObjectCommand: class {
    kind = "delete";
    constructor(public input: Record<string, unknown>) {}
  },
}));

const ORIGIN = "https://app.example.gov";
const RESIDENT_ID = "resident-1";
const UID = "100000000";
const FILE = "0b9f3c1e-8d2a-4c6b-9e1f-2a3b4c5d6e7f.jpg";
const KEY = `photos/${UID}/${FILE}`;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const WEBP = Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 ", "latin1");

let module: typeof import("./manager-listing-photos.js");

interface Call {
  origin?: string;
  cookie?: string;
  uid?: string;
  file?: string;
  body?: Buffer;
  base64?: boolean;
}

const call = async (
  method: string,
  { origin = ORIGIN, cookie = "session=token-1", uid = UID, file, body, base64 = true }: Call = {},
) => {
  const event = {
    httpMethod: method,
    headers: { Cookie: cookie, Origin: origin },
    pathParameters: { uid, ...(file === undefined ? {} : { file }) },
    body: body === undefined ? null : body.toString(base64 ? "base64" : "latin1"),
    isBase64Encoded: body !== undefined && base64,
  } as unknown as APIGatewayProxyEvent;
  const response = await module.handler(event);
  return { ...response, json: JSON.parse(response.body) };
};

// Answers each query by what it does, so tests only spell out what they care about
const mockQueries = ({
  count = [{ count: 0 }] as unknown[],
  append = [{ photoKeys: [KEY] }] as unknown[],
  remove = [{ photoKeys: [] }] as unknown[],
} = {}) =>
  queryMock.mockImplementation(async (sql: string) => {
    if (sql.includes("array_append")) return { rows: append };
    if (sql.includes("array_remove")) return { rows: remove };
    return { rows: count };
  });

const sent = (kind: string) =>
  sendMock.mock.calls.map(([command]) => command).filter((command) => command.kind === kind);

describe("manager-listing-photos handler", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("ALLOWED_ORIGINS", ORIGIN);
    vi.stubEnv("IMAGES_BUCKET_NAME", "images-bucket");
    vi.spyOn(console, "error").mockImplementation(() => {});
    findSessionMock.mockResolvedValue({ residentId: RESIDENT_ID, email: "pat@example.com" });
    sendMock.mockResolvedValue({});
    mockQueries();

    // ALLOWED_ORIGINS is read once at module load, so import after stubbing it
    vi.resetModules();
    module = await import("./manager-listing-photos.js");
  });

  describe("sniffImage", () => {
    it.each([
      ["a JPEG", JPEG, { ext: "jpg", contentType: "image/jpeg" }],
      ["a PNG", PNG, { ext: "png", contentType: "image/png" }],
      ["a WebP", WEBP, { ext: "webp", contentType: "image/webp" }],
    ])("recognizes %s by its bytes", (_, bytes, expected) => {
      expect(module.sniffImage(bytes)).toEqual(expected);
    });

    it.each([
      ["an SVG", Buffer.from("<svg onload=alert(1)>")],
      ["a GIF", Buffer.from("GIF89a")],
      ["nothing", Buffer.alloc(0)],
    ])("refuses %s", (_, bytes) => {
      expect(module.sniffImage(bytes)).toBeNull();
    });
  });

  it("stores an upload under a random name in the bucket, then appends its key", async () => {
    mockQueries({ append: [{ photoKeys: ["photos/100000000/old.jpg", KEY] }] });

    const result = await call("POST", { body: JPEG });

    expect(result.statusCode).toBe(201);
    expect(result.json).toEqual({ success: true, photoKeys: ["photos/100000000/old.jpg", KEY] });
    const [put] = sent("put");
    expect(put.input).toEqual({
      Bucket: "images-bucket",
      Key: expect.stringMatching(/^photos\/100000000\/[0-9a-f-]{36}\.jpg$/),
      Body: JPEG,
      ContentType: "image/jpeg",
      CacheControl: "public, max-age=31536000, immutable",
    });
    const append = queryMock.mock.calls.find(([sql]) => sql.includes("array_append"));
    expect(append?.[1]).toEqual([100000000, RESIDENT_ID, put.input.Key, 20]);
  });

  it.each([
    ["isn't base64, so wasn't sent as an image", JPEG, false, 415],
    ["isn't a JPEG, PNG, or WebP", Buffer.from("<svg onload=alert(1)>"), true, 415],
    ["is over 4 MB", Buffer.concat([JPEG, Buffer.alloc(4 * 1024 * 1024)]), true, 413],
  ])("refuses a body that %s without querying or storing", async (_, body, base64, status) => {
    const result = await call("POST", { body, base64 });

    expect(result.statusCode).toBe(status);
    expect(queryMock).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("refuses an empty body", async () => {
    expect((await call("POST")).statusCode).toBe(415);
  });

  it("404s a listing the manager doesn't own, without storing anything", async () => {
    mockQueries({ count: [] });

    expect((await call("POST", { body: JPEG })).statusCode).toBe(404);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("409s a listing that already has 20 photos, without storing anything", async () => {
    mockQueries({ count: [{ count: 20 }] });

    const result = await call("POST", { body: JPEG });

    expect(result.statusCode).toBe(409);
    expect(result.json.success).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("deletes its own object when another upload takes the last slot first", async () => {
    mockQueries({ count: [{ count: 19 }], append: [] });

    const result = await call("POST", { body: JPEG });

    expect(result.statusCode).toBe(409);
    expect(sent("delete").map((command) => command.input)).toEqual([
      { Bucket: "images-bucket", Key: sent("put")[0].input.Key },
    ]);
  });

  it("removes a photo from the listing, then from the bucket", async () => {
    const result = await call("DELETE", { file: FILE });

    expect(result.statusCode).toBe(200);
    expect(result.json).toEqual({ success: true, photoKeys: [] });
    expect(queryMock.mock.calls[0][1]).toEqual([100000000, RESIDENT_ID, KEY]);
    expect(sent("delete").map((command) => command.input)).toEqual([
      { Bucket: "images-bucket", Key: KEY },
    ]);
  });

  it("404s removing a photo that isn't on the manager's listing", async () => {
    mockQueries({ remove: [] });

    expect((await call("DELETE", { file: FILE })).statusCode).toBe(404);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a path", "../../other/listing.jpg"],
    ["the wrong extension", "0b9f3c1e-8d2a-4c6b-9e1f-2a3b4c5d6e7f.gif"],
    ["no file", undefined],
  ])("404s removing %s without a query", async (_, file) => {
    expect((await call("DELETE", { file })).statusCode).toBe(404);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it.each([
    ["another origin", "https://other.nj.gov"],
    ["no origin", ""],
  ])("403s a request from %s before looking at the session", async (_, origin) => {
    expect((await call("POST", { origin, body: JPEG })).statusCode).toBe(403);
    expect(findSessionMock).not.toHaveBeenCalled();
  });

  it.each([
    ["no session cookie", ""],
    ["an unknown or expired session", "session=token-1"],
  ])("401s with %s, without touching anything", async (_, cookie) => {
    findSessionMock.mockResolvedValue(undefined);

    expect((await call("POST", { cookie, body: JPEG })).statusCode).toBe(401);
    expect(queryMock).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("404s a malformed uid without a query", async () => {
    expect((await call("POST", { uid: "12abc", body: JPEG })).statusCode).toBe(404);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("405s a method it doesn't serve", async () => {
    expect((await call("GET")).statusCode).toBe(405);
  });

  it("returns a generic 500 when S3 fails, without leaking the error", async () => {
    sendMock.mockRejectedValue(new Error("AccessDenied: images-bucket"));

    const result = await call("POST", { body: JPEG });

    expect(result.statusCode).toBe(500);
    expect(result.body).not.toContain("images-bucket");
    expect(console.error).toHaveBeenCalled();
  });
});
