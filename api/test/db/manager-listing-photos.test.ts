import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import type { APIGatewayProxyEvent } from "aws-lambda";
import type { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "../../src/lambda/db.js";
import { startSession } from "../../src/lambda/property-manager-sessions.js";
import { makeListing, seedListing, testClient, truncateAll } from "./support.js";

const { sendMock } = vi.hoisted(() => ({ sendMock: vi.fn() }));

vi.mock("@aws-sdk/client-s3", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aws-sdk/client-s3")>()),
  S3Client: class {
    send = sendMock;
  },
}));

const ORIGIN = "https://app.example.gov";
vi.stubEnv("ALLOWED_ORIGINS", ORIGIN);
vi.stubEnv("IMAGES_BUCKET_NAME", "images-bucket");
const { handler } = await import("../../src/lambda/manager-listing-photos.js");

const UID = 100000000;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PHOTO_KEY = /^photos\/100000000\/[0-9a-f-]{36}\.jpg$/;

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
  vi.clearAllMocks();
  sendMock.mockResolvedValue({});
  await truncateAll(db);
});

const residentId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

const signIn = (n: number) =>
  startSession(
    { residentId: residentId(n), email: `manager${n}@example.com`, phoneNumber: "+16095550100" },
    new Date(Date.now() + 60 * 60 * 1000),
  );

const ownDraft = (n: number, photoKeys: string[] = []) =>
  db.query(
    `INSERT INTO listings (
       uid, owner_resident_id, last_updated, shown_to_public,
       name, address, city, zip_code, amenities, photo_keys
     ) VALUES ($1, $2, NOW(), false, 'Maple Court', '12 Maple Ave', 'Trenton', '08608', '{}', $3)`,
    [UID, residentId(n), photoKeys],
  );

const storedKeys = async (uid = UID): Promise<string[]> =>
  (await db.query("SELECT photo_keys FROM listings WHERE uid = $1", [uid])).rows[0].photo_keys;

interface Call {
  token?: string;
  uid?: string;
  file?: string;
  body?: Buffer;
  base64?: boolean;
  origin?: string;
}

async function call(
  method: string,
  { token, uid = String(UID), file, body, base64 = true, origin = ORIGIN }: Call,
) {
  const event = {
    httpMethod: method,
    headers: { Cookie: token ? `session=${token}` : undefined, Origin: origin },
    pathParameters: { uid, ...(file === undefined ? {} : { file }) },
    body: body === undefined ? null : body.toString(base64 ? "base64" : "latin1"),
    isBase64Encoded: body !== undefined && base64,
  } as unknown as APIGatewayProxyEvent;
  const response = await handler(event);
  return { ...response, json: JSON.parse(response.body) };
}

const sentCommands = () => sendMock.mock.calls.map(([command]) => command);

