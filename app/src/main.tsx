import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "react-error-boundary";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import "@/index.css";
import App from "@/App.tsx";
import ErrorFallback from "@/components/ErrorBoundary/ErrorFallback";
import RouteErrorFallback from "@/components/ErrorBoundary/RouteErrorFallback";
import HomePage from "@/pages/HomePage";
import ListingDetailPage from "@/pages/ListingDetailPage";
import ListingFormPage from "@/pages/ListingFormPage";
import ListingManagementDashboardPage from "@/pages/ListingManagementDashboardPage";
import ListingManagementPage from "@/pages/ListingManagementPage";
import ListingPhotosPage from "@/pages/ListingPhotosPage";
import SearchResultsPage from "@/pages/SearchResultsPage";
import NotFoundPage from "./pages/NotFoundPage";

const router = createBrowserRouter([
  {
    path: "/",
    element: <App />,
    errorElement: <RouteErrorFallback />,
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
      {
        path: "listing-management",
        element: <ListingManagementPage />,
      },
      {
        path: "listing-management-dashboard",
        element: <ListingManagementDashboardPage />,
      },
      {
        path: "listing-management-dashboard/new",
        element: <ListingFormPage step="address" />,
      },
      {
        path: "listing-management-dashboard/:uid/edit",
        element: <ListingFormPage step="address" />,
      },
      {
        path: "listing-management-dashboard/:uid/photos",
        element: <ListingPhotosPage />,
      },
      {
        path: "listing-management-dashboard/:uid/submit",
        element: <ListingFormPage step="submit" />,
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
