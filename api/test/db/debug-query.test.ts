import type { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeListing, seedListing, testClient, truncateAll } from "./support.js";

const { written } = vi.hoisted(() => ({ written: { body: "[]" } }));

vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send = async (command: { input: { Body: string } }) => {
      written.body = command.input.Body;
      return {};
    };
  },
  PutObjectCommand: class {
    constructor(public input: object) {}
  },
}));

const { handler } = await import("../../src/lambda/debug-query.js");

type QueryBody = {
  success: boolean;
  count?: number;
  rows?: Record<string, unknown>[];
  location?: string;
  error?: string | false;
};

let db: Client;

beforeAll(async () => {
  db = await testClient();
});

afterAll(async () => {
  await db.end();
});

beforeEach(async () => {
  await truncateAll(db);
});

async function query(sql: string) {
  const response = await handler({ sql });
  return { statusCode: response.statusCode, ...(JSON.parse(response.body) as QueryBody) };
}

async function listingCount() {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM listings");
  return rows[0].n;
}

describe("debug-query against a real database", () => {
  it("returns small results directly, including hidden listings", async () => {
    await seedListing(db, makeListing(100));
    await seedListing(db, makeListing(200), { shownToPublic: false });

    const result = await query("SELECT uid, shown_to_public FROM listings ORDER BY uid");

    expect(result).toMatchObject({
      statusCode: 200,
      count: 2,
      rows: [
        { uid: 100, shown_to_public: true },
        { uid: 200, shown_to_public: false },
      ],
    });
  });

  it("writes results too big to return to S3", async () => {
    const result = await query("SELECT repeat('x', 6 * 1024 * 1024) AS big");

    expect(result.statusCode).toBe(200);
    expect(result.location).toMatch(/^s3:\/\/test-bucket\/query-results\//);
    expect(JSON.parse(written.body)[0].big).toHaveLength(6 * 1024 * 1024);
  });

  it("requires sql", async () => {
    expect((await handler()).statusCode).toBe(400);
  });

  it("returns 500 with Postgres's message for bad sql", async () => {
    const result = await query("SELECT * FROM nope");

    expect(result.statusCode).toBe(500);
    expect(String(result.error)).toMatch(/relation "nope" does not exist/);
  });

  it.each([
    ["a write", "DELETE FROM listings", /cannot execute DELETE in a read-only transaction/],
    [
      "a second statement after ending the transaction",
      "ROLLBACK; DELETE FROM listings",
      /cannot insert multiple commands into a prepared statement/,
    ],
    [
      "a schema change",
      "DROP TABLE listings",
      /cannot execute DROP TABLE in a read-only transaction/,
    ],
  ])("refuses %s and leaves the data alone", async (_, sql, message) => {
    await seedListing(db, makeListing(100));

    const result = await query(sql);

    expect(result.statusCode).toBe(500);
    expect(String(result.error)).toMatch(message);
    expect(await listingCount()).toBe(1);
  });
});
