export const LISTING_DASHBOARD = "/listing-management-dashboard";
export const NEW_LISTING_PATH = `${LISTING_DASHBOARD}/new`;

export const LISTING_STEPS = ["address", "photos", "submit"] as const;
export type ListingStep = (typeof LISTING_STEPS)[number];

export const stepPath = (uid: number | string, step: ListingStep) =>
  `${LISTING_DASHBOARD}/${uid}/${step === "address" ? "edit" : step}`;

const stepAt = (step: ListingStep, offset: number): ListingStep | undefined =>
  LISTING_STEPS[LISTING_STEPS.indexOf(step) + offset];

export const nextPath = (uid: number | string, step: ListingStep) => {
  const next = stepAt(step, 1);
  return next ? stepPath(uid, next) : LISTING_DASHBOARD;
};

export const previousPath = (uid: number | string, step: ListingStep) => {
  const previous = stepAt(step, -1);
  return previous ? stepPath(uid, previous) : LISTING_DASHBOARD;
};
