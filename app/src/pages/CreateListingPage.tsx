import { type SubmitEvent, useState } from "react";
import { useNavigate } from "react-router-dom";
import { authUrl } from "@/clients/auth";
import { createListing, type NewListing } from "@/clients/managerListings";
import Alert from "@/components/Alert/Alert";
import content from "@/data/content/en/listing-management.json";

// Placeholder until the multi-page form collects real values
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

function CreateListingPage() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<"idle" | "submitting" | "error">("idle");

  const save = async (listing: NewListing) => {
    setStatus("submitting");
    try {
      const created = await createListing(listing);
      if (created) {
        void navigate("/listing-management-dashboard");
      } else {
        window.location.assign(authUrl("/auth/login"));
      }
    } catch {
      setStatus("error");
    }
  };

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    void save(DUMMY_LISTING);
  };

  return (
    <div className="grid-container padding-bottom-5">
      <h1>{content.create.heading}</h1>
      <p>{content.create.placeholder}</p>
      <form onSubmit={submit}>
        {status === "error" && <Alert type="error">{content.create.error}</Alert>}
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

export default CreateListingPage;
