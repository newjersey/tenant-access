import { type ReactElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "react-error-boundary";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import "@/index.css";
import App from "@/App.tsx";
import ErrorFallback from "@/components/ErrorBoundary/ErrorFallback";
import RouteErrorFallback from "@/components/ErrorBoundary/RouteErrorFallback";
import { audienceHandle } from "@/hooks/useAudience";
import HomePage from "@/pages/HomePage";
import ListingDetailPage from "@/pages/ListingDetailPage";
import ListingFormPage from "@/pages/ListingFormPage";
import ListingManagementDashboardPage from "@/pages/ListingManagementDashboardPage";
import ListingManagementPage from "@/pages/ListingManagementPage";
import ListingPhotosPage from "@/pages/ListingPhotosPage";
import SearchResultsPage from "@/pages/SearchResultsPage";
import {
  LISTING_DASHBOARD,
  LISTING_STEPS,
  type ListingStep,
  NEW_LISTING_PATH,
  stepPath,
} from "@/utils/listingSteps";
import NotFoundPage from "./pages/NotFoundPage";

const STEP_PAGES: Record<ListingStep, ReactElement> = {
  address: <ListingFormPage step="address" />,
  photos: <ListingPhotosPage />,
  submit: <ListingFormPage step="submit" />,
};

const router = createBrowserRouter([
  {
    path: "/",
    element: <App />,
    errorElement: <RouteErrorFallback />,
    children: [
      {
        handle: audienceHandle("applicant"),
        children: [
          {
            index: true,
            element: <HomePage />,
          },
          {
            path: "search",
            element: <SearchResultsPage />,
          },
          {
            path: "listings/:uid",
            element: <ListingDetailPage />,
          },
        ],
      },
      {
        handle: audienceHandle("manager"),
        children: [
          {
            path: "listing-management",
            element: <ListingManagementPage />,
          },
          {
            path: LISTING_DASHBOARD,
            element: <ListingManagementDashboardPage />,
          },
          {
            path: NEW_LISTING_PATH,
            element: STEP_PAGES.address,
          },
          ...LISTING_STEPS.map((step) => ({
            path: stepPath(":uid", step),
            element: STEP_PAGES[step],
          })),
        ],
      },
      {
        path: "*",
        element: <NotFoundPage />,
      },
    ],
  },
]);

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary fallback={<ErrorFallback />}>
      <RouterProvider router={router} />
    </ErrorBoundary>
  </StrictMode>,
);
