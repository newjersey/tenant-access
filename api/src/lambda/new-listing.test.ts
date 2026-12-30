import { describe, expect, it } from "vitest";
import { validateDraftListing } from "./new-listing.js";

const IDENTITY = {
  name: "Maple Court",
  address: "12 Maple Ave",
  city: "Trenton",
  zipCode: "08608",
};

const EXAMPLE = {
  ...IDENTITY,
  rent: 1450,
  bedrooms: 0,
  bathrooms: 1.5,
  description: "Sunny corner unit",
};

const UNFILLED = { rent: null, bedrooms: null, bathrooms: null, description: null };

describe("validateDraftListing", () => {
  it("accepts a complete listing", () => {
    expect(validateDraftListing(JSON.stringify(EXAMPLE))).toEqual(EXAMPLE);
  });

  it("accepts a draft with just a name and address, leaving the rest null", () => {
    expect(validateDraftListing(JSON.stringify(IDENTITY))).toEqual({ ...IDENTITY, ...UNFILLED });
  });

  it("treats nulls and blanks as left out", () => {
    const body = { ...EXAMPLE, rent: null, bedrooms: "", description: "" };

    expect(validateDraftListing(JSON.stringify(body))).toEqual({
      ...EXAMPLE,
      rent: null,
      bedrooms: null,
      description: null,
    });
  });

  it.each(["name", "address", "city", "zipCode"])("rejects a draft without %s", (field) => {
    expect(
      validateDraftListing(JSON.stringify({ ...EXAMPLE, [field]: undefined })),
    ).toBeUndefined();
  });

  it.each([
    ["rent", 0],
    ["bedrooms", 1.5],
    ["bathrooms", 0.25],
    ["description", 5],
  ])("rejects an invalid %s rather than dropping it", (field, value) => {
    expect(validateDraftListing(JSON.stringify({ ...EXAMPLE, [field]: value }))).toBeUndefined();
  });
});
