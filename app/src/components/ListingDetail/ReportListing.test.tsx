import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import content from "@/data/content/en/listing-detail.json";
import ReportListing from "./ReportListing";

const { reportListingMock } = vi.hoisted(() => ({ reportListingMock: vi.fn() }));
vi.mock("@/clients/listingReports", () => ({ reportListing: reportListingMock }));

const openForm = async () => {
  const user = userEvent.setup();
  render(<ReportListing uid={7} />);
  await user.click(screen.getByRole("button", { name: content.report_button }));
  return user;
};

const dialog = () => screen.queryByRole("dialog", { name: content.report_heading });
const commentsBox = () =>
  screen.getByRole("textbox", {
    name: new RegExp(`^${content.report_comments_label}`),
  });

describe("ReportListing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    reportListingMock.mockResolvedValue(undefined);
  });

  it("invites a report under its own heading, with the dialog closed", () => {
    render(<ReportListing uid={7} />);

    expect(
      screen.getByRole("heading", { level: 2, name: content.report_prompt_heading }),
    ).toBeInTheDocument();
    expect(screen.getByText(content.report_prompt)).toBeInTheDocument();
    expect(dialog()).not.toBeInTheDocument();
  });

  it("opens a dialog described by its instructions, focused on a required message", async () => {
    await openForm();

    expect(dialog()).toHaveAccessibleDescription(
      expect.stringContaining(content.report_intro_examples),
    );
    expect(commentsBox()).toBeRequired();
    expect(commentsBox()).toHaveFocus();
  });

  it("keeps the honeypot out of the accessible form", async () => {
    await openForm();

    expect(screen.getAllByRole("textbox")).toEqual([commentsBox()]);
  });

  it("refuses fewer than three words without sending", async () => {
    const user = await openForm();

    await user.type(commentsBox(), "total scam");
    await user.click(screen.getByRole("button", { name: content.report_submit }));

    expect(commentsBox()).toHaveAttribute("aria-invalid", "true");
    expect(commentsBox()).toHaveAccessibleDescription(content.report_comments_error);
    expect(reportListingMock).not.toHaveBeenCalled();
  });

  it("sends trimmed comments, an empty honeypot, and the time since opening", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const user = await openForm();
    now.mockReturnValue(9_000);

    await user.type(commentsBox(), "  They asked for a wire transfer.  ");
    await user.click(screen.getByRole("button", { name: content.report_submit }));

    expect(reportListingMock).toHaveBeenCalledWith(7, {
      comments: "They asked for a wire transfer.",
      homepage: "",
      elapsedMs: 8_000,
    });
    expect(await screen.findByRole("status")).toHaveTextContent(content.report_sent);
    expect(dialog()).not.toBeInTheDocument();
  });

  it("keeps the comments and explains when sending fails", async () => {
    reportListingMock.mockRejectedValue(new Error("boom"));
    const user = await openForm();

    await user.type(commentsBox(), "They asked for a wire transfer.");
    await user.click(screen.getByRole("button", { name: content.report_submit }));

    expect(await screen.findByRole("alert")).toHaveTextContent(content.report_error);
    expect(commentsBox()).toHaveValue("They asked for a wire transfer.");
  });

  it("closes the dialog on cancel", async () => {
    const user = await openForm();

    await user.click(screen.getByRole("button", { name: content.report_cancel }));

    expect(dialog()).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: content.report_button })).toBeInTheDocument();
  });
});
