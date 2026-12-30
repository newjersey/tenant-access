import { useEffect, useId, useRef, useState } from "react";
import { type AuthSession, authUrl, getSession } from "@/clients/auth";
import "@/components/AccountNav/AccountNav.css";
import Icon from "@/components/Icon/Icon";
import content from "@/data/content/en/common.json";

const AccountNav = () => {
  const [session, setSession] = useState<AuthSession | undefined>();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const accountUrl = import.meta.env.VITE_PROFILENJ_ACCOUNT_URL;

  useEffect(() => {
    const controller = new AbortController();

    getSession(controller.signal)
      .then(setSession)
      .catch(() => {
        if (!controller.signal.aborted) {
          setSession({ signedIn: false });
        }
      });

    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!open) return;

    const closeIfOutside = (event: Event) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggleRef.current?.focus();
    };

    document.addEventListener("pointerdown", closeIfOutside);
    document.addEventListener("focusin", closeIfOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeIfOutside);
      document.removeEventListener("focusin", closeIfOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  if (!session) return null;

  return (
    <div ref={containerRef} className="account-nav">
      <button
        ref={toggleRef}
        type="button"
        className="account-nav__toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
      >
        {session.signedIn ? (
          <span className="account-nav__avatar">
            <Icon icon="person" />
          </span>
        ) : (
          <Icon icon="account_circle" size="3" />
        )}
        <span className="account-nav__label">
          {session.signedIn ? content.header.myProfile : content.header.profileLogin}
        </span>
        <Icon icon={open ? "expand_less" : "expand_more"} size="3" />
      </button>
      <div id={panelId} className="account-nav__panel" hidden={!open}>
        {session.signedIn ? (
          <>
            <div className="account-nav__section">
              <p className="account-nav__caption">{content.header.loggedInAs}</p>
              <p>{session.email}</p>
            </div>
            <div className="account-nav__section">
              <a className="usa-link" href={accountUrl}>
                {content.header.updateInformation}
              </a>
            </div>
            <div className="account-nav__section">
              <a className="usa-link" href={authUrl("/auth/logout")}>
                {content.header.logout}
              </a>
            </div>
          </>
        ) : (
          <>
            <div className="account-nav__section text-bold">
              {content.header.profileLoginHeading}
            </div>
            <div className="account-nav__section">
              <p className="margin-bottom-2">{content.header.profileLoginBody}</p>
              <div className="display-flex flex-align-center">
                <a className="usa-button" href={authUrl("/auth/login")}>
                  {content.header.signin}
                </a>
                <a
                  className="usa-link margin-left-2"
                  href={authUrl("/auth/login?screen_hint=signup")}
                >
                  {content.header.register}
                </a>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default AccountNav;
