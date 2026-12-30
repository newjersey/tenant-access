import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { callback, login, logout, setSessionStore } from "../src/lambda/auth.js";
import { handler as getListing } from "../src/lambda/get-listing.js";
import { handler as getSession } from "../src/lambda/get-session.js";
import { handler as managerListingPhotos } from "../src/lambda/manager-listing-photos.js";
import { handler as managerListings } from "../src/lambda/manager-listings.js";
import { endSession, startSession } from "../src/lambda/property-manager-sessions.js";
import { handler as searchListings } from "../src/lambda/search-listings.js";

const PORT = 3001;

process.env.APP_URL ??= "http://localhost:5173";
process.env.OIDC_REDIRECT_URI ??= `${process.env.APP_URL}/auth/callback`;

setSessionStore({ start: startSession, end: endSession });

// No bucket locally, so uploads land on disk and /photos/* serves them back,
// standing in for the S3 integration behind the API's /photos/{uid}/{file}
const PHOTOS_DIR = join(tmpdir(), "tenant-access-dev-photos");
const PHOTO_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

S3Client.prototype.send = (async (command: unknown) => {
  if (command instanceof PutObjectCommand) {
    const path = join(PHOTOS_DIR, command.input.Key ?? "");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, command.input.Body as Uint8Array);
  } else if (command instanceof DeleteObjectCommand) {
    await rm(join(PHOTOS_DIR, command.input.Key ?? ""), { force: true });
  } else if (command instanceof ListObjectsV2Command) {
    const prefix = command.input.Prefix ?? "";
    const files = await readdir(join(PHOTOS_DIR, prefix)).catch((): string[] => []);
    const keys = files.slice(0, command.input.MaxKeys).map((file) => `${prefix}${file}`);
    return { KeyCount: keys.length, Contents: keys.map((Key) => ({ Key })) };
  } else {
    throw new Error(`The dev server's fake S3 can't handle ${command?.constructor.name}`);
  }
  return {};
}) as unknown as S3Client["send"];

type Handler = (event: APIGatewayProxyEvent) => Promise<APIGatewayProxyResult>;

const ROUTES: [RegExp, Handler][] = [
  [/^\/auth\/login$/, login],
  [/^\/auth\/callback$/, callback],
  [/^\/auth\/logout$/, logout],
  [/^\/auth\/session$/, getSession],
  [/^\/manager\/listings$/, managerListings],
  [/^\/manager\/listings\/(?<uid>[^/]+)$/, managerListings],
  [/^\/manager\/listings\/(?<uid>[^/]+)\/photos(?:\/(?<file>[^/]+))?$/, managerListingPhotos],
  [/^\/listings\/search$/, searchListings],
  [/^\/listings\/(?<uid>[^/]+)$/, getListing],
];

// Like the API's binaryMediaTypes, image bodies arrive base64-encoded and everything else as text
const readBody = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return { body: null, isBase64Encoded: false };

  const binary = request.headers["content-type"]?.startsWith("image/") ?? false;
  return {
    body: Buffer.concat(chunks).toString(binary ? "base64" : "utf-8"),
    isBase64Encoded: binary,
  };
};

const servePhoto = async (pathname: string) => {
  try {
    const body = await readFile(join(PHOTOS_DIR, pathname));
    return { status: 200, type: PHOTO_TYPES[extname(pathname)], body };
  } catch {
    return { status: 404, type: undefined, body: undefined };
  }
};

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");

  if (request.method === "GET" && url.pathname.startsWith("/photos/")) {
    const photo = await servePhoto(url.pathname);
    response.writeHead(photo.status, photo.type ? { "Content-Type": photo.type } : {});
    response.end(photo.body);
    return;
  }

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
    headers: {
      cookie: request.headers.cookie,
      origin: request.headers.origin,
      "content-type": request.headers["content-type"],
    },
    queryStringParameters: Object.fromEntries(url.searchParams),
    pathParameters: route.match.groups ?? null,
    ...(await readBody(request)),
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
