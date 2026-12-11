export const LISTING_DASHBOARD = "/listing-management-dashboard";
export const NEW_LISTING_PATH = `${LISTING_DASHBOARD}/new`;

// Every step of creating or editing a listing, in order. A new step goes here,
// plus its page in main.tsx; Continue and Back links follow from the order.
export const LISTING_STEPS = ["address", "photos", "submit"] as const;
export type ListingStep = (typeof LISTING_STEPS)[number];

// The address step keeps the /edit path the dashboard's Edit links already use
export const stepPath = (uid: number | string, step: ListingStep) =>
  `${LISTING_DASHBOARD}/${uid}/${step === "address" ? "edit" : step}`;

const stepAt = (step: ListingStep, offset: number): ListingStep | undefined =>
  LISTING_STEPS[LISTING_STEPS.indexOf(step) + offset];

// Where Continue goes: the next step, or the dashboard after the last one
export const nextPath = (uid: number | string, step: ListingStep) => {
  const next = stepAt(step, 1);
  return next ? stepPath(uid, next) : LISTING_DASHBOARD;
};

// Where Back goes: the previous step, or the dashboard from the first one
export const previousPath = (uid: number | string, step: ListingStep) => {
  const previous = stepAt(step, -1);
  return previous ? stepPath(uid, previous) : LISTING_DASHBOARD;
};
