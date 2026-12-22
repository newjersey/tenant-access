import type { APIGatewayProxyEvent } from "aws-lambda";
import type { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "../../src/lambda/db.js";
import { startSession } from "../../src/lambda/property-manager-sessions.js";
import { makeListing, seedListing, testClient, truncateAll } from "./support.js";

const ORIGIN = "https://app.example.gov";
vi.stubEnv("ALLOWED_ORIGINS", ORIGIN);
const { handler } = await import("../../src/lambda/manager-listings.js");
const { handler: search } = await import("../../src/lambda/search-listings.js");
const { handler: getListing } = await import("../../src/lambda/get-listing.js");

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
  await db.query("ALTER SEQUENCE owned_listing_uid_seq RESTART");
});

const NEW_LISTING = {
  name: "Maple Court",
  address: "12 Maple Ave",
  city: "Trenton",
  zipCode: "08608",
  rent: 1450,
  bedrooms: 2,
  bathrooms: 1.5,
  description: "Sunny corner unit",
  squareFeet: 850,
  pricingType: "income_based",
  selectionMethod: "lottery",
};

const signIn = (n: number) =>
  startSession(
    {
      residentId: `00000000-0000-4000-8000-00000000000${n}`,
      email: `manager${n}@example.com`,
      phoneNumber: "+16095550100",
    },
    new Date(Date.now() + 60 * 60 * 1000),
  );

async function call(method: "GET" | "POST", token?: string, body?: unknown, origin = ORIGIN) {
  const event = {
    httpMethod: method,
    headers: { Cookie: token ? `session=${token}` : undefined, Origin: origin },
    body: body === undefined ? null : JSON.stringify(body),
  } as unknown as APIGatewayProxyEvent;
  const response = await handler(event);
  return { ...response, json: JSON.parse(response.body) };
}

async function searchUids(): Promise<number[]> {
  const event = { headers: {}, queryStringParameters: null } as unknown as APIGatewayProxyEvent;
  const { listings } = JSON.parse((await search(event)).body);
  return listings.map((listing: { uid: number }) => listing.uid);
}

async function callListing(
  method: "GET" | "PUT" | "PATCH" | "DELETE",
  uid: number,
  token: string,
  body?: unknown,
) {
  const event = {
    httpMethod: method,
    headers: { Cookie: `session=${token}`, Origin: ORIGIN },
    pathParameters: { uid: String(uid) },
    body: body === undefined ? null : JSON.stringify(body),
  } as unknown as APIGatewayProxyEvent;
  const response = await handler(event);
  return { ...response, json: JSON.parse(response.body) };
}

async function publicStatusCode(uid: number): Promise<number> {
  const event = {
    headers: {},
    pathParameters: { uid: String(uid) },
  } as unknown as APIGatewayProxyEvent;
  return (await getListing(event)).statusCode;
}

