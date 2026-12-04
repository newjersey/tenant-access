import { describe, expect, it } from "vitest";
import { parseNewListing } from "./new-listing.js";

const EXAMPLE = {
  name: "Maple Court",
  address: "12 Maple Ave",
  city: "Trenton",
  zipCode: "08608",
  rent: 1450,
  bedrooms: 0,
  bathrooms: 1.5,
  description: "Sunny corner unit",
};

describe("parseNewListing", () => {
  it("accepts a complete listing", () => {
    expect(parseNewListing(JSON.stringify(EXAMPLE))).toEqual(EXAMPLE);
  });
});
