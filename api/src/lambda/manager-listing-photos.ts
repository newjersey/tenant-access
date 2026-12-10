import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from "aws-lambda";
import { readCookie, SESSION_COOKIE } from "./cookies.js";
import { getPool } from "./db.js";
import { corsHeaders, headerValue, respondWithCredentials } from "./http-response.js";
import { findSession } from "./property-manager-sessions.js";

// Lambda caps a synchronous request at 6 MB, and that counts the base64 body
// API Gateway hands over: 4 MiB of image is about 5.6 MB once encoded.
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
export const MAX_PHOTOS_PER_LISTING = 20;

const UID_PATTERN = /^\d{1,9}$/;
const FILE_PATTERN = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;
const CACHE_CONTROL = "public, max-age=31536000, immutable";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const s3 = new S3Client({});

// Trust the bytes, not the browser's Content-Type
export function sniffImage(bytes: Buffer): { ext: string; contentType: string } | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", contentType: "image/jpeg" };
  }
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { ext: "png", contentType: "image/png" };
  }
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") {
    return { ext: "webp", contentType: "image/webp" };
  }
  return null;
}

const PHOTO_COUNT_SQL = `
  SELECT cardinality(photo_keys) AS count
  FROM listings
  WHERE uid = $1 AND owner_resident_id = $2
`;

const APPEND_SQL = `
  UPDATE listings
  SET photo_keys = array_append(photo_keys, $3), last_updated = NOW()
  WHERE uid = $1 AND owner_resident_id = $2 AND cardinality(photo_keys) < $4
  RETURNING photo_keys AS "photoKeys"
`;

const REMOVE_SQL = `
  UPDATE listings
  SET photo_keys = array_remove(photo_keys, $3), last_updated = NOW()
  WHERE uid = $1 AND owner_resident_id = $2 AND $3 = ANY(photo_keys)
  RETURNING photo_keys AS "photoKeys"
`;

const NOT_FOUND = { success: false, error: "Listing not found" };
const TOO_MANY = {
  success: false,
  error: `Listings can have at most ${MAX_PHOTOS_PER_LISTING} photos`,
};

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const origin = headerValue(event, "origin");
  const reply = (statusCode: number, body: unknown) =>
    respondWithCredentials(statusCode, body, origin);

  if (!corsHeaders(origin)["Access-Control-Allow-Origin"]) {
    return reply(403, { success: false, error: "Forbidden" });
  }

  try {
    const token = readCookie(event, SESSION_COOKIE);
    const session = token ? await findSession(token) : undefined;
    if (!session) return reply(401, { success: false, error: "Not signed in" });

    const uidParam = event.pathParameters?.uid ?? "";
    if (!UID_PATTERN.test(uidParam)) return reply(404, NOT_FOUND);
    const uid = Number(uidParam);
    const bucket = process.env.IMAGES_BUCKET_NAME;
    const pool = await getPool();

    if (event.httpMethod === "DELETE") {
      const file = event.pathParameters?.file ?? "";
      if (!FILE_PATTERN.test(file)) return reply(404, NOT_FOUND);
      const key = `photos/${uid}/${file}`;

      const { rows } = await pool.query<{ photoKeys: string[] }>(REMOVE_SQL, [
        uid,
        session.residentId,
        key,
      ]);
      if (!rows[0]) return reply(404, NOT_FOUND);

      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      return reply(200, { success: true, photoKeys: rows[0].photoKeys });
    }

    if (event.httpMethod !== "POST") {
      return reply(405, { success: false, error: "Method not allowed" });
    }

    if (!event.isBase64Encoded || !event.body) {
      return reply(415, { success: false, error: "Expected an image" });
    }
    const bytes = Buffer.from(event.body, "base64");
    if (bytes.length > MAX_PHOTO_BYTES) {
      return reply(413, { success: false, error: "Photo is too large" });
    }
    const image = sniffImage(bytes);
    if (!image) return reply(415, { success: false, error: "Expected a JPEG, PNG, or WebP" });

    // Cheap check first, so a full listing never touches S3
    const { rows: counted } = await pool.query<{ count: number }>(PHOTO_COUNT_SQL, [
      uid,
      session.residentId,
    ]);
    if (!counted[0]) return reply(404, NOT_FOUND);
    if (counted[0].count >= MAX_PHOTOS_PER_LISTING) return reply(409, TOO_MANY);

    const key = `photos/${uid}/${randomUUID()}.${image.ext}`;
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: bytes,
        ContentType: image.contentType,
        CacheControl: CACHE_CONTROL,
      }),
    );

    const { rows } = await pool.query<{ photoKeys: string[] }>(APPEND_SQL, [
      uid,
      session.residentId,
      key,
      MAX_PHOTOS_PER_LISTING,
    ]);
    if (!rows[0]) {
      // Lost a race for the last slot, or the listing was deleted mid-upload
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      return reply(409, TOO_MANY);
    }

    return reply(201, { success: true, photoKeys: rows[0].photoKeys });
  } catch (error) {
    console.error("Manager listing photos request failed:", error);
    return reply(500, { success: false, error: "Unable to update photos" });
  }
};
