import { get } from "@vercel/blob";
import { passOk } from "@/lib/trip/auth";

/**
 * Hotel confirmations, PINs and receipts. They live in the private Blob store, never in
 * the repo or the static page, and only come back with the trip passcode.
 */

export const dynamic = "force-dynamic";

const PATH = "trip-wa-2026/bookings.json";

export async function GET(req: Request) {
  if (!process.env.BLOB_READ_WRITE_TOKEN || !process.env.TRIP_PASSCODE) return Response.json({ error: "Bookings are not set up." }, { status: 503 });
  if (!passOk(req.headers.get("x-trip-pass"))) return Response.json({ error: "Wrong passcode." }, { status: 401 });
  try {
    const res = await get(PATH, { access: "private", useCache: false });
    if (!res || res.statusCode !== 200) return Response.json({ bookings: [], notes: [] }, { headers: { "Cache-Control": "no-store" } });
    const data = JSON.parse(await new Response(res.stream).text()) as unknown;
    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not read the bookings." }, { status: 502 });
  }
}
