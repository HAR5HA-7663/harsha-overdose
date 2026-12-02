import { NextResponse, type NextRequest } from "next/server";

/**
 * /trip needs the trip passcode (a cookie set by /api/trip/unlock).
 * /trip?family is the open, read-only "where are they" view for family and friends.
 */

export const TRIP_COOKIE = "trip_auth";

export async function tripToken(pass: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`trip-wa-2026:${pass}`));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function proxy(req: NextRequest) {
  if (req.nextUrl.searchParams.has("family")) return NextResponse.next();
  const pass = process.env.TRIP_PASSCODE;
  const have = req.cookies.get(TRIP_COOKIE)?.value;
  if (pass && have && have === (await tripToken(pass))) return NextResponse.next();
  return NextResponse.rewrite(new URL("/trip/unlock", req.url));
}

export const config = { matcher: ["/trip"] };
