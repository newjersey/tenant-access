import {
  PRICING_TYPES,
  type PricingType,
  SELECTION_METHODS,
  type SelectionMethod,
} from "./listing-columns.js";

export interface NewListing {
  name: string;
  address: string;
  city: string;
  zipCode: string;
  rent: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  description: string | null;
  units: number | null;
  squareFeet: number | null;
  pricingType: PricingType | null;
  selectionMethod: SelectionMethod | null;
}

const MAX_SHORT_TEXT = 200;
const MAX_DESCRIPTION = 5000;
const ZIP_PATTERN = /^\d{5}$/;

const text = (value: unknown, maxLength: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : undefined;
};

const wholeNumber = (value: unknown, min: number, max: number): number | undefined =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max
    ? (value as number)
    : undefined;

const bathroomCount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value * 2) && value >= 0.5 && value <= 10
    ? value
    : undefined;

const oneOf =
  <T extends string>(allowed: readonly T[]) =>
  (value: unknown): T | undefined =>
    allowed.find((option) => option === value);

const optional = <T>(
  value: unknown,
  parse: (value: unknown) => T | undefined,
): T | null | undefined =>
  value === undefined || value === null || value === "" ? null : parse(value);

export function validateDraftListing(body: string | null): NewListing | undefined {
  let input: unknown;
  try {
    input = JSON.parse(body ?? "");
  } catch {
    return undefined;
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;

  const fields = input as Record<string, unknown>;
  const zipCode = text(fields.zipCode, 5);
  const listing = {
    name: text(fields.name, MAX_SHORT_TEXT),
    address: text(fields.address, MAX_SHORT_TEXT),
    city: text(fields.city, MAX_SHORT_TEXT),
    zipCode: zipCode && ZIP_PATTERN.test(zipCode) ? zipCode : undefined,
    rent: optional(fields.rent, (value) => wholeNumber(value, 1, 999_999)),
    bedrooms: optional(fields.bedrooms, (value) => wholeNumber(value, 0, 10)),
    bathrooms: optional(fields.bathrooms, bathroomCount),
    description: optional(fields.description, (value) => text(value, MAX_DESCRIPTION)),
    units: optional(fields.units, (value) => wholeNumber(value, 1, 50)),
    squareFeet: optional(fields.squareFeet, (value) => wholeNumber(value, 1, 5000)),
    pricingType: optional(fields.pricingType, oneOf(PRICING_TYPES)),
    selectionMethod: optional(fields.selectionMethod, oneOf(SELECTION_METHODS)),
  };

  return Object.values(listing).some((value) => value === undefined)
    ? undefined
    : (listing as NewListing);
}

export function readRequestedStatus(body: string | null): boolean | undefined {
  let input: unknown;
  try {
    input = JSON.parse(body ?? "");
  } catch {
    return undefined;
  }
  const status = (input as { status?: unknown } | null)?.status;
  if (status === "published") return true;
  if (status === "draft") return false;
  return undefined;
}
