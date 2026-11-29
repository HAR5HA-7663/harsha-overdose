import { createHash, timingSafeEqual } from "node:crypto";

/** Constant-time check of the trip passcode sent by the page. Server-side only. */
export function passOk(given: string | null): boolean {
  const want = process.env.TRIP_PASSCODE;
  if (!want || !given) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(want).digest();
  return timingSafeEqual(a, b);
}
