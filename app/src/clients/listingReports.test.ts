import { beforeEach, describe, expect, it, vi } from "vitest";

const BASE_URL = "https://api.example.test";
const REPORT = { comments: "They asked for a wire.", homepage: "", elapsedMs: 8000 };

const fetchMock = vi.fn();

let reportListing: typeof import("./listingReports").reportListing;

describe("reportListing", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_API_BASE_URL", BASE_URL);
    vi.stubGlobal("fetch", fetchMock);

    fetchMock.mockResolvedValue({ ok: true, status: 202 });

    // API_BASE_URL is read once at module load, so the env has to be set before the import.
    vi.resetModules();
    ({ reportListing } = await import("./listingReports"));
  });

  it("posts the report as JSON to the listing's reports route", async () => {
    await reportListing(7, REPORT);

    expect(fetchMock).toHaveBeenCalledWith(`${BASE_URL}/listings/7/reports`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(REPORT),
    });
  });

  it("throws when the API refuses the report", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400 });

    await expect(reportListing(7, REPORT)).rejects.toThrow("Report failed with status 400");
  });
});
