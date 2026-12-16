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
const OWNER = "resident-1";
const FILE = "0b9f3c1e-8d2a-4c6b-9e1f-2a3b4c5d6e7f.jpg";
const QUARANTINED = `quarantine/100000000/${FILE}`;
const PUBLISHED = `photos/100000000/${FILE}`;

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

const stored = (
  bytes: Buffer,
  metadata: Record<string, string> | undefined = { "resident-id": OWNER },
) =>
  sendMock.mockImplementation(async (command) =>
    command.kind === "get"
      ? { Metadata: metadata, Body: { transformToByteArray: async () => new Uint8Array(bytes) } }
      : {},
  );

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
      ContentType: "image/jpeg",
      CacheControl: "public, max-age=31536000, immutable",
    });
    const published = await sharp(put.input.Body as Buffer).metadata();
    expect(published).toMatchObject({ format: "jpeg", width: 20, height: 40 });
    expect(published.exif).toBeUndefined();
    expect(published.orientation).toBeUndefined();
    expect(queryMock.mock.calls[0][1]).toEqual([100000000, OWNER, PUBLISHED, 20]);
    expect(sent().map((command) => command.kind)).toEqual(["get", "put", "delete"]);
    expect(sent("delete")[0].input).toEqual({ Bucket: BUCKET, Key: QUARANTINED });
  });

  it.each([
    ["png", "image/png", (image: Sharp) => image.png()],
    ["webp", "image/webp", (image: Sharp) => image.webp()],
  ])("keeps a %s a %s", async (ext, contentType, encode) => {
    stored(await encode(phonePhoto()).toBuffer());

    await handler(scanned(QUARANTINED.replace(/jpg$/, ext)));

    const [put] = sent("put");
    expect(put.input).toMatchObject({
      Key: PUBLISHED.replace(/jpg$/, ext),
      ContentType: contentType,
    });
    expect((await sharp(put.input.Body as Buffer).metadata()).format).toBe(ext);
  });

  it.each(["THREATS_FOUND", "UNSUPPORTED", "ACCESS_DENIED", "FAILED"])(
    "deletes an upload whose scan came back %s, without reading or publishing it",
    async (status) => {
      await handler(scanned(QUARANTINED, status));

      expect(sent().map((command) => [command.kind, command.input.Key])).toEqual([
        ["delete", QUARANTINED],
      ]);
      expect(queryMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["another bucket", scanned(QUARANTINED, "NO_THREATS_FOUND", "other-bucket")],
    ["a published photo", scanned(PUBLISHED)],
    ["a key that wanders out of its listing", scanned(`quarantine/100000000/../${FILE}`)],
    ["an extension uploads never get", scanned(QUARANTINED.replace(/jpg$/, "svg"))],
  ])("leaves a scan result for %s alone", async (_, event) => {
    await handler(event);

    expect(sendMock).not.toHaveBeenCalled();
    expect(queryMock).not.toHaveBeenCalled();
  });

  it.each([
    ["is a PNG under a .jpg name", async () => phonePhoto().png().toBuffer()],
    [
      "only starts like a JPEG",
      async () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a]),
    ],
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

  it("deletes an upload with no owner recorded, without publishing it", async () => {
    stored(await phonePhoto().jpeg().toBuffer(), {});

    await handler(scanned());

    expect(sent("put")).toEqual([]);
    expect(sent("delete").map((command) => command.input.Key)).toEqual([QUARANTINED]);
  });

  it("takes back the published copy when the listing can't take it", async () => {
    stored(await phonePhoto().jpeg().toBuffer());
    queryMock.mockResolvedValue({ rowCount: 0 });

    await handler(scanned());

    expect(sent().map((command) => [command.kind, command.input.Key])).toEqual([
      ["get", QUARANTINED],
      ["put", PUBLISHED],
      ["delete", PUBLISHED],
      ["delete", QUARANTINED],
    ]);
  });

  it("does nothing for a redelivered event whose upload is already gone", async () => {
    sendMock.mockRejectedValue(Object.assign(new Error("gone"), { name: "NoSuchKey" }));

    await handler(scanned());

    expect(sent().map((command) => command.kind)).toEqual(["get"]);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it.each([
    ["reading the upload", "get"],
    ["publishing it", "put"],
  ])("throws when S3 fails %s, so Lambda retries", async (_, failing) => {
    stored(await phonePhoto().jpeg().toBuffer());
    const store = sendMock.getMockImplementation();
    sendMock.mockImplementation(async (command) => {
      if (command.kind === failing) throw new Error("SlowDown");
      return store?.(command);
    });

    await expect(handler(scanned())).rejects.toThrow("SlowDown");
    expect(sent("delete")).toEqual([]);
  });

  it("throws when the database fails, leaving the upload in quarantine for the retry", async () => {
    stored(await phonePhoto().jpeg().toBuffer());
    queryMock.mockRejectedValue(new Error("connection refused"));

    await expect(handler(scanned())).rejects.toThrow("connection refused");
    expect(sent("delete")).toEqual([]);
  });
});
