import { describe, expect, it } from "vitest";
import { parseNewListing } from "./new-listing.js";

const VALID = {
  name: "Maple Court",
  address: "12 Maple Ave",
  city: "Trenton",
  zipCode: "08608",
  rent: 1450,
  bedrooms: 0,
  bathrooms: 1.5,
  description: "Sunny corner unit",
};

const parse = (fields: Record<string, unknown>) => parseNewListing(JSON.stringify(fields));

describe("parseNewListing", () => {
  it("accepts a complete listing, trimming its text", () => {
    expect(parse({ ...VALID, name: "  Maple Court  " })).toEqual(VALID);
  });

  it.each([undefined, null, ""])("treats a description of %j as none", (description) => {
    expect(parse({ ...VALID, description })?.description).toBeNull();
  });

  it("ignores fields it doesn't know, like an owner", () => {
    expect(parse({ ...VALID, ownerResidentId: "someone-else" })).toEqual(VALID);
  });

  it.each([
    ["not JSON", "{"],
    ["a missing body", null],
    ["an array", "[]"],
    ["a bare string", '"listing"'],
  ])("rejects %s", (_, body) => {
    expect(parseNewListing(body)).toBeUndefined();
  });

  it.each([
    ["a missing name", { name: undefined }],
    ["a blank address", { address: "   " }],
    ["an overlong city", { city: "x".repeat(201) }],
    ["a 4-digit ZIP", { zipCode: "8608" }],
    ["a ZIP+4", { zipCode: "08608-1234" }],
    ["a rent of zero", { rent: 0 }],
    ["fractional rent", { rent: 1450.5 }],
    ["rent as a string", { rent: "1450" }],
    ["negative bedrooms", { bedrooms: -1 }],
    ["11 bedrooms", { bedrooms: 11 }],
    ["zero bathrooms", { bathrooms: 0 }],
    ["a quarter bath", { bathrooms: 1.25 }],
    ["a description that isn't text", { description: 5 }],
    ["an overlong description", { description: "x".repeat(5001) }],
  ])("rejects %s", (_, overrides) => {
    expect(parse({ ...VALID, ...overrides })).toBeUndefined();
  });
});
