import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import content from "@/data/content/en/listing-management.json";
import { makeListing } from "@/test/makeListing";
import ListingPhotosPage from "./ListingPhotosPage";

const { resizePhotoMock } = vi.hoisted(() => ({ resizePhotoMock: vi.fn() }));
vi.mock("@/utils/resizePhoto", () => ({ resizePhoto: resizePhotoMock }));

const text = content.photos;
const assign = vi.fn();
const RESIZED = new Blob(["resized"], { type: "image/jpeg" });

const PATH = "/listing-management-dashboard/100000000/photos";
const SIGN_IN = "/auth/login?returnTo=%2Flisting-management-dashboard%2F100000000%2Fphotos";
const KEY = "photos/100000000/0b9f3c1e-8d2a-4c6b-9e1f-2a3b4c5d6e7f.jpg";

const listing = (photoKeys: string[] = []) => ({
  ok: true,
  status: 200,
  json: async () => ({
    listing: { ...makeListing({ uid: 100000000, address: "1 Sample St" }), photoKeys },
  }),
});

const accepted = (pendingKey = KEY) => ({
  ok: true,
  status: 202,
  json: async () => ({ success: true, pendingKey }),
});

const keys = (photoKeys: string[]) => ({
  ok: true,
  status: 200,
  json: async () => ({ photoKeys }),
});

// Each response answers the next fetch, starting with loading the listing
const mockFetch = (...responses: Partial<Response>[]) => {
  const fetchMock = vi.fn();
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetchMock);
};

const renderPage = () => {
  const router = createMemoryRouter(
    [
      { path: "/listing-management-dashboard/:uid/photos", element: <ListingPhotosPage /> },
      { path: "/listing-management-dashboard/:uid/submit", element: <p>submit step</p> },
    ],
    { initialEntries: [PATH] },
  );
  render(<RouterProvider router={router} />);
  return router;
};

const jpeg = (name = "kitchen.jpg", bytes = 10) =>
  new File([new Uint8Array(bytes)], name, { type: "image/jpeg" });

const fileInput = async () =>
  (await screen.findByLabelText(new RegExp(text.chooseFromFolder))) as HTMLInputElement;

// applyAccept off, so tests can hand over files the picker would have hidden
const upload = async (...files: File[]) =>
  userEvent.setup({ applyAccept: false }).upload(await fileInput(), files);

