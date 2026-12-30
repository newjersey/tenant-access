import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import content from "@/data/content/en/listing-management.json";
import ListingManagementPage from "./ListingManagementPage";

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ListingManagementPage />
    </MemoryRouter>,
  );

describe("ListingManagementPage", () => {
  it("explains a failed sign-in", () => {
    renderAt("/listing-management?signin=failed");

    expect(screen.getByRole("alert")).toHaveTextContent(content.signinFailedHeader);
  });

  it("shows no alert otherwise", () => {
    renderAt("/listing-management");

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
