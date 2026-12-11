import type { APIGatewayProxyEvent } from "aws-lambda";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findSessionMock, queryMock } = vi.hoisted(() => ({
  findSessionMock: vi.fn(),
  queryMock: vi.fn(),
}));

vi.mock("./property-manager-sessions.js", () => ({ findSession: findSessionMock }));
vi.mock("./db.js", () => ({
  getPool: async () => ({
    query: queryMock,
    connect: async () => ({ query: queryMock, release: () => {} }),
  }),
}));

const ORIGIN = "https://app.example.gov";
const RESIDENT_ID = "resident-1";

const NEW_LISTING = {
  name: "Maple Court",
  address: "12 Maple Ave",
  city: "Trenton",
  zipCode: "08608",
  rent: 1450,
  bedrooms: 2,
  bathrooms: 1.5,
  description: null,
};

let handler: typeof import("./manager-listings.js").handler;

const call = async (
  method: string,
  {
    cookie = "session=token-1",
    origin = ORIGIN,
    body,
    uid,
  }: { cookie?: string; origin?: string; body?: unknown; uid?: string } = {},
) => {
  const event = {
    httpMethod: method,
    headers: { Cookie: cookie, Origin: origin },
    pathParameters: uid === undefined ? null : { uid },
    body: body === undefined ? null : JSON.stringify(body),
  } as unknown as APIGatewayProxyEvent;
  const response = await handler(event);
  return { ...response, json: JSON.parse(response.body) };
};

const queryValues = () => queryMock.mock.calls[0][1] as unknown[];

const valuesFor = (fragment: string) =>
  queryMock.mock.calls.find(([sql]) => String(sql).includes(fragment))?.[1] as unknown[];

const mockDraftCount = (drafts: number, others: unknown = { rows: [{ uid: 100000000 }] }) =>
  queryMock.mockImplementation(async (sql: string) =>
    sql.includes("count(*)") ? { rows: [{ count: drafts }] } : others,
  );

const mockQueries = (...answers: [fragment: string, rows: unknown[] | Error][]) =>
  queryMock.mockImplementation(async (sql: string) => {
    const answer = answers.find(([fragment]) => sql.includes(fragment))?.[1] ?? [];
    if (answer instanceof Error) throw answer;
    return { rows: answer };
  });

const ran = (statement: string) => queryMock.mock.calls.some(([sql]) => sql === statement);

