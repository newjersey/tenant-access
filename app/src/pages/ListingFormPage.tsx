import { type SubmitEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { authUrl, getSession } from "@/clients/auth";
import {
  createListing,
  getMyListing,
  IncompleteListingError,
  ListingNotFoundError,
  type ManagedListing,
  type NewListing,
  TooManyDraftsError,
  updateListing,
} from "@/clients/managerListings";
import Alert from "@/components/Alert/Alert";
import content from "@/data/content/en/listing-management.json";

// Placeholders until each step has real inputs
export const SAMPLE_ADDRESS = {
  name: "Sample Listing",
  address: "1 Sample St",
  city: "Trenton",
  zipCode: "08608",
};

export const SAMPLE_DETAILS = {
  rent: 1500,
  bedrooms: 2,
  bathrooms: 1,
  description: "Created from the placeholder form.",
};

const NO_DETAILS = { rent: null, bedrooms: null, bathrooms: null, description: null };

// The first and last steps of creating or editing; photos and the rest sit between
export type ListingFormStep = "address" | "submit";

type Access = "checking" | "allowed" | "notFound" | "error";
type Status = "idle" | "submitting" | "error" | "incomplete" | "tooManyDrafts";

const DASHBOARD = "/listing-management-dashboard";
const ADDRESS_FIELDS = ["name", "address", "city", "zipCode"] as const;

const signIn = (returnTo: string) =>
  window.location.assign(authUrl(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`));

const failureStatus = (error: unknown): Status => {
  if (error instanceof IncompleteListingError) return "incomplete";
  if (error instanceof TooManyDraftsError) return "tooManyDrafts";
  return "error";
};

// What's already saved, in the shape a save takes back
const savedFields = (listing: ManagedListing): NewListing => ({
  name: listing.name,
  address: listing.address,
  city: listing.city,
  zipCode: listing.zipCode,
  rent: listing.rent,
  bedrooms: listing.bedrooms,
  // Postgres sends DECIMAL columns as strings, and saving wants a number
  bathrooms: listing.bathrooms === null ? null : Number(listing.bathrooms),
  description: listing.description,
});

function ListingFormPage({ step }: { step: ListingFormStep }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { uid } = useParams(); // absent only when creating
  const text = step === "submit" ? content.submit : uid ? content.edit : content.create;
  const [access, setAccess] = useState<Access>("checking");
  const [listing, setListing] = useState<ManagedListing | null>(null);
  const [status, setStatus] = useState<Status>("idle");

  useEffect(() => {
    const controller = new AbortController();
    const signedIn = uid
      ? getMyListing(Number(uid), controller.signal).then((found) => {
          setListing(found);
          return found !== null;
        })
      : getSession(controller.signal).then((session) => session.signedIn);

    signedIn
      .then((ok) => (ok ? setAccess("allowed") : signIn(pathname)))
      .catch((error) => {
        if (controller.signal.aborted) return;
        setAccess(error instanceof ListingNotFoundError ? "notFound" : "error");
      });

    return () => controller.abort();
  }, [uid, pathname]);

  const save = async (fields: NewListing, next: (saved: ManagedListing) => string) => {
    setStatus("submitting");
    try {
      const saved = uid ? await updateListing(Number(uid), fields) : await createListing(fields);
      if (!saved) return signIn(pathname);
      void navigate(next(saved));
    } catch (error) {
      setStatus(failureStatus(error));
    }
  };

  // No address inputs yet: creating saves the sample, editing re-saves what's there
  const saveAddress = () =>
    save(
      listing ? savedFields(listing) : { ...SAMPLE_ADDRESS, ...NO_DETAILS },
      (saved) => `${DASHBOARD}/${saved.uid}/photos`,
    );

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (listing) void save({ ...savedFields(listing), ...SAMPLE_DETAILS }, () => DASHBOARD);
  };

  if (access !== "allowed") {
    return (
      <div className="grid-container padding-bottom-5">
        <h1>{text.heading}</h1>
        {access === "checking" && <p>{content.form.loading}</p>}
        {access === "notFound" && <Alert type="error">{content.edit.notFound}</Alert>}
        {access === "error" && <Alert type="error">{content.form.loadError}</Alert>}
      </div>
    );
  }

  const submitting = status === "submitting";

  return (
    <div className="grid-container padding-bottom-5">
      <h1>{text.heading}</h1>
      {step === "submit" && <p>{content.submit.placeholder}</p>}
      {status === "error" && <Alert type="error">{text.error}</Alert>}
      {status === "incomplete" && <Alert type="error">{content.submit.incomplete}</Alert>}
      {status === "tooManyDrafts" && <Alert type="error">{content.tooManyDrafts}</Alert>}

      {step === "address" && (
        <>
          <p>{content.address.intro}</p>
          <dl>
            {ADDRESS_FIELDS.map((field) => (
              <div key={field} className="margin-bottom-1">
                <dt className="text-bold">{content.address.fields[field]}</dt>
                <dd className="margin-left-0">{(listing ?? SAMPLE_ADDRESS)[field]}</dd>
              </div>
            ))}
          </dl>
          <button
            className="usa-button margin-top-2"
            type="button"
            disabled={submitting}
            onClick={() => void saveAddress()}
          >
            {content.address.save}
          </button>
        </>
      )}

      {step === "submit" && (
        <form onSubmit={submit}>
          <button className="usa-button margin-top-2" type="submit" disabled={submitting}>
            {content.submit.save}
          </button>
          {/* Every earlier step already saved its part, so there's nothing left to send */}
          <Link className="usa-button usa-button--outline margin-top-2" to={DASHBOARD}>
            {content.submit.saveDraft}
          </Link>
          <Link
            className="usa-button usa-button--unstyled margin-top-2"
            to={`${DASHBOARD}/${uid}/photos`}
          >
            {content.submit.back}
          </Link>
        </form>
      )}
    </div>
  );
}

export default ListingFormPage;
