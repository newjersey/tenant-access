import sharp, { type Sharp } from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScanResultEvent } from "./process-listing-photo.js";

const { queryMock, sendMock } = vi.hoisted(() => ({ queryMock: vi.fn(), sendMock: vi.fn() }));

vi.mock("./db.js", () => ({ getPool: async () => ({ query: queryMock }) }));
vi.mock("@aws-sdk/client-s3", () => {
  const command = (kind: string) =>
    class {
      kind = kind;
      constructor(public input: Record<string, unknown>) {}
    };
  return {
    S3Client: class {
      send = sendMock;
    },
    GetObjectCommand: command("get"),
    PutObjectCommand: command("put"),
    DeleteObjectCommand: command("delete"),
  };
});

const BUCKET = "images-bucket";
const ID = "0b9f3c1e-8d2a-4c6b-9e1f-2a3b4c5d6e7f";
const FILE = `${ID}.jpg`;
const QUARANTINED = `quarantine/100000000/${FILE}`;
const PUBLISHED = `photos/100000000/${ID}.webp`;

const scanned = (
  objectKey = QUARANTINED,
  scanResultStatus = "NO_THREATS_FOUND",
  bucketName = BUCKET,
) =>
  ({
    detail: { s3ObjectDetails: { bucketName, objectKey }, scanResultDetails: { scanResultStatus } },
  }) as ScanResultEvent;

// 40x20 and blue, as a phone held sideways would save it: EXIF says to turn it to 20x40
const phonePhoto = () =>
  sharp({ create: { width: 40, height: 20, channels: 3, background: "#205493" } })
    .withMetadata({ orientation: 6 })
    .withExif({ IFD0: { Make: "Phone", Model: "X" }, IFD3: { GPSLatitudeRef: "N" } });

const stored = (bytes: Buffer, failing?: string) =>
  sendMock.mockImplementation(async (command) => {
    if (command.kind === failing) throw new Error("SlowDown");
    return command.kind === "get"
      ? { Body: { transformToByteArray: async () => new Uint8Array(bytes) } }
      : {};
  });

const sent = (kind?: string) =>
  sendMock.mock.calls
    .map(([command]) => command)
    .filter((command) => !kind || command.kind === kind);

let handler: typeof import("./process-listing-photo.js").handler;

describe("process-listing-photo handler", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("IMAGES_BUCKET_NAME", BUCKET);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    queryMock.mockResolvedValue({ rowCount: 1 });
    ({ handler } = await import("./process-listing-photo.js"));
  });

  it("publishes a clean upload, turned upright and stripped of EXIF, then empties quarantine", async () => {
    const original = await phonePhoto().jpeg().toBuffer();
    expect(await sharp(original).metadata()).toMatchObject({
      orientation: 6,
      exif: expect.anything(),
    });
    stored(original);

    await handler(scanned());

    const [put] = sent("put");
    expect(put.input).toMatchObject({
      Bucket: BUCKET,
      Key: PUBLISHED,
      ContentType: "image/webp",
      CacheControl: "public, max-age=31536000, immutable",
    });
    const published = await sharp(put.input.Body as Buffer).metadata();
    expect(published).toMatchObject({ format: "webp", width: 20, height: 40 });
    expect(published.exif).toBeUndefined();
    expect(published.orientation).toBeUndefined();
    expect(sent().map((command) => [command.kind, command.input.Key])).toEqual([
      ["get", QUARANTINED],
      ["put", PUBLISHED],
      ["delete", QUARANTINED],
    ]);
  });

  it.each([
    // ["jpeg", (image: Sharp) => image.jpeg()],  should this be here too?
    ["png", (image: Sharp) => image.png()],
    ["webp", (image: Sharp) => image.webp()],
  ])("publishes a %s as a WebP", async (ext, encode) => {
    stored(await encode(phonePhoto()).toBuffer());

    await handler(scanned(QUARANTINED.replace(/jpg$/, ext)));

    const [put] = sent("put");
    expect(put.input).toMatchObject({ Key: PUBLISHED, ContentType: "image/webp" });
    expect((await sharp(put.input.Body as Buffer).metadata()).format).toBe("webp");
  });

  it("deletes an upload that failed its scan, without reading or publishing it", async () => {
    await handler(scanned(QUARANTINED, "THREATS_FOUND"));

    expect(sent().map((command) => [command.kind, command.input.Key])).toEqual([
      ["delete", QUARANTINED],
    ]);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it.each([
    ["another bucket", scanned(QUARANTINED, "NO_THREATS_FOUND", "other-bucket")],
    ["a key that wanders out of its listing", scanned(`quarantine/100000000/../${FILE}`)],
  ])("leaves a scan result for %s alone", async (_, event) => {
    await handler(event);

    expect(sendMock).not.toHaveBeenCalled();
    expect(queryMock).not.toHaveBeenCalled();
  });

  it.each([
    ["is a PNG under a .jpg name", async () => phonePhoto().png().toBuffer()],
    [
      "is past 50 megapixels",
      async () =>
        sharp({ create: { width: 7072, height: 7072, channels: 3, background: "#fff" } })
          .jpeg()
          .toBuffer(),
    ],
  ])("deletes an upload that %s, without publishing it", async (_, make) => {
    stored(await make());

    await handler(scanned());

    expect(sent("put")).toEqual([]);
    expect(sent("delete").map((command) => command.input.Key)).toEqual([QUARANTINED]);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it.each(["get", "put"])(
    "throws when the S3 %s fails, leaving quarantine alone",
    async (failing) => {
      stored(await phonePhoto().jpeg().toBuffer(), failing);

      await expect(handler(scanned())).rejects.toThrow("SlowDown");
      expect(sent("delete")).toEqual([]);
    },
  );

  it("throws when the database fails, leaving quarantine alone", async () => {
    stored(await phonePhoto().jpeg().toBuffer());
    queryMock.mockRejectedValue(new Error("connection refused"));

    await expect(handler(scanned())).rejects.toThrow("connection refused");
    expect(sent("delete")).toEqual([]);
  });
});
