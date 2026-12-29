import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { oidc } = vi.hoisted(() => ({
  oidc: {
    discovery: vi.fn(async () => ({ issuer: "fake" })),
    enableNonRepudiationChecks: vi.fn(),
    randomPKCECodeVerifier: vi.fn(() => "verifier"),
    randomState: vi.fn(() => "state"),
    randomNonce: vi.fn(() => "nonce"),
    calculatePKCECodeChallenge: vi.fn(async () => "challenge"),
    buildAuthorizationUrl: vi.fn(() => new URL("https://idp.test/authorize")),
    authorizationCodeGrant: vi.fn(),
    buildEndSessionUrl: vi.fn(() => new URL("https://idp.test/logout")),
  },
}));

const { sendMock, invokeMock } = vi.hoisted(() => ({ sendMock: vi.fn(), invokeMock: vi.fn() }));

vi.mock("openid-client", () => oidc);

vi.mock("@aws-sdk/client-secrets-manager", () => ({
  SecretsManagerClient: class {
    send = sendMock;
  },
  GetSecretValueCommand: class {
    input: unknown;
    constructor(input: unknown) {
      this.input = input;
    }
  },
}));

vi.mock("@aws-sdk/client-lambda", () => ({
  LambdaClient: class {
    send = invokeMock;
  },
  InvokeCommand: class {
    input: unknown;
    constructor(input: unknown) {
      this.input = input;
    }
  },
}));

let auth: typeof import("./auth.js");

const NOW = new Date("2026-11-30T12:00:00.000Z");
const NOW_SECONDS = NOW.getTime() / 1000;
const RESIDENT_ID = "00000000-0000-4000-8000-000000000001";

// Shaped like a real ProfileNJ Sandbox ID token, with a one-hour exp
const VERIFIED_CLAIMS = {
  "https://profile.nj.gov/claims/resident_id": RESIDENT_ID,
  iss: "https://idp.test/",
  sub: "auth0|user-1",
  email: "pat@example.com",
  email_verified: true,
  phone_number: "+16095550100",
  exp: NOW_SECONDS + 3600,
};

const makeEvent = (
  cookie?: string,
  query: Record<string, string> = {},
  headers: Record<string, string> = {},
) =>
  ({
    headers: { Cookie: cookie, ...headers },
    queryStringParameters: query,
  }) as unknown as APIGatewayProxyEvent;

const setCookies = (result: APIGatewayProxyResult) =>
  (result.multiValueHeaders?.["Set-Cookie"] ?? []) as string[];

const cookieValue = (result: APIGatewayProxyResult, name: string) =>
  setCookies(result).find((cookie) => cookie.startsWith(`${name}=`));

// What the browser would send back after login sets its cookies
const loginCookies = (result: APIGatewayProxyResult) =>
  setCookies(result)
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

// What Lambda's Invoke API returns: a JSON payload, plus FunctionError if the handler threw
const invokeResult = (body: unknown, functionError?: string) => ({
  FunctionError: functionError,
  Payload: { transformToString: () => JSON.stringify(body) },
});

const invokedRequests = () =>
  invokeMock.mock.calls.map(([command]) => ({
    ...command.input,
    Payload: JSON.parse(command.input.Payload),
  }));

const signIn = async (claims: Record<string, unknown> | undefined, returnTo?: string) => {
  oidc.authorizationCodeGrant.mockResolvedValue({ claims: () => claims });
  const query: Record<string, string> = returnTo === undefined ? {} : { returnTo };
  const cookies = loginCookies(await auth.login(makeEvent(undefined, query)));
  return auth.callback(makeEvent(cookies, { code: "abc", state: "state" }));
};

