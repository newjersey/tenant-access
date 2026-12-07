import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { readCookie, SESSION_COOKIE } from "./cookies.js";
import { getPool } from "./db.js";
import { corsHeaders, headerValue, respondWithCredentials } from "./http-response.js";
import { LISTING_SELECT_COLUMNS, type ListingRow } from "./listing-columns.js";
import { parseNewListing, parsePublished } from "./new-listing.js";
import { findSession } from "./property-manager-sessions.js";

type ManagedListingRow = ListingRow & { status: "draft" | "published" };

const UID_PATTERN = /^\d{1,9}$/;

// The scrape never touches owned listings' shown_to_public, so for them false means draft
const MANAGED_COLUMNS = `${LISTING_SELECT_COLUMNS},
  CASE WHEN shown_to_public THEN 'published' ELSE 'draft' END AS status`;

const OWNED_SQL = `
  SELECT
    ${MANAGED_COLUMNS}
  FROM listings
  WHERE owner_resident_id = $1
  ORDER BY created_at DESC, uid DESC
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
  RETURNING
    ${MANAGED_COLUMNS}
`;

const DELETE_SQL = "DELETE FROM listings WHERE uid = $1 AND owner_resident_id = $2";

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

      const listing = parseNewListing(event.body);
      if (!listing) return reply(400, { success: false, error: "Invalid listing" });

      const { rows } = await pool.query<ManagedListingRow>(CREATE_SQL, [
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
      return reply(201, { success: true, listing: rows[0] });
    }

    if (!UID_PATTERN.test(uidParam)) return reply(404, NOT_FOUND);
    const uid = Number(uidParam);

    // Someone else's listing 404s just like a missing one, so uids can't be probed
    if (event.httpMethod === "DELETE") {
      const { rowCount } = await pool.query(DELETE_SQL, [uid, session.residentId]);
      return rowCount ? reply(200, { success: true }) : reply(404, NOT_FOUND);
    }
    if (event.httpMethod !== "PATCH") return reply(405, NOT_ALLOWED);

    const published = parsePublished(event.body);
    if (published === undefined) return reply(400, { success: false, error: "Invalid status" });

    const { rows } = await pool.query<ManagedListingRow>(SET_STATUS_SQL, [
      uid,
      session.residentId,
      published,
    ]);
    return rows[0] ? reply(200, { success: true, listing: rows[0] }) : reply(404, NOT_FOUND);
  } catch (error) {
    console.error("Manager listings request failed:", error);
    return reply(500, { success: false, error: "Unable to load listings" });
  }
};
