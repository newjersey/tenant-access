import { useMatches } from "react-router-dom";

export type Audience = "manager" | "applicant";

type AudienceHandle = { audience: Audience };

export const audienceHandle = (audience: Audience): AudienceHandle => ({ audience });

const isAudienceHandle = (handle: unknown): handle is AudienceHandle =>
  typeof handle === "object" && handle !== null && "audience" in handle;

export default function useAudience(): Audience | undefined {
  const matches = useMatches();
  for (const { handle } of matches.toReversed()) {
    if (isAudienceHandle(handle)) return handle.audience;
  }
  return undefined;
}
