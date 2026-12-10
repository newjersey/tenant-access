import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import content from "@/data/content/en/listing-management.json";
import ListingFormPage, { DUMMY_LISTING, DUMMY_UNFINISHED_LISTING } from "./ListingFormPage";

const assign = vi.fn();

const SIGN_IN_FROM_NEW = "/auth/login?returnTo=%2Flisting-management-dashboard%2Fnew";
const SIGN_IN_FROM_EDIT = "/auth/login?returnTo=%2Flisting-management-dashboard%2F100000000%2Fedit";

const SIGNED_IN = {
  ok: true,
  status: 200,
  json: async () => ({ signedIn: true, email: "pat@example.com" }),
};
const SIGNED_OUT = { ok: true, status: 200, json: async () => ({ signedIn: false }) };
const OWNED = { ok: true, status: 200, json: async () => ({ listing: { uid: 100000000 } }) };

// Each response answers the next fetch, starting with the access check on load
const mockFetch = (...responses: Partial<Response>[]) => {
  const fetchMock = vi.fn();
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetchMock);
};

const renderPage = () => {
  const router = createMemoryRouter(
    [
      { path: "/listing-management-dashboard/new", element: <ListingFormPage /> },
      { path: "/listing-management-dashboard/:uid/photos", element: <p>photos</p> },
    ],
    { initialEntries: ["/listing-management-dashboard/new"] },
  );
  render(<RouterProvider router={router} />);
  return router;
};

const renderEdit = () => {
  const router = createMemoryRouter(
    [
      { path: "/listing-management-dashboard/:uid/edit", element: <ListingFormPage /> },
      { path: "/listing-management-dashboard/:uid/photos", element: <p>photos</p> },
    ],
    { initialEntries: ["/listing-management-dashboard/100000000/edit"] },
  );
  render(<RouterProvider router={router} />);
};

const submit = async () =>
  userEvent.click(await screen.findByRole("button", { name: content.create.submit }));

const saveUnfinished = async () =>
  userEvent.click(await screen.findByRole("button", { name: content.create.submitUnfinished }));

describe("ListingFormPage", () => {
  beforeEach(() => {
    vi.stubGlobal("location", { ...window.location, assign });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("sends a signed-out visitor to sign in without showing the create form", async () => {
    mockFetch(SIGNED_OUT);
    renderPage();

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN_FROM_NEW));
    expect(fetch).toHaveBeenCalledWith(
      "/auth/session",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(screen.queryByRole("button", { name: content.create.submit })).not.toBeInTheDocument();
  });

  it("sends a signed-out visitor to sign in without showing the edit form", async () => {
    mockFetch({ ok: false, status: 401 });
    renderEdit();

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN_FROM_EDIT));
    expect(fetch).toHaveBeenCalledWith(
      "/manager/listings/100000000",
      expect.objectContaining({ credentials: "include" }),
    );
    expect(screen.queryByRole("button", { name: content.create.submit })).not.toBeInTheDocument();
  });

  it("won't edit a listing the manager doesn't own", async () => {
    mockFetch({ ok: false, status: 404 });
    renderEdit();

    expect(await screen.findByText(content.edit.notFound)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: content.create.submit })).not.toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows an error when the access check fails", async () => {
    mockFetch({ ok: false, status: 500 });
    renderPage();

    expect(await screen.findByText(content.form.loadError)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: content.create.submit })).not.toBeInTheDocument();
  });

  it("submits the placeholder listing and moves on to photos", async () => {
    mockFetch(SIGNED_IN, {
      ok: true,
      status: 201,
      json: async () => ({ listing: { uid: 100000000 } }),
    });
    const router = renderPage();

    await submit();

    expect(await screen.findByText("photos")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/listing-management-dashboard/100000000/photos");
    expect(fetch).toHaveBeenCalledWith("/manager/listings", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(DUMMY_LISTING),
    });
  });

  it("sends a manager whose session lapsed mid-form to sign in", async () => {
    mockFetch(SIGNED_IN, { ok: false, status: 401 });
    renderPage();

    await submit();

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN_FROM_NEW));
  });

  it("shows an error and lets them retry when creating fails", async () => {
    mockFetch(SIGNED_IN, { ok: false, status: 500 });
    renderPage();

    await submit();

    expect(await screen.findByText(content.create.error)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: content.create.submit })).toBeEnabled();
  });

  it("saves over an existing listing when editing", async () => {
    mockFetch(OWNED, OWNED);
    renderEdit();

    expect(screen.getByRole("heading", { name: content.edit.heading })).toBeInTheDocument();
    await saveUnfinished();

    expect(await screen.findByText("photos")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/manager/listings/100000000", {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(DUMMY_UNFINISHED_LISTING),
    });
  });

  it("explains why a published listing can't be saved unfinished", async () => {
    mockFetch(OWNED, { ok: false, status: 409, json: async () => ({ missingFields: ["rent"] }) });
    renderEdit();

    await saveUnfinished();

    expect(await screen.findByText(content.edit.incomplete)).toBeInTheDocument();
    expect(screen.queryByText(content.edit.error)).not.toBeInTheDocument();
  });
});
