import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { headerValue, respond } from "./http-response.js";

const UID_PATTERN = /^\d{1,9}$/;

export const MIN_WORDS = 3;
export const MAX_CHARS = 2000;
export const MIN_ELAPSED_MS = 3000;

const ACCEPTED = { success: true };

const snsClient = new SNSClient();

interface ReportBody {
  comments?: unknown;
  homepage?: unknown;
  elapsedMs?: unknown;
}

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const parseBody = (body: string | null): ReportBody | null => {
  try {
    const parsed: unknown = JSON.parse(body ?? "");
    return parsed && typeof parsed === "object" ? (parsed as ReportBody) : null;
  } catch {
    return null;
  }
};

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

// homepage is a field hidden from people, so anything in it came from a bot
const looksAutomated = (body: ReportBody) =>
  body.homepage !== "" || typeof body.elapsedMs !== "number" || body.elapsedMs < MIN_ELAPSED_MS;

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const origin = headerValue(event, "origin");
  const uid = event.pathParameters?.uid ?? "";
  if (!UID_PATTERN.test(uid)) {
    return respond(404, { success: false, error: "Listing not found" }, origin);
  }

  const body = parseBody(event.body);
  if (!body) return respond(400, { success: false, error: "Invalid request body" }, origin);

  // Looks like success, so a bot gets nothing to adapt to
  if (looksAutomated(body)) {
    console.warn(`Dropped a likely automated report for listing ${uid}`);
    return respond(202, ACCEPTED, origin);
  }

  const comments = typeof body.comments === "string" ? body.comments.trim() : "";
  if (wordCount(comments) < MIN_WORDS || comments.length > MAX_CHARS) {
    return respond(
      400,
      {
        success: false,
        error: `Comments must be at least ${MIN_WORDS} words and at most ${MAX_CHARS} characters`,
      },
      origin,
    );
  }

  try {
    await snsClient.send(
      new PublishCommand({
        TopicArn: requireEnv("REPORTS_TOPIC_ARN"),
        Subject: `Fraud report for listing ${uid}`,
        Message: [
          `Listing: ${requireEnv("APP_URL")}/listings/${uid}`,
          "",
          "Comments from an anonymous, unverified reporter (don't trust links in them):",
          "",
          comments,
        ].join("\n"),
      }),
    );
    return respond(202, ACCEPTED, origin);
  } catch (error) {
    console.error("Report listing failed:", error);
    return respond(500, { success: false, error: "Unable to send report" }, origin);
  }
};
