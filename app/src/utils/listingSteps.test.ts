import { describe, expect, it } from "vitest";
import {
  LISTING_DASHBOARD,
  LISTING_STEPS,
  nextPath,
  previousPath,
  stepPath,
} from "./listingSteps";

describe("listing steps", () => {
  it("runs from the address, through photos, to submitting", () => {
    expect(LISTING_STEPS).toEqual(["address", "photos", "submit"]);
  });

  it("puts each step under the listing, with the address at the dashboard's Edit path", () => {
    expect(stepPath(7, "address")).toBe("/listing-management-dashboard/7/edit");
    expect(stepPath(7, "photos")).toBe("/listing-management-dashboard/7/photos");
    expect(stepPath(":uid", "submit")).toBe("/listing-management-dashboard/:uid/submit");
  });

  it("continues to the next step, and from the last one back to the dashboard", () => {
    expect(nextPath(7, "address")).toBe("/listing-management-dashboard/7/photos");
    expect(nextPath(7, "photos")).toBe("/listing-management-dashboard/7/submit");
    expect(nextPath(7, "submit")).toBe(LISTING_DASHBOARD);
  });

  it("goes back a step, and from the first one back to the dashboard", () => {
    expect(previousPath(7, "submit")).toBe("/listing-management-dashboard/7/photos");
    expect(previousPath(7, "photos")).toBe("/listing-management-dashboard/7/edit");
    expect(previousPath(7, "address")).toBe(LISTING_DASHBOARD);
  });
});
