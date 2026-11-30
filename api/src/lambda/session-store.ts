import { endSession, type ResidentClaims, startSession } from "./property-manager-sessions.js";

// What the auth Lambda sends. The Invoke API carries JSON, so the date travels as a string.
export type SessionStoreRequest =
  | { action: "start"; claims: ResidentClaims; expiresAt: string }
  | { action: "end"; token: string };

// Inside the VPC for the database. No API route: only the auth Lambda invokes it.
export const handler = async (request: SessionStoreRequest): Promise<{ token?: string }> => {
  if (request.action === "start") {
    return { token: await startSession(request.claims, new Date(request.expiresAt)) };
  }
  if (request.action === "end") {
    await endSession(request.token);
    return {};
  }
  throw new Error(`Unknown session store action: ${JSON.stringify(request)}`);
};
