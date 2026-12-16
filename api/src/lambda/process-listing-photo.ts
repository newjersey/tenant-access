import {
  DeleteObjectCommand,
  GetObjectCommand,
  type GetObjectCommandInput,
  type GetObjectCommandOutput,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { EventBridgeEvent } from "aws-lambda";
import sharp, { type Sharp } from "sharp";
import { getPool } from "./db.js";
import { MAX_PHOTOS_PER_LISTING } from "./manager-listing-photos.js";

export interface ScanResultDetail {
  s3ObjectDetails: { bucketName: string; objectKey: string };
  scanResultDetails: { scanResultStatus: string };
}

export type ScanResultEvent = EventBridgeEvent<
  "GuardDuty Malware Protection Object Scan Result",
  ScanResultDetail
>;

// As manager-listing-photos names them: quarantine/<uid>/<uuid>.<ext>
const QUARANTINE_KEY = /^quarantine\/(\d{1,9})\/([0-9a-f-]{36}\.(jpg|png|webp))$/;
// Far more than any photo the browser sends, and it caps how much memory a decode can take
const MAX_INPUT_PIXELS = 50_000_000;
const CACHE_CONTROL = "public, max-age=31536000, immutable";

// Each upload is re-encoded in the format it claimed, which also drops EXIF, GPS included
const FORMATS = {
  jpg: {
    detected: "jpeg",
    contentType: "image/jpeg",
    encode: (image: Sharp) => image.jpeg({ quality: 90, mozjpeg: true }),
  },
  png: { detected: "png", contentType: "image/png", encode: (image: Sharp) => image.png() },
  webp: {
    detected: "webp",
    contentType: "image/webp",
    encode: (image: Sharp) => image.webp({ quality: 90 }),
  },
} as const;

// A no-op when the key is already there, so a redelivered event can't add it twice
const APPEND_SQL = `
  UPDATE listings
  SET photo_keys = CASE WHEN $3 = ANY(photo_keys) THEN photo_keys
                        ELSE array_append(photo_keys, $3) END,
      last_updated = NOW()
  WHERE uid = $1 AND owner_resident_id = $2
    AND ($3 = ANY(photo_keys) OR cardinality(photo_keys) < $4)
`;

const s3 = new S3Client({});

async function reencode(bytes: Uint8Array, ext: keyof typeof FORMATS): Promise<Buffer | null> {
  const format = FORMATS[ext];
  try {
    const image = sharp(bytes, { autoOrient: true, limitInputPixels: MAX_INPUT_PIXELS });
    // Only the format its first bytes promised, so nothing else libvips can read gets through
    if ((await image.metadata()).format !== format.detected) return null;
    return await format.encode(image.keepIccProfile()).toBuffer();
  } catch (error) {
    console.warn("Photo didn't decode:", error);
    return null;
  }
}

// Undefined once the object's gone, which means an earlier delivery of this event handled it
async function fetchQuarantined(
  input: GetObjectCommandInput,
): Promise<GetObjectCommandOutput | undefined> {
  try {
    return await s3.send(new GetObjectCommand(input));
  } catch (error) {
    if ((error as Error).name === "NoSuchKey") return undefined;
    throw error;
  }
}

export const handler = async (event: ScanResultEvent): Promise<void> => {
  const bucket = process.env.IMAGES_BUCKET_NAME;
  const { bucketName, objectKey } = event.detail.s3ObjectDetails;
  const match = QUARANTINE_KEY.exec(objectKey);
  if (bucketName !== bucket || !match) {
    console.warn(`Ignoring a scan result for ${bucketName}/${objectKey}`);
    return;
  }
  const [, uid, file, ext] = match as unknown as [string, string, string, keyof typeof FORMATS];
  const quarantined = { Bucket: bucket, Key: objectKey };

  const status = event.detail.scanResultDetails.scanResultStatus;
  if (status !== "NO_THREATS_FOUND") {
    console.error(`Dropping ${objectKey}: scan result was ${status}`);
    await s3.send(new DeleteObjectCommand(quarantined));
    return;
  }

  const object = await fetchQuarantined(quarantined);
  if (!object) {
    console.warn(`${objectKey} is already gone, so this event was handled before`);
    return;
  }
  const owner = object.Metadata?.["resident-id"];
  const bytes = await object.Body?.transformToByteArray();
  const photo = owner && bytes ? await reencode(bytes, ext) : null;
  if (!owner || !photo) {
    console.error(`Dropping ${objectKey}: no owner, or not a ${ext} that decodes`);
    await s3.send(new DeleteObjectCommand(quarantined));
    return;
  }

  const key = `photos/${uid}/${file}`;
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: photo,
      ContentType: FORMATS[ext].contentType,
      CacheControl: CACHE_CONTROL,
    }),
  );

  const pool = await getPool();
  const { rowCount } = await pool.query(APPEND_SQL, [
    Number(uid),
    owner,
    key,
    MAX_PHOTOS_PER_LISTING,
  ]);
  if (!rowCount) {
    // Full by now, deleted, or no longer this manager's
    console.warn(`Dropping ${objectKey}: its listing can't take it`);
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }

  await s3.send(new DeleteObjectCommand(quarantined));
};
