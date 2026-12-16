import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import type { Client } from "pg";
import sharp, { type Sharp } from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "../../src/lambda/db.js";
import type { ScanResultEvent } from "../../src/lambda/process-listing-photo.js";
import { startSession } from "../../src/lambda/property-manager-sessions.js";
import { testClient, truncateAll } from "./support.js";

const { sendMock } = vi.hoisted(() => ({ sendMock: vi.fn() }));

vi.mock("@aws-sdk/client-s3", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aws-sdk/client-s3")>()),
  S3Client: class {
    send = sendMock;
  },
}));

vi.stubEnv("IMAGES_BUCKET_NAME", "images-bucket");
const { handler } = await import("../../src/lambda/process-listing-photo.js");

const UID = 100000000;
const OWNER = "00000000-0000-4000-8000-000000000001";
const OTHER_MANAGER = "00000000-0000-4000-8000-000000000002";
const file = (n: number) => `0b9f3c1e-8d2a-4c6b-9e1f-2a3b4c5d6e7${n}.jpg`;

let db: Client;
let jpeg: Buffer;

beforeAll(async () => {
  db = await testClient();
  jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#205493" } })
    .jpeg()
    .toBuffer();
});

afterAll(async () => {
  const pool = await getPool();
  await pool.end();
  await db.end();
});

beforeEach(async () => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await truncateAll(db);
  // Signing in is what creates a property manager, which listings need as their owner
  for (const residentId of [OWNER, OTHER_MANAGER]) {
    await startSession(
      { residentId, email: `${residentId}@example.com`, phoneNumber: "+16095550100" },
      new Date(Date.now() + 60 * 60 * 1000),
    );
  }
});

const ownDraft = (photoKeys: string[] = []) =>
  db.query(
    `INSERT INTO listings (
       uid, owner_resident_id, last_updated, shown_to_public,
       name, address, city, zip_code, amenities, photo_keys
     ) VALUES ($1, $2, NOW(), false, 'Maple Court', '12 Maple Ave', 'Trenton', '08608', '{}', $3)`,
    [UID, OWNER, photoKeys],
  );

const storedKeys = async (): Promise<string[]> =>
  (await db.query("SELECT photo_keys FROM listings WHERE uid = $1", [UID])).rows[0].photo_keys;

// S3 as the upload Lambda left it: each quarantined object, with its owner
const quarantine = (body: Buffer = jpeg, owner = OWNER) =>
  sendMock.mockImplementation(async (command) =>
    command instanceof GetObjectCommand
      ? {
          Metadata: { "resident-id": owner },
          Body: { transformToByteArray: async () => new Uint8Array(body) },
        }
      : {},
  );

const scanned = (
  n = 1,
  scanResultStatus = "NO_THREATS_FOUND",
  objectKey = `quarantine/${UID}/${file(n)}`,
) =>
  ({
    detail: {
      s3ObjectDetails: { bucketName: "images-bucket", objectKey },
      scanResultDetails: { scanResultStatus },
    },
  }) as ScanResultEvent;

const deleted = () =>
  sendMock.mock.calls
    .map(([command]) => command)
    .filter((command) => command instanceof DeleteObjectCommand)
    .map((command) => command.input.Key);

const published = () =>
  sendMock.mock.calls
    .map(([command]) => command)
    .filter((command) => command instanceof PutObjectCommand)
    .map((command) => command.input.Key);

describe("process-listing-photo against a real database", () => {
  it("appends a clean upload to its listing and empties quarantine", async () => {
    await ownDraft([`photos/${UID}/old.jpg`]);
    quarantine();

    await handler(scanned());

    expect(await storedKeys()).toEqual([`photos/${UID}/old.jpg`, `photos/${UID}/${file(1)}`]);
    expect(published()).toEqual([`photos/${UID}/${file(1)}`]);
    expect(deleted()).toEqual([`quarantine/${UID}/${file(1)}`]);
  });

  it.each([
    ["png", (image: Sharp) => image.png()],
    ["webp", (image: Sharp) => image.webp()],
  ])("publishes a %s as one", async (ext, encode) => {
    await ownDraft();
    quarantine(await encode(sharp(jpeg)).toBuffer());
    const name = file(1).replace(/jpg$/, ext);

    await handler(scanned(1, "NO_THREATS_FOUND", `quarantine/${UID}/${name}`));

    expect(await storedKeys()).toEqual([`photos/${UID}/${name}`]);
  });

  it("adds a photo once, even when its event is delivered twice", async () => {
    await ownDraft();
    quarantine();

    await Promise.all([handler(scanned()), handler(scanned())]);
    await handler(scanned());

    expect(await storedKeys()).toEqual([`photos/${UID}/${file(1)}`]);
    expect(deleted()).not.toContain(`photos/${UID}/${file(1)}`);
  });

  it("drops an upload that arrives after the listing filled up, taking back its copy", async () => {
    const full = Array.from({ length: 20 }, (_, i) => `photos/${UID}/${i}.jpg`);
    await ownDraft(full);
    quarantine();

    await handler(scanned());

    expect(await storedKeys()).toEqual(full);
    expect(deleted()).toEqual([`photos/${UID}/${file(1)}`, `quarantine/${UID}/${file(1)}`]);
  });

  it("gives the last slot to just one of two uploads finishing together", async () => {
    await ownDraft(Array.from({ length: 19 }, (_, i) => `photos/${UID}/${i}.jpg`));
    quarantine();

    await Promise.all([handler(scanned(1)), handler(scanned(2))]);

    const keys = await storedKeys();
    expect(keys).toHaveLength(20);
    const loser = [file(1), file(2)].find((name) => !keys.includes(`photos/${UID}/${name}`));
    expect(deleted()).toContain(`photos/${UID}/${loser}`);
  });

  it("won't add a photo to a listing its uploader doesn't own", async () => {
    await ownDraft();
    quarantine(jpeg, OTHER_MANAGER);

    await handler(scanned());

    expect(await storedKeys()).toEqual([]);
    expect(deleted()).toEqual([`photos/${UID}/${file(1)}`, `quarantine/${UID}/${file(1)}`]);
  });

  it("deletes what failed its scan or isn't the JPEG it claims, never touching the listing", async () => {
    await ownDraft();

    await handler(scanned(1, "THREATS_FOUND"));
    quarantine(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]));
    await handler(scanned(2));
    quarantine(await sharp(jpeg).png().toBuffer());
    await handler(scanned(3));

    expect(await storedKeys()).toEqual([]);
    expect(published()).toEqual([]);
    expect(deleted()).toEqual([1, 2, 3].map((n) => `quarantine/${UID}/${file(n)}`));
  });

  it("leaves the upload and the listing alone when S3 fails, so the retry can finish", async () => {
    await ownDraft();
    sendMock.mockRejectedValue(new Error("SlowDown"));

    await expect(handler(scanned())).rejects.toThrow("SlowDown");
    expect(await storedKeys()).toEqual([]);
  });

  it("ignores scan results that aren't quarantined uploads, or are already handled", async () => {
    await ownDraft();
    sendMock.mockRejectedValue(Object.assign(new Error("gone"), { name: "NoSuchKey" }));

    await handler(scanned(1, "NO_THREATS_FOUND", `photos/${UID}/${file(1)}`));
    await handler(scanned());

    expect(await storedKeys()).toEqual([]);
    expect(published()).toEqual([]);
    expect(deleted()).toEqual([]);
  });
});
