import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import content from "@/data/content/en/listing-management.json";
import CreateListingPage, { DUMMY_LISTING } from "./CreateListingPage";

const assign = vi.fn();

const mockCreate = (response: Partial<Response>) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
};

const renderPage = () => {
  const router = createMemoryRouter(
    [
      { path: "/listing-management-dashboard/new", element: <CreateListingPage /> },
      { path: "/listing-management-dashboard", element: <p>dashboard</p> },
    ],
    { initialEntries: ["/listing-management-dashboard/new"] },
  );
  render(<RouterProvider router={router} />);
  return router;
};

const submit = () => userEvent.click(screen.getByRole("button", { name: content.create.submit }));

describe("CreateListingPage", () => {
  beforeEach(() => {
    vi.stubGlobal("location", { ...window.location, assign });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("submits the placeholder listing and returns to the dashboard", async () => {
    mockCreate({ ok: true, status: 201, json: async () => ({ listing: { uid: 100000000 } }) });
    const router = renderPage();

    await submit();

    expect(await screen.findByText("dashboard")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/listing-management-dashboard");
    expect(fetch).toHaveBeenCalledWith("/manager/listings", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(DUMMY_LISTING),
    });
  });

  it("sends a signed-out manager to sign in", async () => {
    mockCreate({ ok: false, status: 401 });
    renderPage();

    await submit();

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/auth/login"));
  });

  it("shows an error and lets them retry when creating fails", async () => {
    mockCreate({ ok: false, status: 500 });
    renderPage();

    await submit();

    expect(await screen.findByText(content.create.error)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: content.create.submit })).toBeEnabled();
  });
});
