import { makeListing } from "../src/test/makeListing";
import { expect } from "@playwright/test";
import content from "../src/data/content/en/search-results.json" with { type: "json" };
import { expectNoAxeViolations, test } from "./support";

test.describe("search results page", () => {
  test("renders without accessibility violations", async ({ page }) => {
    await page.route("https://api.e2e.test/listings/search**", (route) =>
      route.fulfill({
        contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: JSON.stringify({
          success: true,
          listings: [makeListing({ uid: 7 })],
          pagination: { page: 1, pageSize: 20, total: 1 },
        }),
      }),
    );
    await page.goto("/search?location=Trenton&bedrooms=studio");
    await expect(page.getByRole("heading", { level: 1, name: content.heading })).toBeVisible();
    await expect(page.getByText("Results 1 - 1 of 1")).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
