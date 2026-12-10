import { type SubmitEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { authUrl, getSession } from "@/clients/auth";
import {
  createListing,
  getMyListing,
  IncompleteListingError,
  ListingNotFoundError,
  type NewListing,
  TooManyDraftsError,
  updateListing,
} from "@/clients/managerListings";
import Alert from "@/components/Alert/Alert";
import content from "@/data/content/en/listing-management.json";

export const DUMMY_LISTING: NewListing = {
  name: "Sample Listing",
  address: "1 Sample St",
  city: "Trenton",
  zipCode: "08608",
  rent: 1500,
  bedrooms: 2,
  bathrooms: 1,
  description: "Created from the placeholder form.",
};

export const DUMMY_UNFINISHED_LISTING: NewListing = {
  ...DUMMY_LISTING,
  rent: null,
  bedrooms: null,
  bathrooms: null,
  description: null,
};

// The first and last steps of creating or editing; photos and the rest sit between
export type ListingFormStep = "address" | "submit";

type Access = "checking" | "allowed" | "notFound" | "error";
type Status = "idle" | "submitting" | "error" | "incomplete" | "tooManyDrafts";

const DASHBOARD = "/listing-management-dashboard";

const signIn = (returnTo: string) =>
  window.location.assign(authUrl(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`));

const failureStatus = (error: unknown): Status => {
  if (error instanceof IncompleteListingError) return "incomplete";
  if (error instanceof TooManyDraftsError) return "tooManyDrafts";
  return "error";
};

function ListingFormPage({ step }: { step: ListingFormStep }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { uid } = useParams(); // absent only when creating
  const text = step === "submit" ? content.submit : uid ? content.edit : content.create;
  const [access, setAccess] = useState<Access>("checking");
  const [status, setStatus] = useState<Status>("idle");

  useEffect(() => {
    const controller = new AbortController();
    const signedIn = uid
      ? getMyListing(Number(uid), controller.signal).then((listing) => listing !== null)
      : getSession(controller.signal).then((session) => session.signedIn);

    signedIn
      .then((ok) => (ok ? setAccess("allowed") : signIn(pathname)))
      .catch((error) => {
        if (controller.signal.aborted) return;
        setAccess(error instanceof ListingNotFoundError ? "notFound" : "error");
      });

    return () => controller.abort();
  }, [uid, pathname]);

  // Creating saves only the address, so photos have a draft to attach to.
  // Everything else waits for the submit step.
  const save = async (listing: NewListing) => {
    setStatus("submitting");
    try {
      const saved = uid ? await updateListing(Number(uid), listing) : await createListing(listing);
      if (!saved) return signIn(pathname);
      void navigate(uid ? DASHBOARD : `${DASHBOARD}/${saved.uid}/photos`);
    } catch (error) {
      setStatus(failureStatus(error));
    }
  };

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    void save(DUMMY_LISTING);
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
      <p>{text.placeholder}</p>
      {status === "error" && (
        <Alert type="error">
          {step === "submit" ? content.submit.error : content.create.error}
        </Alert>
      )}
      {status === "incomplete" && <Alert type="error">{content.submit.incomplete}</Alert>}
      {status === "tooManyDrafts" && <Alert type="error">{content.tooManyDrafts}</Alert>}

      {step === "address" && !uid && (
        <button
          className="usa-button margin-top-2"
          type="button"
          disabled={submitting}
          onClick={() => void save(DUMMY_UNFINISHED_LISTING)}
        >
          {content.create.submit}
        </button>
      )}

      {step === "address" && uid && (
        <Link className="usa-button margin-top-2" to={`${DASHBOARD}/${uid}/photos`}>
          {content.edit.continue}
        </Link>
      )}

      {step === "submit" && (
        <form onSubmit={submit}>
          <button className="usa-button margin-top-2" type="submit" disabled={submitting}>
            {content.submit.save}
          </button>
          <button
            className="usa-button usa-button--outline margin-top-2"
            type="button"
            disabled={submitting}
            onClick={() => void save(DUMMY_UNFINISHED_LISTING)}
          >
            {content.submit.saveUnfinished}
          </button>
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
