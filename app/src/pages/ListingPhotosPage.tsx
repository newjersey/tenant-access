import { type DragEvent, useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { authUrl } from "@/clients/auth";
import {
  deletePhoto,
  MAX_ORIGINAL_BYTES,
  MAX_PHOTOS_PER_LISTING,
  PHOTO_TYPES,
  PhotoRejectedError,
  type PhotoRejection,
  uploadPhoto,
} from "@/clients/managerListingPhotos";
import { getMyListing, ListingNotFoundError } from "@/clients/managerListings";
import Alert from "@/components/Alert/Alert";
import content from "@/data/content/en/listing-management.json";
import { photoUrl } from "@/utils/listingPhotos";
import { nextPath, previousPath } from "@/utils/listingSteps";
import "@/pages/ListingPhotosPage.css";

const text = content.photos;
const POLL_MS = 3_000;
const GIVE_UP_MS = 90_000;

type Pending = { key: string; giveUpAt: number };

type Load = { status: "loading" | "notFound" | "error" } | { status: "ready"; address: string };

const signIn = (returnTo: string) =>
  window.location.assign(authUrl(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`));

const precheck = (file: File, count: number): PhotoRejection | null => {
  if (count >= MAX_PHOTOS_PER_LISTING) return "tooMany";
  if (!PHOTO_TYPES.includes(file.type)) return "wrongType";
  if (file.size > MAX_ORIGINAL_BYTES) return "tooLarge";
  return null;
};

function ListingPhotosPage() {
  const { pathname } = useLocation();
  const { uid = "" } = useParams();
  const listingUid = Number(uid);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [photoKeys, setPhotoKeys] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState<Pending[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    getMyListing(listingUid, controller.signal)
      .then((listing) => {
        if (!listing) return signIn(pathname);
        setPhotoKeys(listing.photoKeys);
        setLoad({ status: "ready", address: `${listing.address}, ${listing.city}` });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setLoad({ status: error instanceof ListingNotFoundError ? "notFound" : "error" });
      });
    return () => controller.abort();
  }, [listingUid, pathname]);

  useEffect(() => {
    if (pending.length === 0) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const listing = await getMyListing(listingUid, controller.signal).catch(() => undefined);
      if (controller.signal.aborted) return;
      if (listing === null) return signIn(pathname);
      const published = listing?.photoKeys ?? [];
      if (listing) setPhotoKeys(published);

      const waiting = pending.filter((upload) => !published.includes(upload.key));
      const now = Date.now();
      if (waiting.some((upload) => upload.giveUpAt <= now)) {
        setProblems((found) => (found.includes(text.notAdded) ? found : [...found, text.notAdded]));
      }
      setPending(waiting.filter((upload) => upload.giveUpAt > now));
    }, POLL_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [pending, listingUid, pathname]);

  // One at a time, so each file's result is clear and the count stays accurate
  const upload = async (files: File[]) => {
    setBusy(true);
    const found: string[] = [];
    const added: Pending[] = [];
    let count = photoKeys.length + pending.length;
    for (const file of files) {
      const rejection = precheck(file, count);
      if (rejection) {
        found.push(text.rejected[rejection].replace("{name}", file.name));
        continue;
      }
      try {
        const key = await uploadPhoto(listingUid, file);
        if (!key) return signIn(pathname);
        added.push({ key, giveUpAt: Date.now() + GIVE_UP_MS });
        count += 1;
      } catch (error) {
        const message =
          error instanceof PhotoRejectedError ? text.rejected[error.reason] : text.uploadError;
        found.push(message.replace("{name}", file.name));
      }
    }
    setProblems(found);
    if (added.length) setPending((waiting) => [...waiting, ...added]);
    setBusy(false);
  };

  const remove = async (key: string) => {
    setBusy(true);
    setProblems([]);
    try {
      const keys = await deletePhoto(listingUid, key);
      if (!keys) return signIn(pathname);
      setPhotoKeys(keys);
    } catch {
      setProblems([text.removeError]);
    }
    setBusy(false);
  };

  const drop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    if (!busy) void upload([...event.dataTransfer.files]);
  };

  if (load.status !== "ready") {
    return (
      <div className="grid-container padding-bottom-5">
        <h1>{text.heading}</h1>
        {load.status === "loading" && <p>{content.form.loading}</p>}
        {load.status === "notFound" && <Alert type="error">{content.edit.notFound}</Alert>}
        {load.status === "error" && <Alert type="error">{content.form.loadError}</Alert>}
      </div>
    );
  }

  return (
    <div className="grid-container padding-bottom-5">
      <h1>{load.address}</h1>
      <h2>{text.heading}</h2>
      <Alert type="info" slim>
        {text.tip}
      </Alert>

      <label
        className={`listing-photos__dropzone${dragging ? " is-dragging" : ""}`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        <input
          className="usa-sr-only"
          type="file"
          multiple
          accept={PHOTO_TYPES.join(",")}
          disabled={busy}
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = ""; // lets the same file be chosen again after removing it
            void upload(files);
          }}
        />
        {text.dropzone} <span className="usa-link">{text.chooseFromFolder}</span>
      </label>
      <p className="usa-hint">{text.limits}</p>

      {busy && <p role="status">{text.working}</p>}
      {pending.length > 0 && <p role="status">{text.processing}</p>}
      {problems.map((problem) => (
        <Alert key={problem} type="error" slim>
          {problem}
        </Alert>
      ))}

      <div className="grid-row grid-gap">
        <ul className="usa-list usa-list--unstyled grid-col-12 desktop:grid-col-8">
          {photoKeys.map((key, index) => (
            <li key={key} className="margin-top-3">
              <div className="listing-detail__carousel-frame">
                <img src={photoUrl(key)} alt={text.photoAlt.replace("{n}", String(index + 1))} />
              </div>
              <button
                type="button"
                className="usa-button usa-button--unstyled margin-top-1"
                aria-label={text.removeLabel.replace("{n}", String(index + 1))}
                disabled={busy}
                onClick={() => void remove(key)}
              >
                {text.remove}
              </button>
            </li>
          ))}
        </ul>
      </div>

      <Link className="usa-button width-full margin-top-4" to={nextPath(uid, "photos")}>
        {text.continue}
      </Link>
      <Link
        className="usa-button usa-button--outline width-full margin-top-2"
        to={previousPath(uid, "photos")}
      >
        {text.back}
      </Link>
    </div>
  );
}

export default ListingPhotosPage;
