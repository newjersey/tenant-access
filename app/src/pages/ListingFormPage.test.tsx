import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import content from "@/data/content/en/listing-management.json";
import { makeListing } from "@/test/makeListing";
import ListingFormPage, { SAMPLE_ADDRESS, SAMPLE_DETAILS } from "./ListingFormPage";

const assign = vi.fn();

const NEW = "/listing-management-dashboard/new";
const EDIT = "/listing-management-dashboard/100000000/edit";
const SUBMIT = "/listing-management-dashboard/100000000/submit";
const SIGN_IN_FROM_NEW = "/auth/login?returnTo=%2Flisting-management-dashboard%2Fnew";
const SIGN_IN_FROM_EDIT = "/auth/login?returnTo=%2Flisting-management-dashboard%2F100000000%2Fedit";

const SIGNED_IN = {
  ok: true,
  status: 200,
  json: async () => ({ signedIn: true, email: "pat@example.com" }),
};
const SIGNED_OUT = { ok: true, status: 200, json: async () => ({ signedIn: false }) };

// As the API sends it: an unfinished draft, with bathrooms as a DECIMAL string
const SAVED = {
  ...makeListing({ uid: 100000000, name: "Maple Court", address: "12 Maple Ave", rent: null }),
  bathrooms: "1.5",
  description: null,
  status: "draft",
  missingFields: ["rent"],
};
const SAVED_FIELDS = {
  name: "Maple Court",
  address: "12 Maple Ave",
  city: SAVED.city,
  zipCode: SAVED.zipCode,
  rent: null,
  bedrooms: SAVED.bedrooms,
  bathrooms: 1.5,
  description: null,
};
const OWNED = { ok: true, status: 200, json: async () => ({ listing: SAVED }) };

// Each response answers the next fetch, starting with the access check on load
const mockFetch = (...responses: Partial<Response>[]) => {
  const fetchMock = vi.fn();
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetchMock);
};