describe("ListingPhotosPage", () => {
  beforeEach(() => {
    vi.stubGlobal("location", { ...window.location, assign });
    resizePhotoMock.mockResolvedValue(RESIZED);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("shows the listing's address and the photos it already has", async () => {
    mockFetch(listing([KEY]));
    renderPage();

    expect(await screen.findByRole("heading", { name: /1 Sample St/ })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Listing photo 1" })).toHaveAttribute(
      "src",
      expect.stringContaining(KEY),
    );
  });

  it.each([
    ["isn't the manager's", 404, content.edit.notFound],
    ["can't be loaded", 500, content.form.loadError],
  ])("explains when the listing %s", async (_, status, message) => {
    mockFetch({ ok: false, status });
    renderPage();

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByLabelText(new RegExp(text.chooseFromFolder))).not.toBeInTheDocument();
  });

  it("sends a signed-out visitor to sign in", async () => {
    mockFetch({ ok: false, status: 401 });
    renderPage();

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN));
  });

  it("uploads a chosen photo and says it's being checked", async () => {
    mockFetch(listing(), accepted());
    renderPage();
    const file = new File([new Uint8Array(10)], "patio.png", { type: "image/png" });

    await upload(file);

    expect(await screen.findByText(text.processing)).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(resizePhotoMock).toHaveBeenCalledWith(file);
    expect(fetch).toHaveBeenLastCalledWith("/manager/listings/100000000/photos", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "image/jpeg" },
      body: RESIZED,
    });
  });

  it("accepts a photo over the API's size limit, since it's resized before sending", async () => {
    mockFetch(listing(), accepted());
    renderPage();

    await upload(jpeg("huge.jpg", 4 * 1024 * 1024 + 1));

    expect(await screen.findByText(text.processing)).toBeInTheDocument();
    expect(fetch).toHaveBeenLastCalledWith(
      "/manager/listings/100000000/photos",
      expect.objectContaining({ body: RESIZED }),
    );
  });

  it("turns away a photo over 20 MB, without decoding or sending it", async () => {
    mockFetch(listing());
    renderPage();

    await upload(jpeg("enormous.jpg", 20 * 1024 * 1024 + 1));

    expect(
      await screen.findByText(text.rejected.tooLarge.replace("{name}", "enormous.jpg")),
    ).toBeInTheDocument();
    expect(resizePhotoMock).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("turns away a file that won't decode as an image, without sending it", async () => {
    mockFetch(listing());
    resizePhotoMock.mockRejectedValueOnce(new DOMException("bad image", "InvalidStateError"));
    renderPage();

    await upload(jpeg("corrupt.jpg"));

    expect(
      await screen.findByText(text.rejected.wrongType.replace("{name}", "corrupt.jpg")),
    ).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("uploads a dropped photo", async () => {
    mockFetch(listing(), accepted());
    renderPage();
    const dropzone = (await fileInput()).closest("label") as HTMLLabelElement;

    fireEvent.dragOver(dropzone);
    fireEvent.drop(dropzone, { dataTransfer: { files: [jpeg()] } });

    expect(await screen.findByText(text.processing)).toBeInTheDocument();
  });

  it("turns away a type the API would refuse, without sending it", async () => {
    mockFetch(listing());
    renderPage();

    await upload(new File(["gif"], "spin.gif", { type: "image/gif" }));

    expect(
      await screen.findByText(text.rejected.wrongType.replace("{name}", "spin.gif")),
    ).toBeInTheDocument();
    expect(resizePhotoMock).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("counts photos still being checked toward the 20", async () => {
    mockFetch(
      listing(Array.from({ length: 19 }, (_, i) => `photos/100000000/${i}.jpg`)),
      accepted(),
    );
    renderPage();

    await upload(jpeg("first.jpg"));
    await screen.findByText(text.processing);
    await upload(jpeg("second.jpg"));

    expect(
      await screen.findByText(text.rejected.tooMany.replace("{name}", "second.jpg")),
    ).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("won't send a photo past the 20th", async () => {
    mockFetch(listing(Array.from({ length: 20 }, (_, i) => `photos/100000000/${i}.jpg`)));
    renderPage();

    await upload(jpeg());

    expect(
      await screen.findByText(text.rejected.tooMany.replace("{name}", "kitchen.jpg")),
    ).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the API's refusal", { ok: false, status: 413 }, text.rejected.tooLarge],
    ["a failed upload", { ok: false, status: 500 }, text.uploadError],
  ])("names the file in %s", async (_, response, message) => {
    mockFetch(listing(), response);
    renderPage();

    await upload(jpeg());

    expect(await screen.findByText(message.replace("{name}", "kitchen.jpg"))).toBeInTheDocument();
  });

  it("sends a manager whose session lapsed mid-upload to sign in", async () => {
    mockFetch(listing(), { ok: false, status: 401 });
    renderPage();

    await upload(jpeg());

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN));
  });

  it("removes a photo", async () => {
    mockFetch(listing([KEY]), keys([]));
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Remove photo 1" }));

    expect(fetch).toHaveBeenLastCalledWith(
      "/manager/listings/100000000/photos/0b9f3c1e-8d2a-4c6b-9e1f-2a3b4c5d6e7f.jpg",
      { method: "DELETE", credentials: "include" },
    );
    await vi.waitFor(() => expect(screen.queryByRole("img")).not.toBeInTheDocument());
  });

  it("keeps the photo and says so when removing fails", async () => {
    mockFetch(listing([KEY]), { ok: false, status: 500 });
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Remove photo 1" }));

    expect(await screen.findByText(text.removeError)).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Listing photo 1" })).toBeInTheDocument();
  });

  it("sends a manager whose session lapsed mid-removal to sign in", async () => {
    mockFetch(listing([KEY]), { ok: false, status: 401 });
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Remove photo 1" }));

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN));
  });

  it("continues to the submit step", async () => {
    mockFetch(listing());
    const router = renderPage();

    await userEvent.click(await screen.findByRole("link", { name: text.continue }));

    expect(router.state.location.pathname).toBe("/listing-management-dashboard/100000000/submit");
  });

  describe("once an upload is in", () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    // Inside act, so each check's re-render (and the next check it schedules) lands first
    const nextCheck = () => act(() => vi.advanceTimersByTimeAsync(3_000));

    const uploaded = async (...later: Partial<Response>[]) => {
      mockFetch(listing(), accepted(), ...later);
      renderPage();
      await upload(jpeg());
      await screen.findByText(text.processing);
    };

    it("looks again until the photo has been published, then shows it", async () => {
      await uploaded(listing([]), listing([KEY]));

      await nextCheck();
      expect(screen.getByText(text.processing)).toBeInTheDocument();
      await nextCheck();

      expect(await screen.findByRole("img", { name: "Listing photo 1" })).toBeInTheDocument();
      expect(screen.queryByText(text.processing)).not.toBeInTheDocument();
      expect(fetch).toHaveBeenLastCalledWith("/manager/listings/100000000", {
        credentials: "include",
        signal: expect.any(AbortSignal),
      });
    });

    it("keeps looking past a failed check", async () => {
      await uploaded({ ok: false, status: 500 }, listing([KEY]));

      await nextCheck();
      await nextCheck();

      expect(await screen.findByRole("img", { name: "Listing photo 1" })).toBeInTheDocument();
    });

    it("gives up after a while, without saying why, and stops looking", async () => {
      await uploaded();
      vi.mocked(fetch).mockResolvedValue(listing([]) as Response);

      for (let check = 0; check < 29; check++) await nextCheck();
      expect(screen.queryByText(text.notAdded)).not.toBeInTheDocument();
      await nextCheck(); // 90 seconds in

      expect(await screen.findByText(text.notAdded)).toBeInTheDocument();
      expect(screen.queryByText(text.processing)).not.toBeInTheDocument();
      const checks = vi.mocked(fetch).mock.calls.length;
      await nextCheck();
      expect(fetch).toHaveBeenCalledTimes(checks);
    });

    it("sends a manager whose session lapsed while processing to sign in", async () => {
      await uploaded({ ok: false, status: 401 });

      await nextCheck();

      await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN));
    });
  });
});
