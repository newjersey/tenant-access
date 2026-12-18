import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { firstThatFits, fitWithin, MAX_UPLOAD_BYTES, resizePhoto } from "./resizePhoto";

describe("fitWithin", () => {
  it.each([
    ["a landscape photo by its width", 4032, 3024, { width: 1600, height: 1200 }],
    ["a portrait photo by its height", 3024, 4032, { width: 1200, height: 1600 }],
    ["a square photo on both sides", 2000, 2000, { width: 1600, height: 1600 }],
    ["to whole pixels", 4000, 2251, { width: 1600, height: 900 }],
  ])("shrinks %s", (_, width, height, expected) => {
    expect(fitWithin(width, height, 1600)).toEqual(expected);
  });

  it("leaves a photo that already fits alone, rather than enlarging it", () => {
    expect(fitWithin(1200, 800, 1600)).toEqual({ width: 1200, height: 800 });
  });
});

describe("firstThatFits", () => {
  const ofSize = (bytes: number) => new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });

  it("stops at the largest size that fits under the API's limit", async () => {
    const encode = vi.fn(async (maxEdge: number) =>
      ofSize(maxEdge > 3200 ? MAX_UPLOAD_BYTES + 1 : MAX_UPLOAD_BYTES),
    );

    expect((await firstThatFits(encode)).size).toBe(MAX_UPLOAD_BYTES);
    expect(encode.mock.calls).toEqual([[4096], [3200]]);
  });

  it("hands back the smallest try when none fit, so the API can turn it away", async () => {
    const encode = vi.fn(async (maxEdge: number) => ofSize(MAX_UPLOAD_BYTES + maxEdge));

    expect((await firstThatFits(encode)).size).toBe(MAX_UPLOAD_BYTES + 1600);
    expect(encode).toHaveBeenCalledTimes(4);
  });
});

describe("resizePhoto", () => {
  const bitmap = (width: number, height: number) => ({ width, height, close: vi.fn() });
  const decodesAs = (decoded: ReturnType<typeof bitmap>) =>
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => decoded),
    );
  const contexts: ReturnType<typeof fakeContext>[] = [];
  const fakeContext = () => ({
    fillStyle: "",
    imageSmoothingQuality: "low",
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  });
  // Each canvas's JPEG weighs as much as the encodeSize callback says for its width
  let encodeSize: (width: number) => number | null;

  const large = () => new Blob([new Uint8Array(MAX_UPLOAD_BYTES + 1)], { type: "image/png" });
  const canvasSizes = () =>
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mock.contexts.map((canvas) => {
      const { width, height } = canvas as HTMLCanvasElement;
      return [width, height];
    });

  beforeEach(() => {
    contexts.length = 0;
    encodeSize = () => 1000;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => {
      const context = fakeContext();
      contexts.push(context);
      return context;
    }) as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
      this: HTMLCanvasElement,
      callback,
      type,
    ) {
      const size = encodeSize(this.width);
      callback(size === null ? null : new Blob([new Uint8Array(size)], { type }));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("sends a photo the API will already take as it is", async () => {
    const photo = new Blob([new Uint8Array(MAX_UPLOAD_BYTES)], { type: "image/png" });
    vi.stubGlobal("createImageBitmap", vi.fn());

    expect(await resizePhoto(photo)).toBe(photo);
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it("turns a larger one into a JPEG at full size when that fits, upright and on white", async () => {
    const decoded = bitmap(3000, 2000);
    decodesAs(decoded);
    const photo = large();

    const resized = await resizePhoto(photo);

    expect(resized).toMatchObject({ type: "image/jpeg", size: 1000 });
    expect(createImageBitmap).toHaveBeenCalledWith(photo, { imageOrientation: "from-image" });
    expect(canvasSizes()).toEqual([[3000, 2000]]);
    expect(HTMLCanvasElement.prototype.toBlob).toHaveBeenCalledWith(
      expect.any(Function),
      "image/jpeg",
      0.9,
    );
    const [context] = contexts;
    // White first, so a PNG's transparent areas don't turn black as JPEG
    expect(context.fillStyle).toBe("#fff");
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 3000, 2000);
    expect(context.fillRect.mock.invocationCallOrder[0]).toBeLessThan(
      context.drawImage.mock.invocationCallOrder[0],
    );
    expect(context.imageSmoothingQuality).toBe("high");
    expect(context.drawImage).toHaveBeenCalledWith(decoded, 0, 0, 3000, 2000);
    expect(decoded.close).toHaveBeenCalledOnce();
  });

  it("shrinks it step by step until the JPEG fits under the API's limit", async () => {
    decodesAs(bitmap(6000, 4000));
    encodeSize = (width) => (width > 2400 ? MAX_UPLOAD_BYTES + 1 : MAX_UPLOAD_BYTES);

    const resized = await resizePhoto(large());

    expect(resized.size).toBe(MAX_UPLOAD_BYTES);
    expect(canvasSizes()).toEqual([
      [4096, 2731],
      [3200, 2133],
      [2400, 1600],
    ]);
  });

  it("decodes a large photo only once, however many sizes it tries", async () => {
    decodesAs(bitmap(6000, 4000));
    encodeSize = () => MAX_UPLOAD_BYTES + 1;

    await resizePhoto(large());

    expect(createImageBitmap).toHaveBeenCalledOnce();
    expect(canvasSizes()).toHaveLength(4);
  });

  it.each([
    ["the browser can't encode it", () => (encodeSize = () => null), "Photo couldn't be encoded"],
    [
      "there's no 2D canvas",
      () => vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null),
      "Canvas 2D context unavailable",
    ],
  ])("fails when %s, still releasing the decoded photo", async (_, breakIt, message) => {
    const decoded = bitmap(3000, 2000);
    decodesAs(decoded);
    breakIt();

    await expect(resizePhoto(large())).rejects.toThrow(message);
    expect(decoded.close).toHaveBeenCalledOnce();
  });

  it("fails when the file won't decode as an image", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        throw new DOMException("bad image", "InvalidStateError");
      }),
    );

    await expect(resizePhoto(large())).rejects.toThrow("bad image");
    expect(HTMLCanvasElement.prototype.toBlob).not.toHaveBeenCalled();
  });
});