describe("manager-listing-photos against a real database", () => {
  it("stores an upload under a random name and appends it to the listing", async () => {
    const token = await signIn(1);
    await ownDraft(1);

    const result = await call("POST", { token, body: JPEG });

    expect(result.statusCode).toBe(201);
    expect(result.json.photoKeys).toEqual([expect.stringMatching(PHOTO_KEY)]);
    expect(await storedKeys()).toEqual(result.json.photoKeys);
    const [put] = sentCommands();
    expect(put).toBeInstanceOf(PutObjectCommand);
    expect(put.input).toMatchObject({
      Bucket: "images-bucket",
      Key: result.json.photoKeys[0],
      ContentType: "image/jpeg",
    });
  });

  it.each([
    ["png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]), "image/png"],
    ["webp", Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 ", "latin1"), "image/webp"],
  ])("names a %s upload by what its bytes say it is", async (ext, body, contentType) => {
    const token = await signIn(1);
    await ownDraft(1);

    const result = await call("POST", { token, body });

    expect(result.json.photoKeys[0]).toMatch(new RegExp(`\\.${ext}$`));
    expect(sentCommands()[0].input.ContentType).toBe(contentType);
  });

  it.each([
    ["a body that isn't an image", Buffer.from("<svg onload=alert(1)>"), true, 415],
    ["a non-binary body", JPEG, false, 415],
    ["an image over 4 MB", Buffer.concat([JPEG, Buffer.alloc(4 * 1024 * 1024)]), true, 413],
  ])("refuses %s without storing anything", async (_, body, base64, status) => {
    const token = await signIn(1);
    await ownDraft(1);

    expect((await call("POST", { token, body, base64 })).statusCode).toBe(status);
    expect(sendMock).not.toHaveBeenCalled();
    expect(await storedKeys()).toEqual([]);
  });

  it("won't add photos to another manager's listing or a scraped one", async () => {
    await signIn(1);
    await ownDraft(1);
    await seedListing(db, makeListing(1004416));
    const token = await signIn(2);

    expect((await call("POST", { token, body: JPEG })).statusCode).toBe(404);
    expect((await call("POST", { token, uid: "1004416", body: JPEG })).statusCode).toBe(404);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("stops at 20 photos without touching S3", async () => {
    const token = await signIn(1);
    await ownDraft(
      1,
      Array.from({ length: 20 }, (_, i) => `photos/${UID}/${i}.jpg`),
    );

    const result = await call("POST", { token, body: JPEG });

    expect(result.statusCode).toBe(409);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("gives the last slot to one of two racing uploads, deleting the loser's object", async () => {
    const token = await signIn(1);
    await ownDraft(
      1,
      Array.from({ length: 19 }, (_, i) => `photos/${UID}/${i}.jpg`),
    );
    // A slow put lets both uploads pass the count check before either appends
    sendMock.mockImplementation((command) =>
      command instanceof PutObjectCommand
        ? new Promise((resolve) => setTimeout(resolve, 100))
        : Promise.resolve({}),
    );

    const results = await Promise.all([
      call("POST", { token, body: JPEG }),
      call("POST", { token, body: JPEG }),
    ]);

    expect(results.map((result) => result.statusCode).sort()).toEqual([201, 409]);
    expect(await storedKeys()).toHaveLength(20);
    const deleted = sentCommands().filter((command) => command instanceof DeleteObjectCommand);
    expect(deleted).toHaveLength(1);
    expect(await storedKeys()).not.toContain(deleted[0].input.Key);
  });

  it("removes a photo from the listing and from S3", async () => {
    const token = await signIn(1);
    await ownDraft(1);
    const [key] = (await call("POST", { token, body: JPEG })).json.photoKeys;
    sendMock.mockClear();

    const result = await call("DELETE", { token, file: key.split("/")[2] });

    expect(result.statusCode).toBe(200);
    expect(result.json.photoKeys).toEqual([]);
    expect(await storedKeys()).toEqual([]);
    expect(sentCommands()[0]).toBeInstanceOf(DeleteObjectCommand);
    expect(sentCommands()[0].input).toEqual({ Bucket: "images-bucket", Key: key });
  });

  it.each([
    ["isn't on the listing", "0b9f3c1e-8d2a-4c6b-9e1f-2a3b4c5d6e7f.jpg"],
    ["doesn't look like an upload", "../../other/listing.jpg"],
  ])("404s deleting a photo that %s", async (_, file) => {
    const token = await signIn(1);
    await ownDraft(1);

    expect((await call("DELETE", { token, file })).statusCode).toBe(404);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("checks origin, session, method, and uid before touching anything", async () => {
    const token = await signIn(1);
    await ownDraft(1);

    expect(
      (await call("POST", { token, body: JPEG, origin: "https://other.nj.gov" })).statusCode,
    ).toBe(403);
    expect((await call("POST", { body: JPEG })).statusCode).toBe(401);
    expect((await call("GET", { token })).statusCode).toBe(405);
    expect((await call("POST", { token, uid: "12abc", body: JPEG })).statusCode).toBe(404);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("returns a generic 500 when S3 fails, leaving the listing unchanged", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    sendMock.mockRejectedValue(new Error("AccessDenied: images-bucket"));
    const token = await signIn(1);
    await ownDraft(1);

    const result = await call("POST", { token, body: JPEG });

    expect(result.statusCode).toBe(500);
    expect(result.body).not.toContain("images-bucket");
    expect(await storedKeys()).toEqual([]);
  });
});
