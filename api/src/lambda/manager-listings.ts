import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { readCookie, SESSION_COOKIE } from "./cookies.js";
import { getPool } from "./db.js";
import { corsHeaders, headerValue, respondWithCredentials } from "./http-response.js";
import { LISTING_SELECT_COLUMNS, type ListingRow } from "./listing-columns.js";
import { type NewListing, readRequestedStatus, validateDraftListing } from "./new-listing.js";
import { findSession } from "./property-manager-sessions.js";

type ManagedListingRow = ListingRow & {
  status: "draft" | "published";
  missingFields: string[];
  expired: boolean;
};

const UID_PATTERN = /^\d{1,9}$/;

const MISSING_FIELDS = `ARRAY_REMOVE(ARRAY[
    CASE WHEN rent IS NULL THEN 'rent' END,
    CASE WHEN bedrooms IS NULL THEN 'bedrooms' END,
    CASE WHEN bathrooms IS NULL THEN 'bathrooms' END,
    CASE WHEN pricing_type IS NULL THEN 'pricingType' END
  ], NULL)`;

// Listings stay up for this long after the last time they were published or edited
const LISTING_LIFETIME = "INTERVAL '90 days'";

// expired is judged by the database's clock, the same one search uses to hide expired listings
const MANAGED_COLUMNS = `${LISTING_SELECT_COLUMNS},
  CASE WHEN shown_to_public THEN 'published' ELSE 'draft' END AS status,
  COALESCE(listing_expires_at <= NOW(), false) AS expired,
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
    name, address, city, zip_code, rent, bedrooms, bathrooms, description, amenities,
    units, square_feet, pricing_type, selection_method
  ) VALUES (
    nextval('owned_listing_uid_seq'), $1, NOW(), false,
    $2, $3, $4, $5, $6, $7, $8, $9, '{}',
    COALESCE($10, 1), $11, $12, $13
  )
  RETURNING
    ${MANAGED_COLUMNS}
`;

// Publishing again keeps the expiry clock already running
const SET_STATUS_SQL = `
  UPDATE listings
  SET shown_to_public = $3, last_updated = NOW(),
      listing_expires_at = CASE WHEN $3 THEN COALESCE(listing_expires_at, NOW() + ${LISTING_LIFETIME}) END
  WHERE uid = $1 AND owner_resident_id = $2
    AND (NOT $3 OR cardinality(${MISSING_FIELDS}) = 0)
  RETURNING
    ${MANAGED_COLUMNS}
`;

const UPDATE_SQL = `
  UPDATE listings
  SET name = $3, address = $4, city = $5, zip_code = $6,
      rent = $7, bedrooms = $8, bathrooms = $9, description = $10,
      units = $11, square_feet = $12, pricing_type = $13, selection_method = $14,
      last_updated = NOW(),
      listing_expires_at = CASE WHEN shown_to_public THEN NOW() + ${LISTING_LIFETIME} END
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

// The fields of a listing in the order CREATE_SQL and UPDATE_SQL take them,
// after the ids each starts with
const listingValues = (listing: NewListing) => [
  listing.name,
  listing.address,
  listing.city,
  listing.zipCode,
  listing.rent,
  listing.bedrooms,
  listing.bathrooms,
  listing.description,
  listing.units,
  listing.squareFeet,
  listing.pricingType,
  listing.selectionMethod,
];

// Listings published before a pricing type was required may stay published without one,
// but a published listing that has one can't lose it
const requiredAfterEdit = (missingFields: string[], hadNoPricingType: boolean) =>
  missingFields.filter((field) => !(field === "pricingType" && hadNoPricingType));

const NOT_FOUND = { success: false, error: "Listing not found" };
const NOT_ALLOWED = { success: false, error: "Method not allowed" };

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

      const { rows } = await pool.query<ManagedListingRow>(CREATE_SQL, [
        session.residentId,
        ...listingValues(listing),
      ]);
      return reply(201, { success: true, listing: rows[0] });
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
        const before = await client.query<{ missingFields: string[] }>(BLOCKERS_TO_PUBLISHING_SQL, [
          uid,
          session.residentId,
        ]);
        const hadNoPricingType = before.rows[0]?.missingFields?.includes("pricingType") ?? false;
        const { rows } = await client.query<ManagedListingRow>(UPDATE_SQL, [
          uid,
          session.residentId,
          ...listingValues(listing),
        ]);
        const updated = rows[0];
        const missing = requiredAfterEdit(updated?.missingFields ?? [], hadNoPricingType);
        if (updated?.status === "published" && missing.length > 0) {
          await client.query("ROLLBACK");
          return reply(409, {
            success: false,
            error: "Published listing must stay complete",
            missingFields: missing,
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
