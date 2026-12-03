import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { authUrl } from "@/clients/auth";
import type { Listing } from "@/clients/listings";
import { getMyListings } from "@/clients/managerListings";
import Alert from "@/components/Alert/Alert";
import ListingCard from "@/components/ListingCard/ListingCard";
import content from "@/data/content/en/listing-management.json";

type State =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; listings: Listing[] };

function DashboardBody({ state }: { state: State }) {
  switch (state.status) {
    case "loading":
      return <p>{content.dashboard.loading}</p>;
    case "error":
      return <Alert type="error">{content.dashboard.error}</Alert>;
    case "ready":
      return (
        <>
          <Link className="usa-button" to="/listing-management-dashboard/new">
            {content.dashboard.createNew}
          </Link>
          {state.listings.length === 0 ? (
            <p>{content.dashboard.empty}</p>
          ) : (
            <ul className="usa-card-group margin-top-3">
              {state.listings.map((listing) => (
                <ListingCard key={listing.uid} listing={listing} />
              ))}
            </ul>
          )}
        </>
      );
  }
}

function ListingManagementDashboardPage() {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();

    getMyListings(controller.signal)
      .then((listings) => {
        if (listings) {
          setState({ status: "ready", listings });
        } else {
          window.location.assign(authUrl("/auth/login"));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "error" });
      });

    return () => controller.abort();
  }, []);

  return (
    <div className="grid-container padding-bottom-5">
      <h1>{content.dashboard.heading}</h1>
      <DashboardBody state={state} />
    </div>
  );
}

export default ListingManagementDashboardPage;
