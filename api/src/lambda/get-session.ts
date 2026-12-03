import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { readCookie, SESSION_COOKIE } from "./cookies.js";
import { corsHeaders, headerValue } from "./http-response.js";
import { findSession } from "./property-manager-sessions.js";

let lookup = findSession;

// For the local dev server, which has no database
export const setSessionLookup = (find: typeof findSession): void => {
  lookup = find;
};

// Serves /auth/session from inside the VPC, since sessions live in the database
export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const token = readCookie(event, SESSION_COOKIE);
  const current = token ? await lookup(token) : undefined;
  const body = current ? { signedIn: true, email: current.email } : { signedIn: false };
  // The app calls this cross-origin (but same-site), with the session cookie
  const cors = corsHeaders(headerValue(event, "origin"));
  return {
    statusCode: 200,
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