describe("manager-listings handler", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("ALLOWED_ORIGINS", ORIGIN);
    vi.spyOn(console, "error").mockImplementation(() => {});
    findSessionMock.mockResolvedValue({ residentId: RESIDENT_ID, email: "pat@example.com" });
    queryMock.mockResolvedValue({ rows: [{ uid: 100000000 }] });

    // ALLOWED_ORIGINS is read once at module load, so import after stubbing it
    vi.resetModules();
    ({ handler } = await import("./manager-listings.js"));
  });

  it("lists the signed-in manager's own listings", async () => {
    const result = await call("GET");

    expect(result.statusCode).toBe(200);
    expect(result.json).toEqual({ success: true, listings: [{ uid: 100000000 }] });
    expect(findSessionMock).toHaveBeenCalledWith("token-1");
    expect(queryValues()).toEqual([RESIDENT_ID]);
    expect(result.headers).toMatchObject({
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": ORIGIN,
      "Access-Control-Allow-Credentials": "true",
    });
  });

  it("creates a listing owned by the session", async () => {
    mockDraftCount(99);

    const result = await call("POST", {
      body: { ...NEW_LISTING, ownerResidentId: "someone-else" },
    });

    expect(result.statusCode).toBe(201);
    expect(result.json).toEqual({ success: true, listing: { uid: 100000000 } });
    expect(valuesFor("INSERT")[0]).toBe(RESIDENT_ID);
    expect(valuesFor("INSERT")).not.toContain("someone-else");
  });

  it("409s a create once the manager has 100 drafts, without inserting", async () => {
    mockDraftCount(100);

    const result = await call("POST", { body: NEW_LISTING });

    expect(result.statusCode).toBe(409);
    expect(result.json).toMatchObject({ success: false, maxDrafts: 100 });
    expect(valuesFor("INSERT")).toBeUndefined();
  });

  it("409s an unpublish once the manager has 100 other drafts", async () => {
    mockDraftCount(100);

    const result = await call("PATCH", { uid: "100000000", body: { status: "draft" } });

    expect(result.statusCode).toBe(409);
    expect(valuesFor("SET shown_to_public")).toBeUndefined();
  });

  it.each([
    ["no session cookie", ""],
    ["an unknown or expired session", "session=token-1"],
  ])("401s with %s, without touching listings", async (_, cookie) => {
    findSessionMock.mockResolvedValue(undefined);

    for (const method of ["GET", "POST"] as const) {
      const result = await call(method, { cookie, body: NEW_LISTING });
      expect(result.statusCode).toBe(401);
    }
    expect(queryMock).not.toHaveBeenCalled();
  });

  it.each([
    ["another origin", "https://other.nj.gov"],
    ["no origin", ""],
  ])("403s a POST from %s before looking at the session", async (_, origin) => {
    const result = await call("POST", { origin, body: NEW_LISTING });

    expect(result.statusCode).toBe(403);
    expect(findSessionMock).not.toHaveBeenCalled();
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("400s an invalid listing without inserting anything", async () => {
    const result = await call("POST", { body: { ...NEW_LISTING, zipCode: "8608" } });

    expect(result.statusCode).toBe(400);
    expect(result.json).toEqual({ success: false, error: "Invalid listing" });
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("returns a generic 500 without leaking the error", async () => {
    queryMock.mockRejectedValue(new Error('relation "listings" does not exist'));

    const result = await call("GET");

    expect(result.statusCode).toBe(500);
    expect(result.body).not.toContain("relation");
    expect(console.error).toHaveBeenCalled();
  });

  it.each([
    ["an unknown status", { status: "archived" }],
    ["no status", {}],
    ["no body", undefined],
  ])("400s a PATCH with %s without touching listings", async (_, body) => {
    const result = await call("PATCH", { uid: "100000000", body });

    expect(result.statusCode).toBe(400);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("returns one of the manager's own listings", async () => {
    const result = await call("GET", { uid: "100000000" });

    expect(result.statusCode).toBe(200);
    expect(result.json).toEqual({ success: true, listing: { uid: 100000000 } });
    expect(queryValues()).toEqual([100000000, RESIDENT_ID]);
  });

  it("404s a GET for a listing the manager doesn't own", async () => {
    queryMock.mockResolvedValue({ rows: [], rowCount: 0 });

    expect((await call("GET", { uid: "100000000" })).statusCode).toBe(404);
  });

  it.each(["GET", "PUT", "PATCH", "DELETE"])(
    "404s a %s for a malformed uid without a query",
    async (method) => {
      const result = await call(method, { uid: "12abc", body: { status: "draft" } });

      expect(result.statusCode).toBe(404);
      expect(queryMock).not.toHaveBeenCalled();
    },
  );

  it("404s a PATCH or DELETE that matches none of the manager's listings", async () => {
    queryMock.mockResolvedValue({ rows: [], rowCount: 0 });

    mockDraftCount(0, { rows: [], rowCount: 0 });
    expect((await call("PATCH", { uid: "100000000", body: { status: "draft" } })).statusCode).toBe(
      404,
    );
    expect((await call("DELETE", { uid: "100000000" })).statusCode).toBe(404);
  });

  it.each(["PUT", "PATCH", "DELETE"])("403s a %s from another origin", async (method) => {
    const result = await call(method, { uid: "100000000", origin: "https://other.nj.gov" });

    expect(result.statusCode).toBe(403);
    expect(findSessionMock).not.toHaveBeenCalled();
  });

  it.each([
    ["PUT", undefined],
    ["POST", "100000000"],
  ])("405s a %s it doesn't serve", async (method, uid) => {
    expect((await call(method, { uid, body: NEW_LISTING })).statusCode).toBe(405);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("400s an invalid edit without touching listings", async () => {
    const result = await call("PUT", {
      uid: "100000000",
      body: { ...NEW_LISTING, zipCode: "8608" },
    });

    expect(result.statusCode).toBe(400);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("deletes one of the manager's own listings", async () => {
    queryMock.mockResolvedValue({ rows: [], rowCount: 1 });

    const result = await call("DELETE", { uid: "100000000" });

    expect(result.statusCode).toBe(200);
    expect(queryValues()).toEqual([100000000, RESIDENT_ID]);
  });

  it("unpublishes a listing while there's room for another draft", async () => {
    mockDraftCount(99, { rows: [{ uid: 100000000, status: "draft" }] });

    const result = await call("PATCH", { uid: "100000000", body: { status: "draft" } });

    expect(result.statusCode).toBe(200);
    expect(result.json.listing.status).toBe("draft");
    expect(valuesFor("SET shown_to_public")).toEqual([100000000, RESIDENT_ID, false]);
  });

  describe("editing", () => {
    const edit = () => call("PUT", { uid: "100000000", body: NEW_LISTING });

    it("saves the manager's edit and commits it", async () => {
      mockQueries(["SET name", [{ uid: 100000000, status: "draft", missingFields: [] }]]);

      const result = await edit();

      expect(result.statusCode).toBe(200);
      expect(result.json.listing).toMatchObject({ uid: 100000000 });
      expect(valuesFor("SET name").slice(0, 3)).toEqual([100000000, RESIDENT_ID, "Maple Court"]);
      expect(ran("COMMIT")).toBe(true);
    });

    it("rolls back an edit that would leave a published listing incomplete", async () => {
      mockQueries(["SET name", [{ uid: 100000000, status: "published", missingFields: ["rent"] }]]);

      const result = await edit();

      expect(result.statusCode).toBe(409);
      expect(result.json).toMatchObject({ success: false, missingFields: ["rent"] });
      expect(ran("ROLLBACK")).toBe(true);
      expect(ran("COMMIT")).toBe(false);
    });

    it("404s an edit to a listing the manager doesn't own", async () => {
      mockQueries(["SET name", []]);

      expect((await edit()).statusCode).toBe(404);
    });

    it("rolls back and 500s when the edit's query fails, even if the rollback does too", async () => {
      mockQueries(
        ["SET name", new Error("deadlock detected")],
        ["ROLLBACK", new Error("connection lost")],
      );

      const result = await edit();

      expect(result.statusCode).toBe(500);
      expect(result.body).not.toContain("deadlock");
      expect(ran("ROLLBACK")).toBe(true);
    });
  });

  it("rolls back and 500s when a create fails partway through, even if the rollback does too", async () => {
    mockQueries(
      ["count(*)", [{ count: 0 }]],
      ["INSERT", new Error("deadlock detected")],
      ["ROLLBACK", new Error("connection lost")],
    );

    const result = await call("POST", { body: NEW_LISTING });

    expect(result.statusCode).toBe(500);
    expect(ran("ROLLBACK")).toBe(true);
    expect(ran("COMMIT")).toBe(false);
  });

  describe("publishing", () => {
    const publish = () => call("PATCH", { uid: "100000000", body: { status: "published" } });

    it("publishes a complete listing, without the draft cap's lock", async () => {
      mockQueries(["SET shown_to_public", [{ uid: 100000000, status: "published" }]]);

      const result = await publish();

      expect(result.statusCode).toBe(200);
      expect(result.json.listing.status).toBe("published");
      expect(valuesFor("SET shown_to_public")).toEqual([100000000, RESIDENT_ID, true]);
      expect(valuesFor("FOR UPDATE")).toBeUndefined();
    });

    it("409s an incomplete listing, saying what it still needs", async () => {
      mockQueries(["SELECT ARRAY_REMOVE", [{ missingFields: ["rent", "bathrooms"] }]]);

      const result = await publish();

      expect(result.statusCode).toBe(409);
      expect(result.json).toMatchObject({ missingFields: ["rent", "bathrooms"] });
    });

    it("404s a listing the manager doesn't own", async () => {
      mockQueries();

      expect((await publish()).statusCode).toBe(404);
    });
  });
});
