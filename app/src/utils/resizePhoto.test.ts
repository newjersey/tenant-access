import { describe, expect, it, vi } from "vitest";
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
  it("sends a photo the API will already take as it is", async () => {
    const photo = new Blob([new Uint8Array(MAX_UPLOAD_BYTES)], { type: "image/png" });

    expect(await resizePhoto(photo)).toBe(photo);
  });
});
