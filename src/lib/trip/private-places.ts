import type { Place } from "@/data/trip";

/**
 * Exact street addresses for private places (home, Radha's apartment). The public plan only
 * carries the area; the real address arrives with the bookings after the trip passcode and is
 * read from the copy cached on this phone.
 */

const CACHE_KEY = "trip-wa-2026:bookings";

export function navFor(place: Place): string {
  if (typeof window === "undefined") return place.nav;
  try {
    const data = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null") as { places?: Record<string, string> } | null;
    return data?.places?.[place.id] ?? place.nav;
  } catch {
    return place.nav;
  }
}

/** Refresh the cached bookings (and the private addresses with them) when this phone has the passcode. */
export async function warmPrivate(): Promise<void> {
  try {
    const pass = JSON.parse(localStorage.getItem("trip-wa-2026:pass") ?? '""') as string;
    if (!pass) return;
    const res = await fetch("/api/trip/bookings", { headers: { "x-trip-pass": pass }, cache: "no-store" });
    if (!res.ok) return;
    localStorage.setItem(CACHE_KEY, JSON.stringify(await res.json()));
  } catch {
    /* offline: keep the cached copy */
  }
}
