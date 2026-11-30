import { beforeEach, describe, expect, it, vi } from "vitest";
import { endSession, findSession, startSession } from "./property-manager-sessions.js";
import { hashSessionToken } from "./session-token.js";

// The SQL itself is tested against a real database in test/db/property-manager-sessions.test.ts.
// These check what crosses into it: hashes, never tokens.
const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("./db.js", () => ({ getPool: async () => ({ query: queryMock }) }));

const claims = {
  residentId: "44b4bdb3-7803-45ee-9433-ee32607248a3",
  email: "pat@example.com",
  phoneNumber: "+16095550100",
};

describe("property manager sessions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryMock.mockResolvedValue({ rows: [] });
  });

  it("stores the new token's hash, not the token, then sweeps expired sessions", async () => {
    const expiresAt = new Date("2026-11-30T13:00:00.000Z");

    const token = await startSession(claims, expiresAt);

    const [[insertSql, params], [sweepSql]] = queryMock.mock.calls;
    expect(insertSql).toContain("INSERT INTO property_manager_sessions");
    expect(params).toEqual([
      claims.residentId,
      "pat@example.com",
      "+16095550100",
      hashSessionToken(token),
      expiresAt,
    ]);
    expect(params).not.toContain(token);
    expect(sweepSql).toMatch(/DELETE FROM property_manager_sessions WHERE expires_at <= NOW\(\)/);
  });

  it("issues a fresh token every time", async () => {
    expect(await startSession(claims, new Date())).not.toBe(await startSession(claims, new Date()));
  });

  it("looks sessions up by hash and returns the match, if any", async () => {
    const session = { propertyManagerId: "pm-1", email: "pat@example.com", expiresAt: new Date() };
    queryMock.mockResolvedValueOnce({ rows: [session] });

    expect(await findSession("token-1")).toEqual(session);
    expect(await findSession("token-2")).toBeUndefined();
    expect(queryMock.mock.calls.map(([, params]) => params)).toEqual([
      [hashSessionToken("token-1")],
      [hashSessionToken("token-2")],
    ]);
  });

  it("ends sessions by hash", async () => {
    await endSession("token-1");

    expect(queryMock).toHaveBeenCalledWith(expect.stringContaining("DELETE"), [
      hashSessionToken("token-1"),
    ]);
  });
});
