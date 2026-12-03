import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import content from "@/data/content/en/listing-management.json";
import { makeListing } from "@/test/makeListing";
import ListingManagementDashboardPage from "./ListingManagementDashboardPage";

const assign = vi.fn();

const mockListings = (response: Partial<Response>) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
};

const renderAt = (path = "/listing-management-dashboard") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ListingManagementDashboardPage />
    </MemoryRouter>,
  );

describe("ListingManagementDashboardPage", () => {
  beforeEach(() => {
    vi.stubGlobal("location", { ...window.location, assign });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("lists the manager's own listings, with a way to create another", async () => {
    mockListings({
      ok: true,
      status: 200,
      json: async () => ({ listings: [makeListing({ uid: 100000000, rent: 1450 })] }),
    });
    renderAt();

    expect(await screen.findByRole("link", { name: /\$1,450/ })).toHaveAttribute(
      "href",
      "/listings/100000000",
    );
    expect(screen.getByRole("link", { name: content.dashboard.createNew })).toHaveAttribute(
      "href",
      "/listing-management-dashboard/new",
    );
    expect(fetch).toHaveBeenCalledWith("/manager/listings", {
      credentials: "include",
      signal: expect.any(AbortSignal),
    });
  });

  it("says so when there are no listings yet", async () => {
    mockListings({ ok: true, status: 200, json: async () => ({ listings: [] }) });
    renderAt();

    expect(await screen.findByText(content.dashboard.empty)).toBeInTheDocument();
  });

  it("sends a signed-out visitor straight to sign in", async () => {
    mockListings({ ok: false, status: 401 });
    renderAt();

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/auth/login"));
  });

  it("explains a failed sign-in instead of looping back through it", async () => {
    mockListings({ ok: false, status: 401 });
    renderAt("/listing-management-dashboard?signin=failed");

    expect(await screen.findByText(content.dashboard.signinFailedHeader)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: content.dashboard.signin })).toHaveAttribute(
      "href",
      "/auth/login",
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows an error when the listings can't load", async () => {
    mockListings({ ok: false, status: 500 });
    renderAt();

    expect(await screen.findByText(content.dashboard.error)).toBeInTheDocument();
  });
});
