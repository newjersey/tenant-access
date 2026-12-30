import type { APIGatewayProxyEvent } from "aws-lambda";
import { headerValue } from "./http-response.js";

export const SESSION_COOKIE = "session";

export const readCookie = (event: APIGatewayProxyEvent, name: string): string | undefined => {
  for (const part of (headerValue(event, "cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
};