const renderAt = (path: string) => {
  const router = createMemoryRouter(
    [
      { path: NEW, element: <ListingFormPage step="address" /> },
      {
        path: "/listing-management-dashboard/:uid/edit",
        element: <ListingFormPage step="address" />,
      },
      {
        path: "/listing-management-dashboard/:uid/submit",
        element: <ListingFormPage step="submit" />,
      },
      { path: "/listing-management-dashboard/:uid/photos", element: <p>photos</p> },
      { path: "/listing-management-dashboard", element: <p>dashboard</p> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
};

const click = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));

const putOf = (listing: unknown) => ({
  method: "PUT",
  credentials: "include",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(listing),
});

describe("ListingFormPage", () => {
  beforeEach(() => {
    vi.stubGlobal("location", { ...window.location, assign });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  describe("address step", () => {
    it("sends a signed-out visitor to sign in without showing the create button", async () => {
      mockFetch(SIGNED_OUT);
      renderAt(NEW);

      await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN_FROM_NEW));
      expect(fetch).toHaveBeenCalledWith(
        "/auth/session",
        expect.objectContaining({ credentials: "include" }),
      );
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });

    it("sends a signed-out visitor to sign in without showing the edit step", async () => {
      mockFetch({ ok: false, status: 401 });
      renderAt(EDIT);

      await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN_FROM_EDIT));
      expect(fetch).toHaveBeenCalledWith(
        "/manager/listings/100000000",
        expect.objectContaining({ credentials: "include" }),
      );
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });

    it("won't edit a listing the manager doesn't own", async () => {
      mockFetch({ ok: false, status: 404 });
      renderAt(EDIT);

      expect(await screen.findByText(content.edit.notFound)).toBeInTheDocument();
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
      expect(assign).not.toHaveBeenCalled();
    });

    it("shows an error when the access check fails", async () => {
      mockFetch({ ok: false, status: 500 });
      renderAt(NEW);

      expect(await screen.findByText(content.form.loadError)).toBeInTheDocument();
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });

    it("creates a name-and-address draft and moves on to its photos", async () => {
      mockFetch(SIGNED_IN, {
        ok: true,
        status: 201,
        json: async () => ({ listing: { uid: 100000000 } }),
      });
      const router = renderAt(NEW);
      expect(await screen.findByText(SAMPLE_ADDRESS.name)).toBeInTheDocument();
      expect(screen.getByText(SAMPLE_ADDRESS.address)).toBeInTheDocument();

      await click(content.address.save);

      expect(await screen.findByText("photos")).toBeInTheDocument();
      expect(router.state.location.pathname).toBe("/listing-management-dashboard/100000000/photos");
      expect(fetch).toHaveBeenCalledWith("/manager/listings", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...SAMPLE_ADDRESS,
          rent: null,
          bedrooms: null,
          bathrooms: null,
          description: null,
        }),
      });
    });

    it("sends a manager whose session lapsed mid-form to sign in", async () => {
      mockFetch(SIGNED_IN, { ok: false, status: 401 });
      renderAt(NEW);

      await click(content.address.save);

      await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN_FROM_NEW));
    });

    it("shows an error and lets them retry when creating fails", async () => {
      mockFetch(SIGNED_IN, { ok: false, status: 500 });
      renderAt(NEW);

      await click(content.address.save);

      expect(await screen.findByText(content.create.error)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: content.address.save })).toBeEnabled();
    });

    it("explains the cap when the manager already has too many drafts", async () => {
      mockFetch(SIGNED_IN, { ok: false, status: 409 });
      renderAt(NEW);

      await click(content.address.save);

      expect(await screen.findByText(content.tooManyDrafts)).toBeInTheDocument();
      expect(screen.queryByText(content.create.error)).not.toBeInTheDocument();
    });

    it("saves an existing listing's name and address, then moves on to its photos", async () => {
      mockFetch(OWNED, OWNED);
      const router = renderAt(EDIT);

      expect(screen.getByRole("heading", { name: content.edit.heading })).toBeInTheDocument();
      expect(await screen.findByText("Maple Court")).toBeInTheDocument();
      expect(screen.getByText("12 Maple Ave")).toBeInTheDocument();
      await click(content.address.save);

      expect(await screen.findByText("photos")).toBeInTheDocument();
      expect(router.state.location.pathname).toBe("/listing-management-dashboard/100000000/photos");
      expect(fetch).toHaveBeenLastCalledWith("/manager/listings/100000000", putOf(SAVED_FIELDS));
    });

    it("stays put with an error when saving the edit fails", async () => {
      mockFetch(OWNED, { ok: false, status: 500 });
      renderAt(EDIT);

      await click(content.address.save);

      expect(await screen.findByText(content.edit.error)).toBeInTheDocument();
      expect(screen.queryByText("photos")).not.toBeInTheDocument();
    });
  });

  describe("submit step", () => {
    it("adds the details to what's saved and returns to the dashboard", async () => {
      mockFetch(OWNED, OWNED);
      renderAt(SUBMIT);

      expect(screen.getByRole("heading", { name: content.submit.heading })).toBeInTheDocument();
      await click(content.submit.save);

      expect(await screen.findByText("dashboard")).toBeInTheDocument();
      expect(fetch).toHaveBeenLastCalledWith(
        "/manager/listings/100000000",
        putOf({ ...SAVED_FIELDS, ...SAMPLE_DETAILS }),
      );
    });

    it("saves as a draft by leaving what's saved alone", async () => {
      mockFetch(OWNED);
      const router = renderAt(SUBMIT);

      await userEvent.click(await screen.findByRole("link", { name: content.submit.saveDraft }));

      expect(router.state.location.pathname).toBe("/listing-management-dashboard");
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("goes back to the photos step", async () => {
      mockFetch(OWNED);
      const router = renderAt(SUBMIT);

      await userEvent.click(await screen.findByRole("link", { name: content.submit.back }));

      expect(router.state.location.pathname).toBe("/listing-management-dashboard/100000000/photos");
    });

    it("explains why a published listing can't be saved incomplete", async () => {
      mockFetch(OWNED, { ok: false, status: 409, json: async () => ({ missingFields: ["rent"] }) });
      renderAt(SUBMIT);

      await click(content.submit.save);

      expect(await screen.findByText(content.submit.incomplete)).toBeInTheDocument();
      expect(screen.queryByText(content.submit.error)).not.toBeInTheDocument();
    });

    it("shows an error when saving fails", async () => {
      mockFetch(OWNED, { ok: false, status: 500 });
      renderAt(SUBMIT);

      await click(content.submit.save);

      expect(await screen.findByText(content.submit.error)).toBeInTheDocument();
    });
  });
});
