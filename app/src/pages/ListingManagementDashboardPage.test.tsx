import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

    expect(await screen.findByRole("link", { name: /^View / })).toHaveAttribute(
      "href",
      "/listings/100000000",
    );
    expect(screen.getByRole("link", { name: /^Edit / })).toHaveAttribute(
      "href",
      "/listing-management-dashboard/100000000/edit",
    );
    expect(screen.queryByRole("link", { name: /\$1,450/ })).not.toBeInTheDocument();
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

  it("shows an error when the listings can't load", async () => {
    mockListings({ ok: false, status: 500 });
    renderAt();

    expect(await screen.findByText(content.dashboard.error)).toBeInTheDocument();
  });

  const draft = {
    ...makeListing({ uid: 100000000, rent: 1450 }),
    status: "draft",
    missingFields: [],
  };

  const mockSequence = (...responses: Partial<Response>[]) => {
    const fetchMock = vi.fn();
    for (const response of responses) fetchMock.mockResolvedValueOnce(response);
    vi.stubGlobal("fetch", fetchMock);
  };

  const listingsResponse = { ok: true, status: 200, json: async () => ({ listings: [draft] }) };

  it("shows a draft without a View link, and can publish it", async () => {
    mockSequence(listingsResponse, {
      ok: true,
      status: 200,
      json: async () => ({ listing: { ...draft, status: "published" } }),
    });
    renderAt();

    expect(await screen.findByText(content.dashboard.status.draft)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^View / })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^Publish / }));

    expect(await screen.findByRole("link", { name: /^View / })).toHaveAttribute(
      "href",
      "/listings/100000000",
    );
    expect(screen.getByText(content.dashboard.status.published)).toBeInTheDocument();
    expect(fetch).toHaveBeenLastCalledWith("/manager/listings/100000000", {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "published" }),
    });
  });

  it("deletes a listing once the manager confirms", async () => {
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
    mockSequence(listingsResponse, {
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    });
    renderAt();

    await userEvent.click(await screen.findByRole("button", { name: /^Delete / }));

    expect(await screen.findByText(content.dashboard.empty)).toBeInTheDocument();
    expect(fetch).toHaveBeenLastCalledWith("/manager/listings/100000000", {
      method: "DELETE",
      credentials: "include",
    });
  });

  it("keeps the listing when the manager cancels the delete", async () => {
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(false));
    mockSequence(listingsResponse);
    renderAt();

    await userEvent.click(await screen.findByRole("button", { name: /^Delete / }));

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText(content.dashboard.status.draft)).toBeInTheDocument();
  });

  it("says so when an action fails, leaving the listing as it was", async () => {
    mockSequence(listingsResponse, { ok: false, status: 500 });
    renderAt();

    await userEvent.click(await screen.findByRole("button", { name: /^Publish / }));

    expect(await screen.findByText(content.dashboard.actionError)).toBeInTheDocument();
    expect(screen.getByText(content.dashboard.status.draft)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Publish / })).toBeEnabled();
  });

  it("explains the draft cap when unpublishing would pass it", async () => {
    mockSequence(
      {
        ok: true,
        status: 200,
        json: async () => ({ listings: [{ ...draft, status: "published" }] }),
      },
      { ok: false, status: 409 },
    );
    renderAt();

    await userEvent.click(await screen.findByRole("button", { name: /^Unpublish / }));

    expect(await screen.findByText(content.tooManyDrafts)).toBeInTheDocument();
    expect(screen.queryByText(content.dashboard.actionError)).not.toBeInTheDocument();
    expect(screen.getByText(content.dashboard.status.published)).toBeInTheDocument();
  });

  it("says what an unfinished draft needs instead of offering to publish it", async () => {
    mockSequence({
      ok: true,
      status: 200,
      json: async () => ({ listings: [{ ...draft, missingFields: ["rent", "bathrooms"] }] }),
    });
    renderAt();

    expect(await screen.findByText("Add rent and bathrooms to publish.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Publish / })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Delete / })).toBeInTheDocument();
  });
});
