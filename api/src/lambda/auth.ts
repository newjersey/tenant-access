import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import * as client from "openid-client";
import { readCookie, SESSION_COOKIE } from "./cookies.js";
import type { ResidentClaims } from "./property-manager-sessions.js";
import type { SessionStoreRequest } from "./session-store.js";

const SCOPE = "openid email phone";
// ProfileNJ's stable key for a resident; its docs say to use this rather than sub
const RESIDENT_ID_CLAIM = "https://profile.nj.gov/claims/resident_id";
const LOGIN_SECONDS = 10 * 60;
const DEFAULT_LANDING = "/listing-management-dashboard";
const RETURN_TO_COOKIE = "return_to";
const RETURN_TO_PATTERN = /^\/listing-management-dashboard(\/[\w-]+)*\/?$/;

const safeReturnTo = (path: string | undefined): string | undefined =>
  path && RETURN_TO_PATTERN.test(path) ? path : undefined;

export interface SessionStore {
  start(claims: ResidentClaims, expiresAt: Date): Promise<string>;
  end(token: string): Promise<void>;
}

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

let cachedClientSecret: Promise<string> | undefined;
let config: client.Configuration | undefined;

const secretsClient = new SecretsManagerClient();
const lambdaClient = new LambdaClient();

const getClientSecret = (): Promise<string> => {
  // For tests and the local dev server, not dev or production
  const { OIDC_CLIENT_SECRET } = process.env;
  if (OIDC_CLIENT_SECRET) return Promise.resolve(OIDC_CLIENT_SECRET);

  cachedClientSecret ??= (async () => {
    const response = await secretsClient.send(
      new GetSecretValueCommand({ SecretId: requireEnv("AUTH_SECRET_ARN") }),
    );
    const { clientSecret } = JSON.parse(response.SecretString ?? "{}");
    if (!clientSecret) throw new Error("Auth secret has no clientSecret");
    return clientSecret as string;
  })().catch((error) => {
    cachedClientSecret = undefined;
    throw error;
  });
  return cachedClientSecret;
};

// Lazy so a cold start doesn't pay for discovery until a request needs it
const getConfig = async (): Promise<client.Configuration> => {
  if (!config) {
    const discovered = await client.discovery(
      new URL(requireEnv("OIDC_ISSUER")),
      requireEnv("OIDC_CLIENT_ID"),
      await getClientSecret(),
    );
    // ProfileNJ says to verify ID token signatures. openid-client skips that by default for
    // tokens fetched directly from the token endpoint over TLS.
    client.enableNonRepudiationChecks(discovered);
    config = discovered;
  }
  return config;
};

// The database is only reachable from inside the VPC, so sessions live behind a Lambda there
const invokeSessionStore = async (request: SessionStoreRequest): Promise<{ token?: string }> => {
  const response = await lambdaClient.send(
    new InvokeCommand({
      FunctionName: requireEnv("SESSION_STORE_FUNCTION"),
      Payload: JSON.stringify(request),
    }),
  );
  const payload = response.Payload?.transformToString() ?? "";
  if (response.FunctionError) throw new Error(`Session store failed: ${payload}`);
  return JSON.parse(payload);
};

let sessionStore: SessionStore = {
  start: async (claims, expiresAt) => {
    const { token } = await invokeSessionStore({
      action: "start",
      claims,
      expiresAt: expiresAt.toISOString(),
    });
    if (!token) throw new Error("Session store returned no token");
    return token;
  },
  end: async (token) => {
    await invokeSessionStore({ action: "end", token });
  },
};

// For the local dev server, which has no Lambda or database
export const setSessionStore = (store: SessionStore): void => {
  sessionStore = store;
};

const cookie = (name: string, value: string, maxAge: number): string => {
  const secure = requireEnv("APP_URL").startsWith("https:") ? "; Secure" : "";
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
};

const redirect = (location: string, cookies: string[]): APIGatewayProxyResult => ({
  statusCode: 302,
  headers: { Location: location, "Cache-Control": "no-store" },
  multiValueHeaders: { "Set-Cookie": cookies },
  body: "",
});

