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
  units: 4,
  squareFeet: 850,
  pricingType: "income_based",
  selectionMethod: "lottery",
};

const UNFILLED = {
  rent: null,
  bedrooms: null,
  bathrooms: null,
  description: null,
  units: null,
  squareFeet: null,
  pricingType: null,
  selectionMethod: null,
};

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

  it.each([
    ["units", 1],
    ["units", 50],
    ["squareFeet", 1],
    ["squareFeet", 5000],
  ])("accepts %s at the limit of %s", (field, value) => {
    expect(validateDraftListing(JSON.stringify({ ...EXAMPLE, [field]: value }))).toMatchObject({
      [field]: value,
    });
  });

  it.each([
    ["pricingType", ["fixed_price", "income_based", "median_income_based"]],
    ["selectionMethod", ["first_come_first_served", "waitlist", "lottery"]],
  ])("accepts every %s", (field, options) => {
    for (const value of options) {
      expect(validateDraftListing(JSON.stringify({ ...EXAMPLE, [field]: value }))).toMatchObject({
        [field]: value,
      });
    }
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
    ["units", 0],
    ["units", 51],
    ["units", 1.5],
    ["squareFeet", 0],
    ["squareFeet", 5001],
    ["pricingType", "free"],
    ["selectionMethod", "first-come"],
  ])("rejects an invalid %s rather than dropping it", (field, value) => {
    expect(validateDraftListing(JSON.stringify({ ...EXAMPLE, [field]: value }))).toBeUndefined();
  });
});
