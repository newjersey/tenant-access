import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import type { Pool, PoolClient } from "pg";
import { readCookie, SESSION_COOKIE } from "./cookies.js";
import { getPool } from "./db.js";
import { corsHeaders, headerValue, respondWithCredentials } from "./http-response.js";
import { LISTING_SELECT_COLUMNS, type ListingRow } from "./listing-columns.js";
import { readRequestedStatus, validateDraftListing } from "./new-listing.js";
import { findSession } from "./property-manager-sessions.js";

type ManagedListingRow = ListingRow & { status: "draft" | "published"; missingFields: string[] };

const UID_PATTERN = /^\d{1,9}$/;
export const MAX_DRAFTS_PER_MANAGER = 100;

const MISSING_FIELDS = `ARRAY_REMOVE(ARRAY[
    CASE WHEN rent IS NULL THEN 'rent' END,
    CASE WHEN bedrooms IS NULL THEN 'bedrooms' END,
    CASE WHEN bathrooms IS NULL THEN 'bathrooms' END
  ], NULL)`;

const MANAGED_COLUMNS = `${LISTING_SELECT_COLUMNS},
  CASE WHEN shown_to_public THEN 'published' ELSE 'draft' END AS status,
  ${MISSING_FIELDS} AS "missingFields"`;

const OWNED_SQL = `
  SELECT
    ${MANAGED_COLUMNS}
  FROM listings
  WHERE owner_resident_id = $1
  ORDER BY created_at DESC, uid DESC
`;

const OWNED_ONE_SQL = `
  SELECT
    ${MANAGED_COLUMNS}
  FROM listings
  WHERE uid = $1 AND owner_resident_id = $2
`;

const CREATE_SQL = `
  INSERT INTO listings (
    uid, owner_resident_id, last_updated, shown_to_public,
    name, address, city, zip_code, rent, bedrooms, bathrooms, description, amenities
  ) VALUES (
    nextval('owned_listing_uid_seq'), $1, NOW(), false,
    $2, $3, $4, $5, $6, $7, $8, $9, '{}'
  )
  RETURNING
    ${MANAGED_COLUMNS}
`;

const SET_STATUS_SQL = `
  UPDATE listings
  SET shown_to_public = $3, last_updated = NOW()
  WHERE uid = $1 AND owner_resident_id = $2
    AND (NOT $3 OR cardinality(${MISSING_FIELDS}) = 0)
  RETURNING
    ${MANAGED_COLUMNS}
`;

const UPDATE_SQL = `
  UPDATE listings
  SET name = $3, address = $4, city = $5, zip_code = $6,
      rent = $7, bedrooms = $8, bathrooms = $9, description = $10,
      last_updated = NOW()
  WHERE uid = $1 AND owner_resident_id = $2
  RETURNING
    ${MANAGED_COLUMNS}
`;

const BLOCKERS_TO_PUBLISHING_SQL = `
  SELECT ${MISSING_FIELDS} AS "missingFields"
  FROM listings
  WHERE uid = $1 AND owner_resident_id = $2
`;

const DELETE_SQL = "DELETE FROM listings WHERE uid = $1 AND owner_resident_id = $2";

const LOCK_MANAGER_SQL = "SELECT 1 FROM property_managers WHERE resident_id = $1 FOR UPDATE";

const OTHER_DRAFTS_SQL = `
  SELECT count(*)::int AS count
  FROM listings
  WHERE owner_resident_id = $1 AND NOT shown_to_public AND uid IS DISTINCT FROM $2
`;

// The row lock lasts until COMMIT, so a concurrent request waits and then counts this one's draft
async function hasRoomForDraft(client: PoolClient, residentId: string, uid: number | null) {
  await client.query(LOCK_MANAGER_SQL, [residentId]);
  const { rows } = await client.query<{ count: number }>(OTHER_DRAFTS_SQL, [residentId, uid]);
  return rows[0].count < MAX_DRAFTS_PER_MANAGER;
}

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const NOT_FOUND = { success: false, error: "Listing not found" };
const NOT_ALLOWED = { success: false, error: "Method not allowed" };

