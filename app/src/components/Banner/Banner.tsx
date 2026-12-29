import { useLocation } from "react-router-dom";
import AccountNav from "@/components/AccountNav/AccountNav";
import content from "@/data/content/en/common.json";

const Banner = () => {
  const { pathname } = useLocation();
  const showAccount = pathname.startsWith("/listing-management");

  return (
    <section id="banner" className="nj-banner" aria-label="Official government website">
      <div className="nj-banner__header">
        <div className="grid-container">
          <div className="nj-banner__inner">
            <div className="grid-col-auto">
              <img
                className="nj-banner__header-seal"
                src="/images/nj_state_seal.png"
                alt="New Jersey State Seal"
              />
            </div>
            <div className="grid-col-fill">
              <a
                className="display-none desktop:display-inline"
                href="https://nj.gov"
                rel="noopener"
              >
                {content.banner.title}
              </a>
            </div>
            <ul className="grid-col-auto display-none desktop:display-flex flex-align-center">
              <li>
                <a href={content.governorAboutUrl} rel="noopener">
                  {content.governor} • {content.ltGovernor}
                </a>
              </li>
            </ul>
            {showAccount && <AccountNav />}
          </div>
        </div>
      </div>
    </section>
  );
};

export default Banner;
