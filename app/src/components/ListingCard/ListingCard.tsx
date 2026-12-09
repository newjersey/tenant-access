import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Listing } from "@/clients/listings";
import Icon from "@/components/Icon/Icon";
import ListingCardFrame from "@/components/ListingCard/ListingCardFrame";
import content from "@/data/content/en/search-results.json";
import { formatAddress, formatRent, formatUnitSummary } from "@/utils/formatListing";
import { listingImageUrl } from "@/utils/listingPhotos";

interface ListingCardProps {
  listing: Listing;
  overlapWithLink?: boolean;
  footer?: ReactNode;
}

function ListingCard({ listing, overlapWithLink = true, footer }: ListingCardProps) {
  const rent = formatRent(listing) ?? content.rent_unavailable;
  const unitSummary = formatUnitSummary(listing);
  const address = formatAddress(listing);
  const photo = listingImageUrl(listing);

  return (
    <ListingCardFrame
      media={
        photo ? (
          <img className="listing-card__img" src={photo} alt="" />
        ) : (
          <div className="listing-card__img listing-card__img--empty">
            <Icon icon="image" size="9" />
          </div>
        )
      }
      heading={
        overlapWithLink ? (
          <Link
            className="listing-card__link"
            to={`/listings/${listing.uid}`}
            aria-label={`${rent}, ${address}`}
          >
            {rent}
          </Link>
        ) : (
          rent
        )
      }
      footer={footer}
    >
      {unitSummary && <p>{unitSummary}</p>}
      <p translate="no">{address}</p>
    </ListingCardFrame>
  );
}

export default ListingCard;
