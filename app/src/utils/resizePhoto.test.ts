import { describe, expect, it } from "vitest";
import { fitWithin } from "./resizePhoto";

describe("fitWithin", () => {
  it.each([
    ["a landscape photo by its width", 4032, 3024, { width: 1600, height: 1200 }],
    ["a portrait photo by its height", 3024, 4032, { width: 1200, height: 1600 }],
    ["a square photo on both sides", 2000, 2000, { width: 1600, height: 1600 }],
    ["to whole pixels", 4000, 2251, { width: 1600, height: 900 }],
  ])("shrinks %s", (_, width, height, expected) => {
    expect(fitWithin(width, height)).toEqual(expected);
  });

  it("leaves a photo that already fits alone, rather than enlarging it", () => {
    expect(fitWithin(1200, 800)).toEqual({ width: 1200, height: 800 });
  });
});
