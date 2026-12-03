import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { readCookie, SESSION_COOKIE } from "./cookies.js";
import { headerValue, respondWithCredentials } from "./http-response.js";
import { findSession } from "./property-manager-sessions.js";

// Serves /auth/session from inside the VPC, since sessions live in the database
export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const token = readCookie(event, SESSION_COOKIE);
  const current = token ? await findSession(token) : undefined;
  const body = current ? { signedIn: true, email: current.email } : { signedIn: false };
  // The app calls this cross-origin (but same-site), with the session cookie
  return respondWithCredentials(200, body, headerValue(event, "origin"));
};
