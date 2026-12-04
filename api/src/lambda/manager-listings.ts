import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { readCookie, SESSION_COOKIE } from "./cookies.js";
import { getPool } from "./db.js";
import { corsHeaders, headerValue, respondWithCredentials } from "./http-response.js";
import { LISTING_SELECT_COLUMNS, type ListingRow } from "./listing-columns.js";
import { parseNewListing } from "./new-listing.js";
import { findSession } from "./property-manager-sessions.js";

const OWNED_SQL = `
  SELECT
    ${LISTING_SELECT_COLUMNS}
  FROM listings
  WHERE owner_resident_id = $1
  ORDER BY created_at DESC, uid DESC
`;

const CREATE_SQL = `
  INSERT INTO listings (
    uid, owner_resident_id, last_updated,
    name, address, city, zip_code, rent, bedrooms, bathrooms, description, amenities
  ) VALUES (
    nextval('owned_listing_uid_seq'), $1, NOW(),
    $2, $3, $4, $5, $6, $7, $8, $9, '{}'
  )
  RETURNING
    ${LISTING_SELECT_COLUMNS}
`;

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const origin = headerValue(event, "origin");

  if (event.httpMethod === "POST" && !corsHeaders(origin)["Access-Control-Allow-Origin"]) {
    return respondWithCredentials(403, { success: false, error: "Forbidden" }, origin);
  }

  try {
    const token = readCookie(event, SESSION_COOKIE);
    const session = token ? await findSession(token) : undefined;
    if (!session) {
      return respondWithCredentials(401, { success: false, error: "Not signed in" }, origin);
    }

    const pool = await getPool();

    if (event.httpMethod === "GET") {
      const { rows } = await pool.query<ListingRow>(OWNED_SQL, [session.residentId]);
      return respondWithCredentials(200, { success: true, listings: rows }, origin);
    }

    const listing = parseNewListing(event.body);
    if (!listing) {
      return respondWithCredentials(400, { success: false, error: "Invalid listing" }, origin);
    }

    const { rows } = await pool.query<ListingRow>(CREATE_SQL, [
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
    return respondWithCredentials(201, { success: true, listing: rows[0] }, origin);
  } catch (error) {
    console.error("Manager listings request failed:", error);
    return respondWithCredentials(
      500,
      { success: false, error: "Unable to load listings" },
      origin,
    );
  }
};
