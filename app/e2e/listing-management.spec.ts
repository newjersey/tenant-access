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

const json = (body: unknown) => ({ contentType: "application/json", body: JSON.stringify(body) });

async function mockManagerApi(page: Page) {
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

  test("photos step shrinks a large image to a JPEG before uploading it", async ({ page }) => {
    let sent: string | null = null; // base64, as the upload arrived
    await page.route("**/manager/listings/7/photos", (route) => {
      sent = route.request().postDataBuffer()?.toString("base64") ?? null;
      return route.fulfill(
        json({ success: true, photoKeys: [...draft.photoKeys, "photos/7/c.jpg"] }),
      );
    });
    await page.goto("/listing-management-dashboard/7/photos");

    // Draws a 4000x3000 PNG in the page and hands it to the file input, as choosing one would
    await page.getByLabel(new RegExp(content.photos.chooseFromFolder)).evaluate(async (input) => {
      const canvas = document.createElement("canvas");
      canvas.width = 4000;
      canvas.height = 3000;
      const context = canvas.getContext("2d") as CanvasRenderingContext2D;
      context.fillStyle = context.createLinearGradient(0, 0, 4000, 3000);
      context.fillStyle.addColorStop(0, "#205493");
      context.fillStyle.addColorStop(1, "#e7f4e4");
      context.fillRect(0, 0, 4000, 3000);
      const png = await new Promise<Blob>((resolve) =>
        canvas.toBlob((blob) => resolve(blob as Blob), "image/png"),
      );
      const transfer = new DataTransfer();
      transfer.items.add(new File([png], "big.png", { type: "image/png" }));
      (input as HTMLInputElement).files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await expect(page.getByRole("button", { name: "Remove photo 3" })).toBeVisible();
    const uploaded = await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64 ?? ""), (char) => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes]));
      return { magic: [...bytes.subarray(0, 3)], width: bitmap.width, height: bitmap.height };
    }, sent);
    expect(uploaded).toEqual({ magic: [0xff, 0xd8, 0xff], width: 1600, height: 1200 });
  });

  test("submit step renders without accessibility violations", async ({ page }) => {
    await page.goto("/listing-management-dashboard/7/submit");
    await expect(page.getByRole("button", { name: content.submit.save })).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
