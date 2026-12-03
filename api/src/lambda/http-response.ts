import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";

const CACHE_SECONDS = 300;

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

export const headerValue = (event: APIGatewayProxyEvent, name: string): string | undefined => {
  const headers = event.headers ?? {};
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
  return key ? (headers[key] ?? undefined) : undefined;
};

export const corsHeaders = (origin: string | undefined): Record<string, string> =>
  origin && ALLOWED_ORIGINS.includes(origin) ? { "Access-Control-Allow-Origin": origin } : {};

export const respond = (
  statusCode: number,
  body: unknown,
  origin: string | undefined,
): APIGatewayProxyResult => ({
  statusCode,
  headers: {
    "Content-Type": "application/json",
    "Cache-Control": statusCode === 200 ? `public, max-age=${CACHE_SECONDS}` : "no-store",
    Vary: "Origin",
    ...corsHeaders(origin),
  },
  body: JSON.stringify(body),
});

export const respondWithCredentials = (
  statusCode: number,
  body: unknown,
  origin: string | undefined,
): APIGatewayProxyResult => {
  const cors = corsHeaders(origin);
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      Vary: "Origin",
      ...cors,
      ...(cors["Access-Control-Allow-Origin"]
        ? { "Access-Control-Allow-Credentials": "true" }
        : {}),
    },
    body: JSON.stringify(body),
  };
};
