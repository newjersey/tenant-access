import { createServer, type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { callback, login, logout, setSessionStore } from "../src/lambda/auth.js";
import { handler as getListing } from "../src/lambda/get-listing.js";
import { handler as getSession } from "../src/lambda/get-session.js";
import { handler as managerListings } from "../src/lambda/manager-listings.js";
import { endSession, startSession } from "../src/lambda/property-manager-sessions.js";
import { handler as searchListings } from "../src/lambda/search-listings.js";

const PORT = 3001;

process.env.APP_URL ??= "http://localhost:5173";
process.env.OIDC_REDIRECT_URI ??= `${process.env.APP_URL}/auth/callback`;

setSessionStore({ start: startSession, end: endSession });

type Handler = (event: APIGatewayProxyEvent) => Promise<APIGatewayProxyResult>;

const ROUTES: [RegExp, Handler][] = [
  [/^\/auth\/login$/, login],
  [/^\/auth\/callback$/, callback],
  [/^\/auth\/logout$/, logout],
  [/^\/auth\/session$/, getSession],
  [/^\/manager\/listings$/, managerListings],
  [/^\/manager\/listings\/(?<uid>[^/]+)$/, managerListings],
  [/^\/listings\/search$/, searchListings],
  [/^\/listings\/(?<uid>[^/]+)$/, getListing],
];

const readBody = async (request: IncomingMessage): Promise<string | null> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return chunks.length > 0 ? Buffer.concat(chunks).toString("utf-8") : null;
};

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const route = ROUTES.map(([pattern, handler]) => ({
    match: pattern.exec(url.pathname),
    handler,
  })).find(({ match }) => match);
  if (!route?.match) {
    response.writeHead(404).end();
    return;
  }

  const event = {
    httpMethod: request.method,
    headers: { cookie: request.headers.cookie, origin: request.headers.origin },
    queryStringParameters: Object.fromEntries(url.searchParams),
    pathParameters: route.match.groups ?? null,
    body: await readBody(request),
  } as unknown as APIGatewayProxyEvent;

  try {
    const result = await route.handler(event);
    const headers = { ...result.headers, ...result.multiValueHeaders } as OutgoingHttpHeaders;
    response.writeHead(result.statusCode, headers).end(result.body);
  } catch (error) {
    console.error(`${url.pathname} failed:`, error);
    response.writeHead(500).end();
  }
}).listen(PORT, () => {
  console.log(`API dev server listening on http://localhost:${PORT}`);
});
