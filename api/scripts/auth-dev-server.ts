// Runs the auth Lambda handlers locally. The app's Vite dev server proxies /auth/* here,
// so the session cookie is first-party on localhost.
import { createServer, type OutgoingHttpHeaders } from "node:http";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { callback, login, logout, setSessionStore } from "../src/lambda/auth.js";
import { handler as session, setSessionLookup } from "../src/lambda/get-session.js";
import type { PropertyManagerSession } from "../src/lambda/property-manager-sessions.js";
import { newSessionToken } from "../src/lambda/session-token.js";

const PORT = 3001;

process.env.APP_URL ??= "http://localhost:5173";
process.env.OIDC_REDIRECT_URI ??= `${process.env.APP_URL}/auth/callback`;

// No Lambda or database locally, so sessions live in memory: restarting signs everyone out
const sessions = new Map<string, PropertyManagerSession>();
setSessionStore({
  start: async (claims, expiresAt) => {
    const token = newSessionToken();
    sessions.set(token, {
      propertyManagerId: `local-${claims.residentId}`,
      email: claims.email,
      expiresAt,
    });
    return token;
  },
  end: async (token) => {
    sessions.delete(token);
  },
});
setSessionLookup(async (token) => {
  const current = sessions.get(token);
  return current && current.expiresAt > new Date() ? current : undefined;
});

const routes: Record<string, (event: APIGatewayProxyEvent) => Promise<APIGatewayProxyResult>> = {
  "/auth/login": login,
  "/auth/callback": callback,
  "/auth/logout": logout,
  "/auth/session": session,
};

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const route = routes[url.pathname];
  if (!route) {
    response.writeHead(404).end();
    return;
  }

  const event = {
    headers: { cookie: request.headers.cookie },
    queryStringParameters: Object.fromEntries(url.searchParams),
  } as unknown as APIGatewayProxyEvent;

  try {
    const result = await route(event);
    const headers = { ...result.headers, ...result.multiValueHeaders } as OutgoingHttpHeaders;
    response.writeHead(result.statusCode, headers).end(result.body);
  } catch (error) {
    console.error(`${url.pathname} failed:`, error);
    response.writeHead(500).end();
  }
}).listen(PORT, () => {
  console.log(`Auth dev server listening on http://localhost:${PORT}`);
});