export const login = async (event?: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const query = event?.queryStringParameters;
  const oidc = await getConfig();
  const codeVerifier = client.randomPKCECodeVerifier();
  const state = client.randomState();
  const nonce = client.randomNonce();
  const authorizationUrl = client.buildAuthorizationUrl(oidc, {
    redirect_uri: requireEnv("OIDC_REDIRECT_URI"),
    scope: SCOPE,
    code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
    code_challenge_method: "S256",
    state,
    nonce,
    ...(query?.screen_hint === "signup" && { screen_hint: "signup" }),
  });
  const returnTo = safeReturnTo(query?.returnTo);
  // Persist these for verification in the callback
  return redirect(authorizationUrl.href, [
    cookie("code_verifier", codeVerifier, LOGIN_SECONDS),
    cookie("state", state, LOGIN_SECONDS),
    cookie("nonce", nonce, LOGIN_SECONDS),
    returnTo ? cookie(RETURN_TO_COOKIE, returnTo, LOGIN_SECONDS) : cookie(RETURN_TO_COOKIE, "", 0),
  ]);
};

export const callback = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const appUrl = requireEnv("APP_URL");
  const landing = `${appUrl}${safeReturnTo(readCookie(event, RETURN_TO_COOKIE)) ?? DEFAULT_LANDING}`;
  const failed = `${appUrl}/listing-management?signin=failed`;
  const clearLogin = ["code_verifier", "state", "nonce", RETURN_TO_COOKIE].map((name) =>
    cookie(name, "", 0),
  );
  const codeVerifier = readCookie(event, "code_verifier");
  const state = readCookie(event, "state");
  const nonce = readCookie(event, "nonce");
  if (!codeVerifier || !state || !nonce) return redirect(failed, clearLogin);

  // The token request's redirect_uri must match the registered one exactly, so rebuild from it
  const currentUrl = new URL(requireEnv("OIDC_REDIRECT_URI"));
  for (const [key, value] of Object.entries(event.queryStringParameters ?? {})) {
    if (value !== undefined) currentUrl.searchParams.set(key, value);
  }

  try {
    const tokens = await client.authorizationCodeGrant(await getConfig(), currentUrl, {
      pkceCodeVerifier: codeVerifier,
      expectedState: state,
      expectedNonce: nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims) throw new Error("Token response had no ID token");
    const residentId = claims[RESIDENT_ID_CLAIM];
    if (typeof residentId !== "string") throw new Error("ID token had no resident_id");
    if (typeof claims.email !== "string") throw new Error("ID token had no email");
    if (typeof claims.phone_number !== "string") throw new Error("ID token had no phone_number");
    if (claims.email_verified !== true) throw new Error("ID token email is not verified");

    const expiresAt = claims.exp * 1000;
    const token = await sessionStore.start(
      {
        residentId,
        email: claims.email,
        phoneNumber: claims.phone_number,
      },
      new Date(expiresAt),
    );
    const maxAge = Math.floor((expiresAt - Date.now()) / 1000);
    return redirect(landing, [...clearLogin, cookie(SESSION_COOKIE, token, maxAge)]);
  } catch (error) {
    console.error("Sign-in callback failed:", error);
    return redirect(failed, clearLogin);
  }
};

export const logout = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const token = readCookie(event, SESSION_COOKIE);
  if (token) {
    // Sign out of ProfileNJ even if this fails. The row stops working at its expiry anyway.
    await sessionStore.end(token).catch((error) => console.error("Ending session failed:", error));
  }
  const endSessionUrl = client.buildEndSessionUrl(await getConfig(), {
    post_logout_redirect_uri: requireEnv("APP_URL"),
  });
  return redirect(endSessionUrl.href, [cookie(SESSION_COOKIE, "", 0)]);
};

// /auth/session is served by get-session.ts, inside the VPC
const ROUTES: Record<string, (event: APIGatewayProxyEvent) => Promise<APIGatewayProxyResult>> = {
  "/auth/login": login,
  "/auth/callback": callback,
  "/auth/logout": logout,
};

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const route = ROUTES[event.resource];
  return route ? route(event) : { statusCode: 404, body: "" };
};
