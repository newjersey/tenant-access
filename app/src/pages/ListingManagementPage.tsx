import { useSearchParams } from "react-router-dom";
import Alert from "@/components/Alert/Alert";
import content from "@/data/content/en/listing-management.json";

function ListingManagementPage() {
  const [searchParams] = useSearchParams();

  return (
    <div className="grid-container">
      <h1>{content.heading}</h1>
      {searchParams.get("signin") === "failed" && (
        <Alert type="error" header={content.signinFailedHeader}>
          {content.signinFailed}
        </Alert>
      )}
    </div>
  );
}

export default ListingManagementPage;
