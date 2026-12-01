import type { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPool } from "../../src/lambda/db.js";
import {
  endSession,
  findSession,
  startSession,
} from "../../src/lambda/property-manager-sessions.js";
import { hashSessionToken } from "../../src/lambda/session-token.js";
import { testClient, truncateAll } from "./support.js";

let db: Client;

beforeAll(async () => {
  db = await testClient();
});

afterAll(async () => {
  const pool = await getPool();
  await pool.end();
  await db.end();
});

beforeEach(async () => {
  await truncateAll(db);
});

const claims = {
  residentId: "00000000-0000-4000-8000-000000000001",
  email: "pat@example.com",
  phoneNumber: "+16095550100",
};

const inAnHour = () => new Date(Date.now() + 60 * 60 * 1000);

async function managers() {
  const { rows } = await db.query(
    `SELECT resident_id, email, phone_number, created_at, last_signed_in_at
      FROM property_managers ORDER BY created_at, resident_id`,
  );
  return rows;
}

// startSession sweeps expired rows, so expire them afterwards rather than passing a past date
async function expireAllSessions() {
  await db.query("UPDATE property_manager_sessions SET expires_at = NOW() - INTERVAL '1 second'");
}

async function sessionCount() {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM property_manager_sessions");
  return rows[0].n;
}

describe("property manager sessions against a real database", () => {
  it("creates the account on first sign-in and finds its session by token", async () => {
    const expiresAt = inAnHour();
    const token = await startSession(claims, expiresAt);

    const [manager] = await managers();
    expect(manager).toMatchObject({
      resident_id: claims.residentId,
      email: "pat@example.com",
      phone_number: "+16095550100",
    });
    expect(await findSession(token)).toEqual({
      residentId: claims.residentId,
      email: "pat@example.com",
      expiresAt,
    });
  });

  it("stores only the token's hash", async () => {
    const token = await startSession(claims, inAnHour());

    const { rows } = await db.query("SELECT token_hash FROM property_manager_sessions");
    expect(rows).toEqual([{ token_hash: hashSessionToken(token) }]);
  });

  it("keeps the account and refreshes the ProfileNJ mirror on later sign-ins", async () => {
    const first = await startSession(claims, inAnHour());
    // Backdate so the refresh shows even if both sign-ins land in the same millisecond
    await db.query("UPDATE property_managers SET last_signed_in_at = NOW() - INTERVAL '1 day'");
    const [before] = await managers();

    const second = await startSession(
      { ...claims, email: "pat@new.example.com", phoneNumber: "+16095550199" },
      inAnHour(),
    );
    const after = await managers();

    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      resident_id: claims.residentId,
      email: "pat@new.example.com",
      phone_number: "+16095550199",
      created_at: before.created_at,
    });
    expect(after[0].last_signed_in_at.getTime()).toBeGreaterThan(
      before.last_signed_in_at.getTime(),
    );
    // Signing in on a second device doesn't sign out the first
    expect((await findSession(first))?.residentId).toBe(claims.residentId);
    expect((await findSession(second))?.residentId).toBe(claims.residentId);
  });

  it("keeps residents separate even when they share an email", async () => {
    await startSession(claims, inAnHour());
    await startSession(
      { ...claims, residentId: "5d0c0b6e-2f6a-4c55-9a3e-0f1d2c3b4a59" },
      inAnHour(),
    );

    expect(await managers()).toHaveLength(2);
  });

  it("doesn't find unknown or expired sessions", async () => {
    const token = await startSession(claims, inAnHour());
    await expireAllSessions();

    expect(await findSession(token)).toBeUndefined();
    expect(await findSession("not-a-real-token")).toBeUndefined();
  });

  it("sweeps expired sessions at the next sign-in", async () => {
    await startSession(claims, inAnHour());
    await expireAllSessions();

    await startSession(claims, inAnHour());

    expect(await sessionCount()).toBe(1);
  });

  it("ends only the session it's given", async () => {
    const laptop = await startSession(claims, inAnHour());
    const phone = await startSession(claims, inAnHour());

    await endSession(laptop);

    expect(await findSession(laptop)).toBeUndefined();
    expect(await findSession(phone)).toBeDefined();
  });

  it("ties sessions to resident_id, and removes them with their account", async () => {
    const token = await startSession(claims, inAnHour());

    const { rows } = await db.query("SELECT resident_id FROM property_manager_sessions");
    expect(rows).toEqual([{ resident_id: claims.residentId }]);

    await db.query("DELETE FROM property_managers");
    expect(await findSession(token)).toBeUndefined();
    expect(await sessionCount()).toBe(0);
  });

  it("requires a phone number", async () => {
    await expect(
      startSession({ ...claims, phoneNumber: null as unknown as string }, inAnHour()),
    ).rejects.toThrow(/null value in column "phone_number"/);
  });

  it("creates neither account nor session for a malformed resident_id", async () => {
    await expect(startSession({ ...claims, residentId: "auth0|123" }, inAnHour())).rejects.toThrow(
      /invalid input syntax for type uuid/,
    );
    expect(await managers()).toEqual([]);
    expect(await sessionCount()).toBe(0);
  });
});
