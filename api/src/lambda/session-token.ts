import { createHash, randomBytes } from "node:crypto";

// 256 bits from the OS's secure random generator: unguessable, so it needs no signature
export const newSessionToken = (): string => randomBytes(32).toString("base64url");

// The database stores this instead of the token. A plain SHA-256 is enough because the token
// is random (nothing to brute-force), and it's fast enough to run on every request.
export const hashSessionToken = (token: string): Buffer =>
  createHash("sha256").update(token).digest();
