import { type SubmitEvent, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { authUrl, getSession } from "@/clients/auth";
import {
  createListing,
  getMyListing,
  IncompleteListingError,
  ListingNotFoundError,
  type NewListing,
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

type Access = "checking" | "allowed" | "notFound" | "error";

const signIn = (returnTo: string) =>
  window.location.assign(authUrl(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`));

function ListingFormPage() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { uid } = useParams(); // only present when editing
  const text = uid ? content.edit : content.create;
  const [access, setAccess] = useState<Access>("checking");
  const [status, setStatus] = useState<"idle" | "submitting" | "error" | "incomplete">("idle");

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

  const save = async (listing: NewListing) => {
    setStatus("submitting");
    try {
      const saved = uid ? await updateListing(Number(uid), listing) : await createListing(listing);
      if (saved) {
        void navigate(`/listing-management-dashboard/${saved.uid}/photos`);
      } else {
        signIn(pathname);
      }
    } catch (error) {
      setStatus(error instanceof IncompleteListingError ? "incomplete" : "error");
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

  return (
    <div className="grid-container padding-bottom-5">
      <h1>{text.heading}</h1>
      <p>{text.placeholder}</p>
      <form onSubmit={submit}>
        {status === "error" && <Alert type="error">{text.error}</Alert>}
        {status === "incomplete" && <Alert type="error">{content.edit.incomplete}</Alert>}
        <button
          className="usa-button margin-top-2"
          type="submit"
          disabled={status === "submitting"}
        >
          {content.create.submit}
        </button>
        <button
          className="usa-button usa-button--outline margin-top-2"
          type="button"
          disabled={status === "submitting"}
          onClick={() => void save(DUMMY_UNFINISHED_LISTING)}
        >
          {content.create.submitUnfinished}
        </button>
      </form>
    </div>
  );
}

export default ListingFormPage;