const TOO_MANY_DRAFTS = {
  success: false,
  error: "Too many unpublished listings",
  maxDrafts: MAX_DRAFTS_PER_MANAGER,
};

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const origin = headerValue(event, "origin");
  const reply = (statusCode: number, body: unknown) =>
    respondWithCredentials(statusCode, body, origin);

  if (event.httpMethod !== "GET" && !corsHeaders(origin)["Access-Control-Allow-Origin"]) {
    return reply(403, { success: false, error: "Forbidden" });
  }

  try {
    const token = readCookie(event, SESSION_COOKIE);
    const session = token ? await findSession(token) : undefined;
    if (!session) return reply(401, { success: false, error: "Not signed in" });

    const pool = await getPool();
    const uidParam = event.pathParameters?.uid;

    if (uidParam === undefined) {
      if (event.httpMethod === "GET") {
        const { rows } = await pool.query<ManagedListingRow>(OWNED_SQL, [session.residentId]);
        return reply(200, { success: true, listings: rows });
      }
      if (event.httpMethod !== "POST") return reply(405, NOT_ALLOWED);

      const listing = validateDraftListing(event.body);
      if (!listing) return reply(400, { success: false, error: "Invalid listing" });

      const created = await inTransaction(pool, async (client) => {
        if (!(await hasRoomForDraft(client, session.residentId, null))) return undefined;
        const { rows } = await client.query<ManagedListingRow>(CREATE_SQL, [
          session.residentId,
          listing.name,
          listing.address,
          listing.city,
          listing.zipCode,
          listing.rent,
          listing.bedrooms,
          listing.bathrooms,
          listing.description,
        ]);
        return rows[0];
      });
      return created
        ? reply(201, { success: true, listing: created })
        : reply(409, TOO_MANY_DRAFTS);
    }

    if (!UID_PATTERN.test(uidParam)) return reply(404, NOT_FOUND);
    const uid = Number(uidParam);

    if (event.httpMethod === "GET") {
      const { rows } = await pool.query<ManagedListingRow>(OWNED_ONE_SQL, [
        uid,
        session.residentId,
      ]);
      return rows[0] ? reply(200, { success: true, listing: rows[0] }) : reply(404, NOT_FOUND);
    }

    if (event.httpMethod === "DELETE") {
      const { rowCount } = await pool.query(DELETE_SQL, [uid, session.residentId]);
      return rowCount ? reply(200, { success: true }) : reply(404, NOT_FOUND);
    }

    if (event.httpMethod === "PUT") {
      const listing = validateDraftListing(event.body);
      if (!listing) return reply(400, { success: false, error: "Invalid listing" });

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query<ManagedListingRow>(UPDATE_SQL, [
          uid,
          session.residentId,
          listing.name,
          listing.address,
          listing.city,
          listing.zipCode,
          listing.rent,
          listing.bedrooms,
          listing.bathrooms,
          listing.description,
        ]);
        const updated = rows[0];
        if (updated?.status === "published" && updated.missingFields.length > 0) {
          await client.query("ROLLBACK");
          return reply(409, {
            success: false,
            error: "Published listing must stay complete",
            missingFields: updated.missingFields,
          });
        }
        await client.query("COMMIT");
        return updated ? reply(200, { success: true, listing: updated }) : reply(404, NOT_FOUND);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    if (event.httpMethod !== "PATCH") return reply(405, NOT_ALLOWED);

    const published = readRequestedStatus(event.body);
    if (published === undefined) return reply(400, { success: false, error: "Invalid status" });

    if (!published) {
      const unpublished = await inTransaction(pool, async (client) => {
        if (!(await hasRoomForDraft(client, session.residentId, uid))) return "full";
        const { rows } = await client.query<ManagedListingRow>(SET_STATUS_SQL, [
          uid,
          session.residentId,
          false,
        ]);
        return rows[0];
      });
      if (unpublished === "full") return reply(409, TOO_MANY_DRAFTS);
      return unpublished
        ? reply(200, { success: true, listing: unpublished })
        : reply(404, NOT_FOUND);
    }

    const { rows } = await pool.query<ManagedListingRow>(SET_STATUS_SQL, [
      uid,
      session.residentId,
      published,
    ]);
    if (rows[0]) return reply(200, { success: true, listing: rows[0] });

    const blockers = await pool.query<{ missingFields: string[] }>(BLOCKERS_TO_PUBLISHING_SQL, [
      uid,
      session.residentId,
    ]);
    if (!blockers.rows[0]) return reply(404, NOT_FOUND);
    return reply(409, {
      success: false,
      error: "Listing is incomplete",
      missingFields: blockers.rows[0].missingFields,
    });
  } catch (error) {
    console.error("Manager listings request failed:", error);
    return reply(500, { success: false, error: "Unable to load listings" });
  }
};
