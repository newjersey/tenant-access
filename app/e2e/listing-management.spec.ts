import { expect, type Page } from "@playwright/test";
import content from "../src/data/content/en/listing-management.json" with { type: "json" };
import { makeListing } from "../src/test/makeListing";
import { expectNoAxeViolations, test } from "./support";

const draft = {
  ...makeListing({ uid: 7, rent: null, photoKeys: ["photos/7/a.jpg", "photos/7/b.jpg"] }),
  status: "draft",
  missingFields: ["rent"],
};
const published = {
  ...makeListing({ uid: 8, address: "9 Oak Lane" }),
  status: "published",
  missingFields: [],
};

async function mockManagerApi(page: Page) {
  const json = (body: unknown) => ({ contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/auth/session", (route) =>
    route.fulfill(json({ signedIn: true, email: "pat@example.com" })),
  );
  await page.route("**/manager/listings", (route) =>
    route.fulfill(json({ success: true, listings: [draft, published] })),
  );
  await page.route("**/manager/listings/7", (route) =>
    route.fulfill(json({ success: true, listing: draft })),
  );
}

test.describe("listing management pages", () => {
  test.beforeEach(async ({ page }) => {
    await mockManagerApi(page);
  });

  test("landing page renders, sign-in alert included, without accessibility violations", async ({
    page,
  }) => {
    await page.goto("/listing-management?signin=failed");
    await expect(page.getByText(content.signinFailed)).toBeVisible();
    await expectNoAxeViolations(page);
  });

  test("dashboard renders draft and published listings without accessibility violations", async ({
    page,
  }) => {
    await page.goto("/listing-management-dashboard");
    await expect(page.getByText(content.dashboard.status.published, { exact: true })).toBeVisible();
    await expect(page.getByText(content.dashboard.status.draft)).toBeVisible();
    await expectNoAxeViolations(page);
  });

  for (const [name, path] of [
    ["create", "/listing-management-dashboard/new"],
    ["edit", "/listing-management-dashboard/7/edit"],
  ]) {
    test(`${name} step renders without accessibility violations`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole("button", { name: content.address.save })).toBeVisible();
      await expectNoAxeViolations(page);
    });
  }

  test("photos step renders with photos without accessibility violations", async ({ page }) => {
    await page.goto("/listing-management-dashboard/7/photos");
    await expect(page.getByRole("button", { name: "Remove photo 2" })).toBeVisible();
    await expectNoAxeViolations(page);
  });

  test("submit step renders without accessibility violations", async ({ page }) => {
    await page.goto("/listing-management-dashboard/7/submit");
    await expect(page.getByRole("button", { name: content.submit.save })).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
