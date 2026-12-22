
import { type SubmitEvent, useRef, useState } from "react";
import { reportListing } from "@/clients/listingReports";
import Alert from "@/components/Alert/Alert";
import content from "@/data/content/en/listing-detail.json";

// Must match MIN_WORDS and MAX_CHARS in api/src/lambda/report-listing.ts
export const MIN_WORDS = 3;
export const MAX_CHARS = 2000;

type Status = "closed" | "open" | "submitting" | "sent" | "error";

const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

function ReportListing({ uid }: { uid: number }) {
  const [status, setStatus] = useState<Status>("closed");
  const [comments, setComments] = useState("");
  const [showError, setShowError] = useState(false);
  const openedAt = useRef(0);

  const open = () => {
    openedAt.current = Date.now();
    setStatus("open");
  };

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (wordCount(comments) < MIN_WORDS) {
      setShowError(true);
      return;
    }

    const homepage = String(new FormData(event.currentTarget).get("homepage") ?? "");
    setStatus("submitting");
    try {
      await reportListing(uid, {
        comments: comments.trim(),
        homepage,
        elapsedMs: Date.now() - openedAt.current,
      });
      setStatus("sent");
    } catch {
      setStatus("error");
    }
  };

  if (status === "sent") {
    return <Alert type="success">{content.report_sent}</Alert>;
  }

  if (status === "closed") {
    return (
      <button className="usa-button usa-button--outline" type="button" onClick={open}>
        {content.report_button}
      </button>
    );
  }

  const invalid = showError && wordCount(comments) < MIN_WORDS;

  return (
    <form
      className="usa-form maxw-tablet"
      aria-labelledby="report-heading"
      onSubmit={(event) => void submit(event)}
    >
      <h2 id="report-heading" className="font-heading-lg margin-top-0">
        {content.report_heading}
      </h2>
      {status === "error" && <Alert type="error">{content.report_error}</Alert>}

      <div className={`usa-form-group${invalid ? " usa-form-group--error" : ""}`}>
        <label className="usa-label" htmlFor="report-comments">
          {content.report_comments_label}
        </label>
        <span className="usa-hint" id="report-comments-hint">
          {content.report_comments_hint}
        </span>
        {invalid && (
          <span className="usa-error-message" id="report-comments-error">
            {content.report_comments_error}
          </span>
        )}
        <textarea
          className={`usa-textarea${invalid ? " usa-input--error" : ""}`}
          id="report-comments"
          maxLength={MAX_CHARS}
          value={comments}
          onChange={(event) => setComments(event.target.value)}
          aria-invalid={invalid}
          aria-describedby={
            invalid ? "report-comments-hint report-comments-error" : "report-comments-hint"
          }
        />
      </div>

      {/* Honeypot: hidden from people and screen readers alike, so only bots fill it in */}
      <div style={{ display: "none" }}>
        <label htmlFor="report-homepage">Homepage</label>
        <input id="report-homepage" name="homepage" type="text" tabIndex={-1} autoComplete="off" />
      </div>

      <button className="usa-button" type="submit" disabled={status === "submitting"}>
        {content.report_submit}
      </button>
      <button
        className="usa-button usa-button--unstyled"
        type="button"
        onClick={() => setStatus("closed")}
      >
        {content.report_cancel}
      </button>
    </form>
  );
}

export default ReportListing;
