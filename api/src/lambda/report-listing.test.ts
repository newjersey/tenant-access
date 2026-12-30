import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendMock } = vi.hoisted(() => ({ sendMock: vi.fn() }));

vi.mock("@aws-sdk/client-sns", () => ({
  SNSClient: class {
    send = sendMock;
  },
  PublishCommand: class {
    input: unknown;
    constructor(input: unknown) {
      this.input = input;
    }
  },
}));

const ALLOWED_ORIGIN = "http://localhost:5173";
const TOPIC_ARN = "arn:aws:sns:us-east-1:123456789012:FraudReports";
const VALID = { comments: "  They asked for a deposit by wire.  ", homepage: "", elapsedMs: 8000 };

let handler: typeof import("./report-listing.js").handler;

const invoke = async (uid: string | undefined, body: unknown, origin = ALLOWED_ORIGIN) =>
  (await handler({
    pathParameters: uid === undefined ? null : { uid },
    headers: { Origin: origin },
    body: typeof body === "string" ? body : JSON.stringify(body),
  } as unknown as APIGatewayProxyEvent)) as APIGatewayProxyResult;

const published = () => {
  const [command] = sendMock.mock.calls[0] as [{ input: Record<string, string> }];
  return command.input;
};

describe("report-listing handler", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv("ALLOWED_ORIGINS", ALLOWED_ORIGIN);
    vi.stubEnv("REPORTS_TOPIC_ARN", TOPIC_ARN);
    vi.stubEnv("APP_URL", "https://app.example.com");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    sendMock.mockResolvedValue({ MessageId: "m-1" });

    vi.resetModules();
    ({ handler } = await import("./report-listing.js"));
  });

  it("emails staff the trimmed comments with a link to the listing", async () => {
    const result = await invoke("123", VALID);

    expect(result.statusCode).toBe(202);
    expect(result.headers).toMatchObject({
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    });
    expect(published()).toMatchObject({
      TopicArn: TOPIC_ARN,
      Subject: "Fraud report for listing 123",
    });
    expect(published().Message).toContain("https://app.example.com/listings/123");
    expect(published().Message).toMatch(/\nThey asked for a deposit by wire\.$/);
  });

  it.each([
    ["non-numeric", "abc"],
    ["missing", undefined],
  ])("returns 404 for a %s uid without sending", async (_label, uid) => {
    const result = await invoke(uid, VALID);

    expect(result.statusCode).toBe(404);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it.each([
    ["is not JSON", "not json"],
    ["is not an object", "42"],
  ])("returns 400 when the body %s", async (_label, body) => {
    const result = await invoke("123", body);

    expect(result.statusCode).toBe(400);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it.each([
    ["blank", "   "],
    ["under three words", "scam listing"],
    ["not a string", 42],
    ["over 2000 characters", `word ${"x".repeat(2000)}`],
  ])("returns 400 when comments are %s", async (_label, comments) => {
    const result = await invoke("123", { ...VALID, comments });

    expect(result.statusCode).toBe(400);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it.each([
    ["the honeypot is filled in", { homepage: "https://spam.example" }],
    ["the honeypot is missing", { homepage: undefined }],
    ["it arrives too soon after the form opened", { elapsedMs: 1200 }],
    ["it has no elapsed time", { elapsedMs: "8000" }],
  ])("pretends to accept, without sending, when %s", async (_label, overrides) => {
    const result = await invoke("123", { ...VALID, ...overrides });

    expect(result.statusCode).toBe(202);
    expect(JSON.parse(result.body)).toEqual({ success: true });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("returns 500 when SNS fails", async () => {
    sendMock.mockRejectedValue(new Error("boom"));

    const result = await invoke("123", VALID);

    expect(result.statusCode).toBe(500);
    expect(console.error).toHaveBeenCalled();
  });
});