describe("auth handlers", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("OIDC_ISSUER", "https://idp.test/");
    vi.stubEnv("OIDC_CLIENT_ID", "client");
    vi.stubEnv("OIDC_CLIENT_SECRET", "secret");
    vi.stubEnv("OIDC_REDIRECT_URI", "http://localhost:5173/auth/callback");
    vi.stubEnv("APP_URL", "http://localhost:5173");
    vi.stubEnv("SESSION_STORE_FUNCTION", "session-store");
    invokeMock.mockResolvedValue(invokeResult({ token: "token-1" }));
    vi.spyOn(console, "error").mockImplementation(() => {});

    vi.resetModules();
    auth = await import("./auth.js");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("redirects to the IdP with PKCE, state, and nonce, and remembers them in a cookie", async () => {
    const result = await auth.login();

    expect(result.statusCode).toBe(302);
    expect(result.headers?.Location).toBe("https://idp.test/authorize");
    expect(oidc.buildAuthorizationUrl).toHaveBeenCalledWith(expect.anything(), {
      redirect_uri: "http://localhost:5173/auth/callback",
      scope: "openid email phone",
      code_challenge: "challenge",
      code_challenge_method: "S256",
      state: "state",
      nonce: "nonce",
    });
    expect(setCookies(result)).toEqual([
      "code_verifier=verifier; Path=/; HttpOnly; SameSite=Lax; Max-Age=600",
      "state=state; Path=/; HttpOnly; SameSite=Lax; Max-Age=600",
      "nonce=nonce; Path=/; HttpOnly; SameSite=Lax; Max-Age=600",
      "return_to=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
    ]);
  });

  it("asks ProfileNJ for its create-account form on sign up", async () => {
    await auth.login(makeEvent(undefined, { screen_hint: "signup" }));

    expect(oidc.buildAuthorizationUrl).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ screen_hint: "signup" }),
    );
  });

  it("passes no other screen_hint through to ProfileNJ", async () => {
    await auth.login(makeEvent(undefined, { screen_hint: "login" }));

    expect(oidc.buildAuthorizationUrl).toHaveBeenCalledWith(
      expect.anything(),
      expect.not.objectContaining({ screen_hint: expect.anything() }),
    );
  });

  it("discovers the IdP once across requests, and verifies ID token signatures", async () => {
    await auth.login();
    await auth.login();

    expect(oidc.discovery).toHaveBeenCalledTimes(1);
    expect(oidc.discovery).toHaveBeenCalledWith(new URL("https://idp.test/"), "client", "secret");
    expect(oidc.enableNonRepudiationChecks).toHaveBeenCalledWith({ issuer: "fake" });
  });

  it("marks cookies Secure when the app is served over https", async () => {
    vi.stubEnv("APP_URL", "https://example.gov");
    vi.stubEnv("OIDC_REDIRECT_URI", "https://api.example.gov/auth/callback");

    expect(setCookies(await auth.login())[0]).toMatch(/; Secure$/);
  });

  it("fails loudly when configuration is missing", async () => {
    vi.stubEnv("OIDC_ISSUER", "");

    await expect(auth.login()).rejects.toThrow("OIDC_ISSUER is not set");
  });

  it("exchanges the code, starts a session that ends with the ID token, and sets its token", async () => {
    const result = await signIn(VERIFIED_CLAIMS);

    expect(oidc.authorizationCodeGrant).toHaveBeenCalledWith(
      expect.anything(),
      new URL("http://localhost:5173/auth/callback?code=abc&state=state"),
      {
        pkceCodeVerifier: "verifier",
        expectedState: "state",
        expectedNonce: "nonce",
        idTokenExpected: true,
      },
    );
    expect(invokedRequests()).toEqual([
      {
        FunctionName: "session-store",
        Payload: {
          action: "start",
          claims: {
            residentId: RESIDENT_ID,
            email: "pat@example.com",
            phoneNumber: "+16095550100",
          },
          expiresAt: "2026-11-30T13:00:00.000Z",
        },
      },
    ]);
    expect(result.headers?.Location).toBe("http://localhost:5173/listing-management-dashboard");
    expect(setCookies(result)).toEqual([
      "code_verifier=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
      "state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
      "nonce=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
      "return_to=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
      "session=token-1; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600",
    ]);
  });

  it("returns to the manager page that sent them to sign in", async () => {
    const result = await signIn(VERIFIED_CLAIMS, "/listing-management-dashboard/100000000/edit/");

    expect(result.headers?.Location).toBe(
      "http://localhost:5173/listing-management-dashboard/100000000/edit/",
    );
  });

  it.each([
    "//evil.example",
    "/\\evil.example",
    "https://evil.example/listing-management-dashboard",
    "/listing-management-dashboard/../search",
    "/listing-management-dashboard?next=//evil.example",
    "/listing-management-dashboardx",
    "/search",
  ])("ignores a returnTo of %s and lands on the dashboard", async (returnTo) => {
    const result = await signIn(VERIFIED_CLAIMS, returnTo);

    expect(result.headers?.Location).toBe("http://localhost:5173/listing-management-dashboard");
  });

  it("follows ProfileNJ's expiration", async () => {
    const result = await signIn({ ...VERIFIED_CLAIMS, exp: NOW_SECONDS + 24 * 60 * 60 });

    expect(invokedRequests()[0].Payload.expiresAt).toBe("2026-12-01T12:00:00.000Z");
    expect(cookieValue(result, "session")).toMatch(/Max-Age=86400$/);
  });

  it.each([
    [
      "no resident_id",
      { ...VERIFIED_CLAIMS, "https://profile.nj.gov/claims/resident_id": undefined },
    ],
    ["no email", { ...VERIFIED_CLAIMS, email: undefined }],
    ["an unverified email", { ...VERIFIED_CLAIMS, email_verified: false }],
    ["no email_verified", { ...VERIFIED_CLAIMS, email_verified: undefined }],
    ["no phone_number", { ...VERIFIED_CLAIMS, phone_number: undefined }],
  ])("does not start a session when the ID token has %s", async (_, claims) => {
    const result = await signIn(claims);

    expect(invokeMock).not.toHaveBeenCalled();
    expect(cookieValue(result, "session")).toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });

  it.each([
    ["throws", () => invokeMock.mockResolvedValue(invokeResult({}, "Unhandled"))],
    ["can't be reached", () => invokeMock.mockRejectedValue(new Error("network down"))],
    ["returns no token", () => invokeMock.mockResolvedValue(invokeResult({}))],
  ])("does not start a session when the session store %s", async (_, arrange) => {
    arrange();
    const result = await signIn(VERIFIED_CLAIMS);

    expect(result.headers?.Location).toBe("http://localhost:5173/listing-management?signin=failed");
    expect(cookieValue(result, "session")).toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });

  it("does not start a session when the token response has no ID token", async () => {
    const result = await signIn(undefined);

    expect(cookieValue(result, "session")).toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });

  it("does not start a session when the code exchange fails", async () => {
    oidc.authorizationCodeGrant.mockRejectedValue(new Error("state mismatch"));
    const cookies = loginCookies(await auth.login());
    const result = await auth.callback(makeEvent(cookies, { code: "abc", state: "other" }));

    expect(result.headers?.Location).toBe("http://localhost:5173/listing-management?signin=failed");
    expect(cookieValue(result, "session")).toBeUndefined();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("ignores a callback when there's no login cookies", async () => {
    const result = await auth.callback(makeEvent(undefined, { code: "abc" }));

    expect(result.headers?.Location).toBe("http://localhost:5173/listing-management?signin=failed");
    expect(oidc.authorizationCodeGrant).not.toHaveBeenCalled();
  });

  it("ends the stored session, clears the cookie, and redirects to the IdP's end-session endpoint on logout", async () => {
    const result = await auth.logout(makeEvent("session=token-1"));

    expect(invokedRequests()).toEqual([
      { FunctionName: "session-store", Payload: { action: "end", token: "token-1" } },
    ]);
    expect(oidc.buildEndSessionUrl).toHaveBeenCalledWith(expect.anything(), {
      post_logout_redirect_uri: "http://localhost:5173",
    });
    expect(result.headers?.Location).toBe("https://idp.test/logout");
    expect(setCookies(result)).toEqual(["session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"]);
  });

  it("logs out without the session store when there's no session cookie", async () => {
    const result = await auth.logout(makeEvent());

    expect(invokeMock).not.toHaveBeenCalled();
    expect(result.headers?.Location).toBe("https://idp.test/logout");
  });

  it("still logs out of ProfileNJ when ending the stored session fails", async () => {
    invokeMock.mockRejectedValue(new Error("network down"));

    const result = await auth.logout(makeEvent("session=token-1"));

    expect(result.headers?.Location).toBe("https://idp.test/logout");
    expect(setCookies(result)).toEqual(["session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"]);
    expect(console.error).toHaveBeenCalled();
  });

  it("uses a replacement session store, like the dev server's", async () => {
    const start = vi.fn(async () => "local-token");
    const end = vi.fn(async () => {});
    auth.setSessionStore({ start, end });

    const result = await signIn(VERIFIED_CLAIMS);
    await auth.logout(makeEvent("session=local-token"));

    expect(cookieValue(result, "session")).toMatch(/^session=local-token;/);
    expect(start).toHaveBeenCalledWith(
      { residentId: RESIDENT_ID, email: "pat@example.com", phoneNumber: "+16095550100" },
      new Date("2026-11-30T13:00:00.000Z"),
    );
    expect(end).toHaveBeenCalledWith("local-token");
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("dispatches each API Gateway resource to its route", async () => {
    const event = (resource: string) => ({ ...makeEvent(), resource }) as APIGatewayProxyEvent;
    const location = async (resource: string) =>
      (await auth.handler(event(resource))).headers?.Location;

    expect(await location("/auth/login")).toBe("https://idp.test/authorize");
    expect(await location("/auth/callback")).toBe(
      "http://localhost:5173/listing-management?signin=failed",
    );
    expect(await location("/auth/logout")).toBe("https://idp.test/logout");
  });

  describe("when deployed, without the client secret in the environment", () => {
    beforeEach(() => {
      vi.stubEnv("OIDC_CLIENT_SECRET", "");
      vi.stubEnv("AUTH_SECRET_ARN", "arn:aws:secretsmanager:us-east-1:123:secret:auth");
    });

    it("reads it from Secrets Manager once", async () => {
      sendMock.mockResolvedValue({
        SecretString: JSON.stringify({ clientSecret: "from-sm" }),
      });

      await auth.login();
      await auth.login();

      expect(sendMock).toHaveBeenCalledTimes(1);
      expect(sendMock.mock.calls[0][0].input).toEqual({
        SecretId: "arn:aws:secretsmanager:us-east-1:123:secret:auth",
      });
      expect(oidc.discovery).toHaveBeenCalledWith(expect.anything(), "client", "from-sm");
    });

    it("fails, then retries, while the client secret has not been filled in", async () => {
      sendMock.mockResolvedValueOnce({ SecretString: JSON.stringify({ clientSecret: "" }) });
      await expect(auth.login()).rejects.toThrow("Auth secret has no clientSecret");

      sendMock.mockResolvedValueOnce({});
      await expect(auth.login()).rejects.toThrow("Auth secret has no clientSecret");

      expect(sendMock).toHaveBeenCalledTimes(2);
    });
  });
});
