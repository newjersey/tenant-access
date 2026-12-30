import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashSessionToken, newSessionToken } from "./session-token.js";

describe("session tokens", () => {
  it("are 32 random bytes, URL- and cookie-safe", () => {
    const token = newSessionToken();

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(newSessionToken()).not.toBe(token);
  });

  it("hash to the SHA-256 digest the database stores", () => {
    const hash = hashSessionToken("abc");

    expect(hash).toEqual(createHash("sha256").update("abc").digest());
    expect(hash).toHaveLength(32);
  });
});
