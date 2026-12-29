import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { authUrl } from "@/clients/auth";
import {
  deleteListing,
  getMyListings,
  type ListingStatus,
  type ManagedListing,
  setListingStatus,
} from "@/clients/managerListings";
import Alert from "@/components/Alert/Alert";
import Icon from "@/components/Icon/Icon";
import content from "@/data/content/en/listing-management.json";
import { formatAddress, formatListingName, formatUnitSummary } from "@/utils/formatListing";
import { listingImageUrl } from "@/utils/listingPhotos";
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

// What the manager sees a listing as, which decides its section and its status line
type ListingState = "active" | "expired" | "draft";

function listingState({ status, expired }: ManagedListing): ListingState {
  if (status === "draft") return "draft";
  return expired ? "expired" : "active";
}

// Shown in this order, each under its own heading
const SECTIONS: { state: ListingState; heading: string }[] = [
  { state: "active", heading: content.dashboard.sections.active },
  { state: "expired", heading: content.dashboard.sections.expired },
  { state: "draft", heading: content.dashboard.sections.drafts },
];

// Expiry dates are read in New Jersey, whatever the manager's own time zone
const dateFormat = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "America/New_York",
});

const formatDate = (iso: string) => dateFormat.format(new Date(iso));

function ListingStatusLine({ listing }: { listing: ManagedListing }) {
  const state = listingState(listing);
  const { expiresAt } = listing;

  if (state === "draft") {
    return (
      <>
        <StatusIcon icon="remove_circle" />
        {content.dashboard.status.draft}
      </>
    );
  }

  if (state === "expired") {
    return (
      <>
        <StatusIcon icon="error_outline" />
        <span>
          <strong>{content.dashboard.expired}</strong> {expiresAt && formatDate(expiresAt)}
        </span>
      </>
    );
  }

  return (
    <>
      <StatusIcon icon="check_circle" />
      <span>
        <strong>{content.dashboard.status.published}</strong>
        {expiresAt && ` | ${content.dashboard.expires} ${formatDate(expiresAt)}`}
      </span>
    </>
  );
}

const StatusIcon = ({ icon }: { icon: string }) => (
  <Icon icon={icon} class="margin-right-05 flex-shrink-0" />
);

function ListingThumbnail({ listing }: { listing: ManagedListing }) {
  const photo = listingImageUrl(listing);

  return photo ? (
    <img className="manager-listing__img" src={photo} alt="" />
  ) : (
    <div className="manager-listing__img manager-listing__img--empty">
      <Icon icon="image" size="5" />
    </div>
  );
}

function ListingTags({ listing }: { listing: ManagedListing }) {
  const { pricingType, selectionMethod } = listing;

  return (
    <div className="display-flex flex-wrap grid-gap-1">
      {pricingType && (
        <span className="usa-tag bg-success-dark text-uppercase margin-right-1">
          {content.dashboard.pricingTypes[pricingType]}
        </span>
      )}
      {selectionMethod && (
        <span className="usa-tag bg-primary-darker text-uppercase">
          {content.dashboard.selectionMethods[selectionMethod]}
        </span>
      )}
    </div>
  );
}

function ListingRow({
  listing,
  busy,
  ...handlers
}: ActionHandlers & { listing: ManagedListing; busy: boolean }) {
  const state = listingState(listing);

  // "2 bed | 1 bath | 864 sqft", with whichever parts the listing has
  const sizeLine = [
    formatUnitSummary(listing),
    listing.squareFeet != null && `${listing.squareFeet} ${content.dashboard.sqft}`,
  ]
    .filter(Boolean)
    .join(" | ");

  // A draft isn't public yet, so its name leads back into editing
  const nameLinksTo =
    state === "draft" ? stepPath(listing.uid, LISTING_STEPS[0]) : `/listings/${listing.uid}`;

  return (
    <li className="manager-listing grid-row grid-gap-2 padding-y-2 border-top-1px border-base-darkest">
      <div className="grid-col-auto">
        <ListingThumbnail listing={listing} />
      </div>
      <div className="grid-col-fill">
        <h4 className="margin-0 font-body-md">
          <Link to={nameLinksTo}>{formatListingName(listing)}</Link>
        </h4>
        {sizeLine && <p className="margin-y-1">{sizeLine}</p>}
        <p className="margin-y-1">
          {content.dashboard.type} <strong>{content.dashboard.typeRental}</strong>
        </p>
        {listing.units != null && (
          <p className="margin-y-1">
            {content.dashboard.units} <strong>{listing.units}</strong>
          </p>
        )}
        <p
          className={`display-flex flex-align-center margin-y-1 ${state === "active" ? "" : "text-secondary-dark"}`}
        >
          <ListingStatusLine listing={listing} />
        </p>
        <ListingTags listing={listing} />
        <ListingActions listing={listing} busy={busy} {...handlers} />
      </div>
    </li>
  );
}

function ListingSection({
  heading,
  listings,
  busyUid,
  ...handlers
}: ActionHandlers & { heading: string; listings: ManagedListing[]; busyUid: number | null }) {
  if (listings.length === 0) return null;

  return (
    <section className="margin-top-4">
      <h3 className="margin-bottom-2 font-heading-lg">
        {heading} ({listings.length})
      </h3>
      <ul className="usa-list--unstyled margin-0 padding-0">
        {listings.map((listing) => (
          <ListingRow
            key={listing.uid}
            listing={listing}
            busy={busyUid === listing.uid}
            {...handlers}
          />
        ))}
      </ul>
    </section>
  );
}

function DashboardBody({
  state,
  busyUid,
  ...handlers
}: ActionHandlers & { state: State; busyUid: number | null }) {
  if (state.status === "loading") return <p>{content.dashboard.loading}</p>;
  if (state.status === "error") return <Alert type="error">{content.dashboard.error}</Alert>;
  if (state.listings.length === 0) return <p>{content.dashboard.empty}</p>;

  return (
    <>
      {SECTIONS.map(({ state: sectionState, heading }) => (
        <ListingSection
          key={sectionState}
          heading={heading}
          listings={state.listings.filter((listing) => listingState(listing) === sectionState)}
          busyUid={busyUid}
          {...handlers}
        />
      ))}
    </>
  );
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
    } catch {
      setActionError(content.dashboard.actionError);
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
    <>
      <div className="border-bottom-1px border-base-lighter padding-y-4">
        <div className="grid-container">
          <h1 className="font-heading-2xl margin-y-0">{content.dashboard.title}</h1>
          <p className="margin-top-1 margin-bottom-0 desktop:grid-col-8">
            {content.dashboard.subtitle}
          </p>
        </div>
      </div>
      <div className="grid-container padding-top-4 padding-bottom-5">
        <div className="grid-row">
          <div className="desktop:grid-col-8">
            <div className="grid-row flex-align-start">
              <div className="mobile-lg:grid-col-fill">
                <h2 className="font-heading-xl margin-y-0">{content.dashboard.heading}</h2>
                <p className="text-base-darker margin-top-1">{content.dashboard.subheading}</p>
              </div>
              <div className="mobile-lg:grid-col-auto">
                <Link className="usa-button margin-right-0" to={NEW_LISTING_PATH}>
                  <Icon icon="add_circle_outline" class="margin-right-1" />
                  {content.dashboard.createNew}
                </Link>
              </div>
            </div>
            {actionError && <Alert type="error">{actionError}</Alert>}
            <DashboardBody
              state={state}
              busyUid={busyUid}
              onSetStatus={onSetStatus}
              onDelete={onDelete}
            />
          </div>
        </div>
      </div>
    </>
  );
}

export default ListingManagementDashboardPage;
