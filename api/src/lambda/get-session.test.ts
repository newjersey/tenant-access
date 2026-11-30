import type { APIGatewayProxyEvent } from "aws-lambda";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findSessionMock } = vi.hoisted(() => ({ findSessionMock: vi.fn() }));

vi.mock("./property-manager-sessions.js", () => ({ findSession: findSessionMock }));

let getSession: typeof import("./get-session.js");

const makeEvent = (cookie?: string, origin?: string) =>
  ({ headers: { Cookie: cookie, origin } }) as unknown as APIGatewayProxyEvent;

const body = async (event: APIGatewayProxyEvent) =>
  JSON.parse((await getSession.handler(event)).body);

describe("get-session handler", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("ALLOWED_ORIGINS", "https://app.example.gov");
    findSessionMock.mockResolvedValue(undefined);

    vi.resetModules();
    getSession = await import("./get-session.js");
  });

  it("reports signed in with the email of a live session", async () => {
    findSessionMock.mockResolvedValue({
      propertyManagerId: "pm-1",
      email: "pat@example.com",
      expiresAt: new Date(),
    });

    expect(await body(makeEvent("other=1; session=token-1"))).toEqual({
      signedIn: true,
      email: "pat@example.com",
    });
    expect(findSessionMock).toHaveBeenCalledWith("token-1");
  });

  it("reports signed out for an unknown or expired token", async () => {
    expect(await body(makeEvent("session=stale"))).toEqual({ signedIn: false });
  });

  it("reports signed out without a database lookup when there's no session cookie", async () => {
    expect(await body(makeEvent())).toEqual({ signedIn: false });
    expect(findSessionMock).not.toHaveBeenCalled();
  });

  it("never caches the response", async () => {
    const result = await getSession.handler(makeEvent());

    expect(result.headers?.["Cache-Control"]).toBe("no-store");
  });

  it("lets allowed origins read the session with credentials", async () => {
    const allowed = await getSession.handler(makeEvent(undefined, "https://app.example.gov"));
    const other = await getSession.handler(makeEvent(undefined, "https://evil.example"));

    expect(allowed.headers).toMatchObject({
      "Access-Control-Allow-Origin": "https://app.example.gov",
      "Access-Control-Allow-Credentials": "true",
    });
    expect(other.headers).not.toHaveProperty("Access-Control-Allow-Origin");
    expect(other.headers).not.toHaveProperty("Access-Control-Allow-Credentials");
  });

  it("uses a replacement lookup, like the dev server's", async () => {
    getSession.setSessionLookup(async () => ({
      propertyManagerId: "local",
      email: "local@example.com",
      expiresAt: new Date(),
    }));

    expect(await body(makeEvent("session=anything"))).toEqual({
      signedIn: true,
      email: "local@example.com",
    });
    expect(findSessionMock).not.toHaveBeenCalled();
  });
});