describe("manager-listings against a real database", () => {
  it("creates an unpublished draft the manager sees but the public doesn't", async () => {
    await seedListing(db, makeListing(1004416));
    const token = await signIn(1);

    const created = await call("POST", token, NEW_LISTING);

    expect(created.statusCode).toBe(201);
    expect(created.json.listing).toMatchObject({
      uid: 100000000,
      name: "Maple Court",
      state: "NJ",
      bathrooms: "1.5",
      amenities: [],
      photoKeys: [],
      isWaitlistOpen: false,
      fullListingUrl: null,
      status: "draft",
      missingFields: [],
      units: 1,
      squareFeet: 850,
      pricingType: "income_based",
      selectionMethod: "lottery",
      expiresAt: null,
      expired: false,
    });
    expect(created.headers).toMatchObject({
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": ORIGIN,
      "Access-Control-Allow-Credentials": "true",
    });

    const myListings = (await call("GET", token)).json.listings;
    expect(myListings.map((l: { uid: number; status: string }) => [l.uid, l.status])).toEqual([
      [100000000, "draft"],
    ]);
    expect(await searchUids()).toEqual([1004416]);
    expect(await publicStatusCode(100000000)).toBe(404);
  });

  it("publishes a draft into public search, and unpublishes it back out", async () => {
    await seedListing(db, makeListing(1004416));
    const token = await signIn(1);
    await call("POST", token, NEW_LISTING);

    const published = await callListing("PATCH", 100000000, token, { status: "published" });

    expect(published.statusCode).toBe(200);
    expect(published.json.listing).toMatchObject({ uid: 100000000, status: "published" });
    // Newest first, since publishing stamps it as just updated
    expect(await searchUids()).toEqual([100000000, 1004416]);
    expect(await publicStatusCode(100000000)).toBe(200);

    const unpublished = await callListing("PATCH", 100000000, token, { status: "draft" });

    expect(unpublished.json.listing.status).toBe("draft");
    expect(await searchUids()).toEqual([1004416]);
    expect(await publicStatusCode(100000000)).toBe(404);
  });

  it("refuses to publish an unfinished draft, saying what it still needs", async () => {
    const token = await signIn(1);
    const created = await call("POST", token, {
      name: "Maple Court",
      address: "12 Maple Ave",
      city: "Trenton",
      zipCode: "08608",
    });

    expect(created.statusCode).toBe(201);
    expect(created.json.listing).toMatchObject({
      rent: null,
      bedrooms: null,
      bathrooms: null,
      status: "draft",
      missingFields: ["rent", "bedrooms", "bathrooms", "pricingType"],
      units: 1,
      squareFeet: null,
      pricingType: null,
      selectionMethod: null,
    });

    const refused = await callListing("PATCH", 100000000, token, { status: "published" });

    expect(refused.statusCode).toBe(409);
    expect(refused.json).toEqual({
      success: false,
      error: "Listing is incomplete",
      missingFields: ["rent", "bedrooms", "bathrooms", "pricingType"],
    });
    expect((await call("GET", token)).json.listings[0].status).toBe("draft");
    expect(await searchUids()).toEqual([]);
  });

  it("edits a draft back and forth between unfinished and finished", async () => {
    const token = await signIn(1);
    await call("POST", token, NEW_LISTING);

    const unfinished = await callListing("PUT", 100000000, token, {
      ...NEW_LISTING,
      rent: null,
      bedrooms: null,
    });

    expect(unfinished.statusCode).toBe(200);
    expect(unfinished.json.listing).toMatchObject({
      rent: null,
      status: "draft",
      missingFields: ["rent", "bedrooms"],
    });

    const finished = await callListing("PUT", 100000000, token, {
      ...NEW_LISTING,
      name: "Maple Court East",
    });

    expect(finished.json.listing).toMatchObject({
      name: "Maple Court East",
      rent: 1450,
      missingFields: [],
    });
  });

  it("edits a published listing in place, but won't leave it unfinished", async () => {
    const token = await signIn(1);
    await call("POST", token, NEW_LISTING);
    await callListing("PATCH", 100000000, token, { status: "published" });

    const renamed = await callListing("PUT", 100000000, token, {
      ...NEW_LISTING,
      name: "Maple Court East",
    });

    expect(renamed.statusCode).toBe(200);
    expect(renamed.json.listing).toMatchObject({ name: "Maple Court East", status: "published" });

    const refused = await callListing("PUT", 100000000, token, { ...NEW_LISTING, rent: null });

    expect(refused.statusCode).toBe(409);
    expect(refused.json).toEqual({
      success: false,
      error: "Published listing must stay complete",
      missingFields: ["rent"],
    });
    const [listing] = (await call("GET", token)).json.listings;
    expect(listing).toMatchObject({ name: "Maple Court East", rent: 1450, status: "published" });
  });

  describe("expiry", () => {
    const expiresAt = async (uid: number) =>
      (await db.query("SELECT listing_expires_at AS at FROM listings WHERE uid = $1", [uid]))
        .rows[0].at as Date | null;
    const daysFromNow = (date: Date | null) =>
      date === null ? null : Math.round((date.getTime() - Date.now()) / 86_400_000);

    it("starts the 90 days at publish, and clears them when unpublished", async () => {
      const token = await signIn(1);
      await call("POST", token, NEW_LISTING);
      expect(await expiresAt(100000000)).toBeNull();

      const published = await callListing("PATCH", 100000000, token, { status: "published" });

      expect(daysFromNow(await expiresAt(100000000))).toBe(90);
      expect(published.json.listing.expiresAt).toEqual(expect.any(String));

      const unpublished = await callListing("PATCH", 100000000, token, { status: "draft" });

      expect(await expiresAt(100000000)).toBeNull();
      expect(unpublished.json.listing.expiresAt).toBeNull();
    });

    it("renews a published listing when it's edited, but leaves a draft without one", async () => {
      const token = await signIn(1);
      await call("POST", token, NEW_LISTING);
      await callListing("PUT", 100000000, token, { ...NEW_LISTING, name: "Still a draft" });
      expect(await expiresAt(100000000)).toBeNull();

      await callListing("PATCH", 100000000, token, { status: "published" });
      await db.query(
        "UPDATE listings SET listing_expires_at = NOW() + INTERVAL '2 days' WHERE uid = 100000000",
      );
      await callListing("PUT", 100000000, token, { ...NEW_LISTING, name: "Edited" });

      expect(daysFromNow(await expiresAt(100000000))).toBe(90);
    });

    it("keeps the clock already running when a published listing is published again", async () => {
      const token = await signIn(1);
      await call("POST", token, NEW_LISTING);
      await callListing("PATCH", 100000000, token, { status: "published" });
      await db.query(
        "UPDATE listings SET listing_expires_at = NOW() + INTERVAL '2 days' WHERE uid = 100000000",
      );

      await callListing("PATCH", 100000000, token, { status: "published" });

      expect(daysFromNow(await expiresAt(100000000))).toBe(2);
    });

    it("hides an expired listing from search, but not from its manager or a direct link", async () => {
      await seedListing(db, makeListing(1004416));
      const token = await signIn(1);
      await call("POST", token, NEW_LISTING);
      await callListing("PATCH", 100000000, token, { status: "published" });
      expect(await searchUids()).toEqual([100000000, 1004416]);

      await db.query(
        "UPDATE listings SET listing_expires_at = NOW() - INTERVAL '1 day' WHERE uid = 100000000",
      );

      expect(await searchUids()).toEqual([1004416]);
      expect((await call("GET", token)).json.listings[0]).toMatchObject({
        uid: 100000000,
        status: "published",
        expired: true,
      });
      expect(await publicStatusCode(100000000)).toBe(200);
    });

    it("never expires scraped listings, however old", async () => {
      await seedListing(db, makeListing(1004416, { lastUpdated: "2020-01-01" }));

      expect(await searchUids()).toEqual([1004416]);
    });
  });

  describe("details", () => {
    it("defaults units to 1 and leaves the other details empty", async () => {
      const token = await signIn(1);
      const { name, address, city, zipCode } = NEW_LISTING;

      const created = await call("POST", token, { name, address, city, zipCode });

      expect(created.json.listing).toMatchObject({
        units: 1,
        squareFeet: null,
        pricingType: null,
        selectionMethod: null,
      });
    });

    it("requires a pricing type to publish, but not a selection method or square feet", async () => {
      const token = await signIn(1);
      await call("POST", token, {
        ...NEW_LISTING,
        pricingType: null,
        selectionMethod: null,
        squareFeet: null,
      });

      const refused = await callListing("PATCH", 100000000, token, { status: "published" });

      expect(refused.statusCode).toBe(409);
      expect(refused.json.missingFields).toEqual(["pricingType"]);

      await callListing("PUT", 100000000, token, { ...NEW_LISTING, pricingType: "fixed_price" });
      const published = await callListing("PATCH", 100000000, token, { status: "published" });

      expect(published.statusCode).toBe(200);
      expect(published.json.listing).toMatchObject({
        pricingType: "fixed_price",
        selectionMethod: "lottery",
      });
    });

    it("lets a listing published before pricing type was required stay that way", async () => {
      const token = await signIn(1);
      await call("POST", token, NEW_LISTING);
      await callListing("PATCH", 100000000, token, { status: "published" });
      await db.query("UPDATE listings SET pricing_type = NULL WHERE uid = 100000000");

      const edited = await callListing("PUT", 100000000, token, {
        ...NEW_LISTING,
        name: "Maple Court East",
        pricingType: null,
      });

      expect(edited.statusCode).toBe(200);
      expect(edited.json.listing).toMatchObject({
        name: "Maple Court East",
        status: "published",
        pricingType: null,
        missingFields: ["pricingType"],
      });
    });

    it("won't let a published listing lose a pricing type it has", async () => {
      const token = await signIn(1);
      await call("POST", token, NEW_LISTING);
      await callListing("PATCH", 100000000, token, { status: "published" });

      const refused = await callListing("PUT", 100000000, token, {
        ...NEW_LISTING,
        pricingType: null,
      });

      expect(refused.statusCode).toBe(409);
      expect(refused.json.missingFields).toEqual(["pricingType"]);
    });

    it("saves edits to the details", async () => {
      const token = await signIn(1);
      await call("POST", token, NEW_LISTING);

      const edited = await callListing("PUT", 100000000, token, {
        ...NEW_LISTING,
        units: 12,
        squareFeet: 4000,
        pricingType: "median_income_based",
        selectionMethod: "first_come_first_served",
      });

      expect(edited.json.listing).toMatchObject({
        units: 12,
        squareFeet: 4000,
        pricingType: "median_income_based",
        selectionMethod: "first_come_first_served",
      });
    });

    it.each([
      ["units", 51],
      ["squareFeet", 5001],
      ["pricingType", "free"],
      ["selectionMethod", "raffle"],
    ])("rejects an out-of-range %s", async (field, value) => {
      const token = await signIn(1);

      expect((await call("POST", token, { ...NEW_LISTING, [field]: value })).statusCode).toBe(400);
    });

    it("has the database refuse values the API would", async () => {
      await seedListing(db, makeListing(1004416));

      await expect(
        db.query("UPDATE listings SET pricing_type = 'free' WHERE uid = 1004416"),
      ).rejects.toThrow(/check constraint/);
      await expect(db.query("UPDATE listings SET units = 0 WHERE uid = 1004416")).rejects.toThrow(
        /check constraint/,
      );
    });
  });

  it("deletes a listing for good", async () => {
    const token = await signIn(1);
    await call("POST", token, NEW_LISTING);

    expect((await callListing("DELETE", 100000000, token)).statusCode).toBe(200);
    expect((await call("GET", token)).json.listings).toEqual([]);
    expect((await callListing("DELETE", 100000000, token)).statusCode).toBe(404);
  });

  it("won't let a manager publish or delete another's listing, or a scraped one", async () => {
    await seedListing(db, makeListing(1004416));
    const owner = await signIn(1);
    const other = await signIn(2);
    await call("POST", owner, NEW_LISTING);

    for (const uid of [100000000, 1004416]) {
      expect((await callListing("PATCH", uid, other, { status: "published" })).statusCode).toBe(
        404,
      );
      expect((await callListing("DELETE", uid, other)).statusCode).toBe(404);
      expect((await callListing("PUT", uid, other, NEW_LISTING)).statusCode).toBe(404);
    }

    expect((await call("GET", owner)).json.listings[0].status).toBe("draft");
    expect(await searchUids()).toEqual([1004416]);
  });

  it("only shows each manager their own listings, never scraped ones", async () => {
    await seedListing(db, makeListing(1004416));
    const first = await signIn(1);
    const second = await signIn(2);
    await call("POST", first, NEW_LISTING);
    await call("POST", second, { ...NEW_LISTING, name: "Oak Terrace" });
    await call("POST", first, { ...NEW_LISTING, name: "Birch Hall" });

    const myListings = (await call("GET", first)).json.listings;

    expect(myListings.map((listing: { name: string }) => listing.name)).toEqual([
      "Birch Hall",
      "Maple Court",
    ]);
  });

  it("keeps the owner out of the response", async () => {
    const token = await signIn(1);

    const created = await call("POST", token, NEW_LISTING);

    expect(created.body).not.toContain("00000000-0000-4000-8000-000000000001");
  });

  it.each([
    ["no session cookie", undefined],
    ["an unknown session", "not-a-real-token"],
  ])("401s with %s", async (_, token) => {
    expect((await call("GET", token)).statusCode).toBe(401);
    expect((await call("POST", token, NEW_LISTING)).statusCode).toBe(401);
  });

  it("refuses a POST from another origin, even with a live session", async () => {
    const token = await signIn(1);

    const result = await call("POST", token, NEW_LISTING, "https://other.nj.gov");

    expect(result.statusCode).toBe(403);
    expect((await call("GET", token)).json.listings).toEqual([]);
  });

  it("400s an invalid listing without creating anything", async () => {
    const token = await signIn(1);

    const result = await call("POST", token, { ...NEW_LISTING, zipCode: "8608" });

    expect(result.statusCode).toBe(400);
    expect((await call("GET", token)).json.listings).toEqual([]);
  });

  it("returns a generic 500 without leaking the database error", async () => {
    const token = await signIn(1);
    await db.query("ALTER TABLE listings DROP COLUMN website");

    try {
      const result = await call("GET", token);

      expect(result.statusCode).toBe(500);
      expect(result.body).not.toContain("website");
    } finally {
      await db.query("ALTER TABLE listings ADD COLUMN website TEXT");
    }
  });

  it("rolls back a failed edit and keeps serving requests", async () => {
    const token = await signIn(1);
    await call("POST", token, NEW_LISTING);
    await db.query("ALTER TABLE listings DROP COLUMN website");

    try {
      const result = await callListing("PUT", 100000000, token, {
        ...NEW_LISTING,
        name: "Maple Court East",
      });

      expect(result.statusCode).toBe(500);
      expect(result.body).not.toContain("website");
    } finally {
      // Would block if the edit's transaction were left open, still holding its lock on listings
      await db.query("ALTER TABLE listings ADD COLUMN website TEXT");
    }

    const [listing] = (await call("GET", token)).json.listings;
    expect(listing.name).toBe("Maple Court");
  });

  it("fetches one of the manager's own listings, and 404s anyone else's", async () => {
    const token = await signIn(1);
    await call("POST", token, NEW_LISTING);

    const own = await callListing("GET", 100000000, token);
    expect(own.statusCode).toBe(200);
    expect(own.json.listing).toMatchObject({ uid: 100000000, status: "draft" });
    expect((await callListing("GET", 100000000, await signIn(2))).statusCode).toBe(404);
  });

  it("rolls back a failed create without holding the manager's lock", async () => {
    const token = await signIn(1);
    await db.query("ALTER TABLE listings DROP COLUMN website");

    try {
      expect((await call("POST", token, NEW_LISTING)).statusCode).toBe(500);
    } finally {
      await db.query("ALTER TABLE listings ADD COLUMN website TEXT");
    }

    // Would block on the row lock if the failed transaction were left open
    expect((await call("POST", token, NEW_LISTING)).statusCode).toBe(201);
  });
});
