import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { describe, expect, it } from "vitest";
import useAudience, { audienceHandle } from "@/hooks/useAudience";

const ShowAudience = () => <p>{useAudience() ?? "none"}</p>;

const renderAt = (path: string) => {
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <ShowAudience />,
        children: [
          { handle: audienceHandle("applicant"), children: [{ index: true }] },
          { handle: audienceHandle("manager"), children: [{ path: "manage" }] },
          { path: "*" },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
};

describe("useAudience", () => {
  it("returns the audience of an applicant route", () => {
    renderAt("/");
    expect(screen.getByText("applicant")).toBeInTheDocument();
  });

  it("returns the audience of a manager route", () => {
    renderAt("/manage");
    expect(screen.getByText("manager")).toBeInTheDocument();
  });

  it("returns undefined for a route outside both groups", () => {
    renderAt("/elsewhere");
    expect(screen.getByText("none")).toBeInTheDocument();
  });
});
