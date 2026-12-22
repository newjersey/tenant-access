import {
  Modal,
  ModalFooter,
  ModalHeading,
  type ModalRef,
  ModalToggleButton,
} from "@trussworks/react-uswds";
import { type SubmitEvent, useRef, useState } from "react";
import { reportListing } from "@/clients/listingReports";
import Alert from "@/components/Alert/Alert";
import Icon from "@/components/Icon/Icon";
import content from "@/data/content/en/listing-detail.json";

// Must match MIN_WORDS and MAX_CHARS in api/src/lambda/report-listing.ts
export const MIN_WORDS = 3;
export const MAX_CHARS = 2000;

const MODAL_ID = "report-listing-modal";

type Status = "idle" | "submitting" | "sent" | "error";

const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

const INTRO_BOLD: Record<string, string> = {
  "{detailed}": content.report_intro_detailed,
  "{examples}": content.report_intro_examples,
};

const intro = content.report_intro
  .split(/(\{\w+\})/)
  .map((part) => (INTRO_BOLD[part] ? <strong key={part}>{INTRO_BOLD[part]}</strong> : part));

function ReportListing({ uid }: { uid: number }) {
  const [status, setStatus] = useState<Status>("idle");
  const [comments, setComments] = useState("");
  const [showError, setShowError] = useState(false);
  const openedAt = useRef(0);
  const modalRef = useRef<ModalRef>(null);

  const open = () => {
    openedAt.current = Date.now();
    setStatus("idle");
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
      setComments("");
      setShowError(false);
      setStatus("sent");
      modalRef.current?.toggleModal(undefined, false);
    } catch {
      setStatus("error");
    }
  };

  const invalid = showError && wordCount(comments) < MIN_WORDS;

  return (
    <section className="report-listing" aria-labelledby="report-listing-heading">
      <h2
        id="report-listing-heading"
        className="font-sans-md margin-0 listing-detail__icon-heading"
      >
        <Icon icon="security" size="3" class="text-secondary" />
        {content.report_prompt_heading}
      </h2>
      <p>{content.report_prompt}</p>
      {status === "sent" && (
        <div className="margin-bottom-2">
          <Alert type="success" slim>
            {content.report_sent}
          </Alert>
        </div>
      )}
      <ModalToggleButton
        modalRef={modalRef}
        opener
        outline
        className="report-listing__open"
        onClick={open}
      >
        {content.report_button}
      </ModalToggleButton>

      <Modal
        ref={modalRef}
        id={MODAL_ID}
        className="report-listing__modal"
        isLarge
        aria-labelledby="report-modal-heading"
        aria-describedby="report-modal-intro"
      >
        <form noValidate onSubmit={(event) => void submit(event)}>
          <ModalHeading id="report-modal-heading">{content.report_heading}</ModalHeading>
          <p id="report-modal-intro">{intro}</p>
          {status === "error" && <Alert type="error">{content.report_error}</Alert>}

          <div className={`usa-form-group${invalid ? " usa-form-group--error" : ""}`}>
            <label className="usa-label" htmlFor="report-comments">
              {content.report_comments_label}{" "}
              <span aria-hidden="true" className="usa-hint usa-hint--required">
                *
              </span>
            </label>
            {invalid && (
              <span className="usa-error-message" id="report-comments-error">
                {content.report_comments_error}
              </span>
            )}
            <textarea
              className={`usa-textarea${invalid ? " usa-input--error" : ""}`}
              id="report-comments"
              data-focus
              required
              maxLength={MAX_CHARS}
              value={comments}
              onChange={(event) => setComments(event.target.value)}
              aria-invalid={invalid}
              aria-describedby={invalid ? "report-comments-error" : undefined}
            />
          </div>

          {/* Honeypot: hidden from people and screen readers alike, so only bots fill it in */}
          <div style={{ display: "none" }}>
            <label htmlFor="report-homepage">Homepage</label>
            <input
              id="report-homepage"
              name="homepage"
              type="text"
              tabIndex={-1}
              autoComplete="off"
            />
          </div>

          <ModalFooter>
            <ul className="usa-button-group">
              <li className="usa-button-group__item">
                <button className="usa-button" type="submit" disabled={status === "submitting"}>
                  {content.report_submit}
                </button>
              </li>
              <li className="usa-button-group__item">
                <ModalToggleButton
                  modalRef={modalRef}
                  closer
                  unstyled
                  className="padding-105 text-center"
                >
                  {content.report_cancel}
                </ModalToggleButton>
              </li>
            </ul>
          </ModalFooter>
        </form>
      </Modal>
    </section>
  );
}

export default ReportListing;
