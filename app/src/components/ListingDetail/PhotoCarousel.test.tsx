import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import content from "@/data/content/en/listing-detail.json";
import PhotoCarousel from "./PhotoCarousel";

const PHOTOS = ["/photos/7/a.jpg", "/photos/7/b.jpg", "/photos/7/c.jpg"];

const shownPhoto = () => document.querySelector("img")?.getAttribute("src");
const next = () => userEvent.click(screen.getByRole("button", { name: content.next_photo }));
const previous = () =>
  userEvent.click(screen.getByRole("button", { name: content.previous_photo }));

describe("PhotoCarousel", () => {
  it("renders nothing without photos", () => {
    const { container } = render(<PhotoCarousel photos={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("shows a lone photo without any controls", () => {
    render(<PhotoCarousel photos={[PHOTOS[0]]} />);

    expect(shownPhoto()).toBe(PHOTOS[0]);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("steps through several photos, saying which one is showing", async () => {
    render(<PhotoCarousel photos={PHOTOS} />);

    expect(screen.getByRole("region", { name: content.photos_label })).toBeInTheDocument();
    expect(shownPhoto()).toBe(PHOTOS[0]);
    expect(screen.getByText("Photo 1 of 3")).toBeInTheDocument();

    await next();

    expect(shownPhoto()).toBe(PHOTOS[1]);
    expect(screen.getByText("Photo 2 of 3")).toBeInTheDocument();
  });

  it("wraps around at either end", async () => {
    render(<PhotoCarousel photos={PHOTOS} />);

    await previous();
    expect(shownPhoto()).toBe(PHOTOS[2]);
    expect(screen.getByText("Photo 3 of 3")).toBeInTheDocument();

    await next();
    expect(shownPhoto()).toBe(PHOTOS[0]);
  });
});
