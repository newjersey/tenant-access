import { useState } from "react";
import Icon from "@/components/Icon/Icon";
import content from "@/data/content/en/listing-detail.json";

interface PhotoCarouselProps {
  photos: string[];
}

// One photo at a time, with previous and next wrapping around at either end
function PhotoCarousel({ photos }: PhotoCarouselProps) {
  const [index, setIndex] = useState(0);

  if (photos.length === 0) return null;
  if (photos.length === 1) {
    return <img className="listing-detail__photo" src={photos[0]} alt="" />;
  }

  const total = photos.length;
  const step = (delta: number) => setIndex((current) => (current + delta + total) % total);
  const position = content.photo_position
    .replace("{n}", String(index + 1))
    .replace("{total}", String(total));

  return (
    <section
      className="listing-detail__carousel"
      aria-roledescription="carousel"
      aria-label={content.photos_label}
    >
      <div className="listing-detail__carousel-frame">
        <img src={photos[index]} alt="" />
      </div>
      <div className="listing-detail__carousel-controls">
        <button
          type="button"
          className="usa-button usa-button--outline"
          aria-label={content.previous_photo}
          onClick={() => step(-1)}
        >
          <Icon icon="navigate_before" size="3" />
        </button>
        <p className="margin-0" aria-live="polite">
          {position}
        </p>
        <button
          type="button"
          className="usa-button usa-button--outline"
          aria-label={content.next_photo}
          onClick={() => step(1)}
        >
          <Icon icon="navigate_next" size="3" />
        </button>
      </div>
    </section>
  );
}

export default PhotoCarousel;
