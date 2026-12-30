import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import content from "@/data/content/en/common.json";
import AccountNav from "./AccountNav";

const mockSession = (response: Partial<Response>) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
};

const signedIn = () =>
  mockSession({ ok: true, json: async () => ({ signedIn: true, email: "pat@example.com" }) });

describe("AccountNav", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("opens a profile menu with the email and a logout link when signed in", async () => {
    signedIn();
    render(<AccountNav />);

    const toggle = await screen.findByRole("button", { name: content.header.myProfile });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: content.header.logout })).not.toBeInTheDocument();

    await userEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("pat@example.com")).toBeVisible();
    expect(screen.getByRole("link", { name: content.header.logout })).toHaveAttribute(
      "href",
      "/auth/logout",
    );
  });

  it("links to ProfileNJ's account page", async () => {
    vi.stubEnv("VITE_PROFILENJ_ACCOUNT_URL", "https://profile.test/account/information");
    signedIn();
    render(<AccountNav />);

    await userEvent.click(await screen.findByRole("button", { name: content.header.myProfile }));

    expect(screen.getByRole("link", { name: content.header.updateInformation })).toHaveAttribute(
      "href",
      "https://profile.test/account/information",
    );
  });

  it("opens a login menu with separate log in and create account links when signed out", async () => {
    mockSession({ ok: true, json: async () => ({ signedIn: false }) });
    render(<AccountNav />);

    await userEvent.click(await screen.findByRole("button", { name: content.header.profileLogin }));

    expect(screen.getByRole("link", { name: content.header.signin })).toHaveAttribute(
      "href",
      "/auth/login",
    );
    expect(screen.getByRole("link", { name: content.header.register })).toHaveAttribute(
      "href",
      "/auth/login?screen_hint=signup",
    );
  });

  it("falls back to the login menu when the session request fails", async () => {
    mockSession({ ok: false, status: 502 });
    render(<AccountNav />);

    expect(
      await screen.findByRole("button", { name: content.header.profileLogin }),
    ).toBeInTheDocument();
  });

  it("closes on Escape and returns focus to the toggle", async () => {
    signedIn();
    render(<AccountNav />);

    const toggle = await screen.findByRole("button", { name: content.header.myProfile });
    await userEvent.click(toggle);
    await userEvent.keyboard("{Escape}");

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
  });

  it("closes when clicking outside the menu", async () => {
    signedIn();
    render(
      <>
        <AccountNav />
        <p>Elsewhere</p>
      </>,
    );

    const toggle = await screen.findByRole("button", { name: content.header.myProfile });
    await userEvent.click(toggle);
    await userEvent.click(screen.getByText("Elsewhere"));

    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("closes when focus moves out of the menu", async () => {
    signedIn();
    vi.stubEnv("VITE_PROFILENJ_ACCOUNT_URL", "https://profile.test/account/information");

    render(
      <>
        <AccountNav />
        <button type="button">Elsewhere</button>
      </>,
    );

    const toggle = await screen.findByRole("button", { name: content.header.myProfile });
    await userEvent.click(toggle);
    await userEvent.tab();
    expect(screen.getByRole("link", { name: content.header.updateInformation })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: content.header.logout })).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    await userEvent.tab();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });
});
