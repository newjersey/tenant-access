import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { authUrl } from "@/clients/auth";
import {
  deleteListing,
  getMyListings,
  type ListingStatus,
  type ManagedListing,
  setListingStatus,
  TooManyDraftsError,
} from "@/clients/managerListings";
import Alert from "@/components/Alert/Alert";
import ListingCard from "@/components/ListingCard/ListingCard";
import content from "@/data/content/en/listing-management.json";
import { formatAddress } from "@/utils/formatListing";
import { LISTING_STEPS, NEW_LISTING_PATH, stepPath } from "@/utils/listingSteps";

type State =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; listings: ManagedListing[] };

const signIn = () => window.location.assign(authUrl("/auth/login"));

interface ActionHandlers {
  onSetStatus: (uid: number, status: ListingStatus) => void;
  onDelete: (uid: number) => void;
}

const FIELD_LABELS: Record<string, string> = content.dashboard.fields;
const listFormat = new Intl.ListFormat("en", { type: "conjunction" });

function ListingActions({
  listing,
  busy,
  onSetStatus,
  onDelete,
}: ActionHandlers & { listing: ManagedListing; busy: boolean }) {
  const isDraft = listing.status === "draft";
  const unfinished = isDraft && listing.missingFields.length > 0;
  const address = formatAddress(listing);
  const toggle = isDraft ? content.dashboard.publish : content.dashboard.unpublish;

  return (
    <>
      <p>
        <span className={isDraft ? "usa-tag" : "usa-tag bg-success-darker"}>
          {content.dashboard.status[listing.status]}
        </span>
      </p>
      {unfinished && (
        <p>
          {content.dashboard.missing.replace(
            "{fields}",
            listFormat.format(listing.missingFields.map((field) => FIELD_LABELS[field] ?? field)),
          )}
        </p>
      )}
      <ul className="usa-button-group">
        {!isDraft && (
          <li className="usa-button-group__item">
            <Link
              className="usa-button usa-button--outline"
              to={`/listings/${listing.uid}`}
              aria-label={`${content.dashboard.view} ${address}`}
            >
              {content.dashboard.view}
            </Link>
          </li>
        )}
        <li className="usa-button-group__item">
          <Link
            className="usa-button usa-button--outline"
            to={stepPath(listing.uid, LISTING_STEPS[0])}
            aria-label={`${content.dashboard.edit} ${address}`}
          >
            {content.dashboard.edit}
          </Link>
        </li>
        {!unfinished && (
          <li className="usa-button-group__item">
            <button
              className={isDraft ? "usa-button" : "usa-button usa-button--outline"}
              type="button"
              disabled={busy}
              aria-label={`${toggle} ${address}`}
              onClick={() => onSetStatus(listing.uid, isDraft ? "published" : "draft")}
            >
              {toggle}
            </button>
          </li>
        )}
        <li className="usa-button-group__item">
          <button
            className="usa-button usa-button--secondary"
            type="button"
            disabled={busy}
            aria-label={`${content.dashboard.delete} ${address}`}
            onClick={() => onDelete(listing.uid)}
          >
            {content.dashboard.delete}
          </button>
        </li>
      </ul>
    </>
  );
}

function DashboardBody({
  state,
  busyUid,
  ...handlers
}: ActionHandlers & { state: State; busyUid: number | null }) {
  switch (state.status) {
    case "loading":
      return <p>{content.dashboard.loading}</p>;
    case "error":
      return <Alert type="error">{content.dashboard.error}</Alert>;
    case "ready":
      return (
        <>
          <Link className="usa-button" to={NEW_LISTING_PATH}>
            {content.dashboard.createNew}
          </Link>
          {state.listings.length === 0 ? (
            <p>{content.dashboard.empty}</p>
          ) : (
            <ul className="usa-card-group margin-top-3">
              {state.listings.map((listing) => (
                <ListingCard
                  key={listing.uid}
                  listing={listing}
                  overlapWithLink={false}
                  footer={
                    <ListingActions
                      listing={listing}
                      busy={busyUid === listing.uid}
                      {...handlers}
                    />
                  }
                />
              ))}
            </ul>
          )}
        </>
      );
  }
}

function ListingManagementDashboardPage() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyUid, setBusyUid] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    getMyListings(controller.signal)
      .then((listings) => {
        if (listings) {
          setState({ status: "ready", listings });
        } else {
          signIn();
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "error" });
      });

    return () => controller.abort();
  }, []);

  const updateListings = (update: (listings: ManagedListing[]) => ManagedListing[]) =>
    setState((current) =>
      current.status === "ready"
        ? { status: "ready", listings: update(current.listings) }
        : current,
    );

  const runListingAction = async <T,>(
    uid: number,
    request: () => Promise<T | null | false>,
    onSuccess: (result: T) => void,
  ) => {
    setActionError(null);
    setBusyUid(uid);
    try {
      const result = await request();
      if (result === null || result === false) {
        // no valid session
        signIn();
      } else {
        onSuccess(result);
      }
    } catch (error) {
      setActionError(
        error instanceof TooManyDraftsError ? content.tooManyDrafts : content.dashboard.actionError,
      );
    } finally {
      setBusyUid(null);
    }
  };

  const onSetStatus = (uid: number, status: ListingStatus) => {
    void runListingAction(
      uid,
      () => setListingStatus(uid, status),
      (updated) => updateListings((listings) => listings.map((l) => (l.uid === uid ? updated : l))),
    );
  };

  const onDelete = (uid: number) => {
    if (!window.confirm(content.dashboard.confirmDelete)) return;
    void runListingAction(
      uid,
      () => deleteListing(uid),
      () => updateListings((listings) => listings.filter((l) => l.uid !== uid)),
    );
  };

  return (
    <div className="grid-container padding-bottom-5">
      <h1>{content.dashboard.heading}</h1>
      {actionError && <Alert type="error">{actionError}</Alert>}
      <DashboardBody
        state={state}
        busyUid={busyUid}
        onSetStatus={onSetStatus}
        onDelete={onDelete}
      />
    </div>
  );
}

export default ListingManagementDashboardPage;
