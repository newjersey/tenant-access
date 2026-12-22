export interface ListingReport {
  comments: string;
  homepage: string; // a honeypot test for bots: a person leaves it empty
  elapsedMs: number;
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export async function reportListing(uid: number, report: ListingReport): Promise<void> {
  if (!API_BASE_URL) {
    throw new Error("VITE_API_BASE_URL is not set");
  }

  const response = await fetch(`${API_BASE_URL}/listings/${uid}/reports`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(report),
  });
  if (!response.ok) {
    throw new Error(`Report failed with status ${response.status}`);
  }
}
