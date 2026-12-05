import { get, put } from "@vercel/blob";
import { passOk } from "@/lib/trip/auth";

/**
 * Where the travellers were last seen. Two ways in, both need the trip passcode:
 * - the trip page itself, while it is open on their phone (x-trip-pass header);
 * - the OwnTracks app in HTTP mode, which keeps reporting with the screen off
 *   (HTTP Basic auth, any username, the trip passcode as the password).
 * Anyone with the /trip?family link can read it. Only the latest point is kept.
 */

export const dynamic = "force-dynamic";

const PATH = "trip-wa-2026/where.json";

const ready = () => !!process.env.BLOB_READ_WRITE_TOKEN;

export async function GET() {
  if (!ready()) return Response.json({ error: "Not set up." }, { status: 503 });
  try {
    const res = await get(PATH, { access: "private", useCache: false });
    if (!res || res.statusCode !== 200) return Response.json({ where: null }, { headers: { "Cache-Control": "no-store" } });
    return new Response(`{"where":${await new Response(res.stream).text()}}`, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not read the location." }, { status: 502 });
  }
}

/** The passcode from the page header, or the password of an HTTP Basic login (OwnTracks). */
function passFrom(req: Request): string | null {
  const header = req.headers.get("x-trip-pass");
  if (header) return header;
  const auth = req.headers.get("authorization");
  if (!auth?.startsWith("Basic ")) return null;
  try {
    const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
    const i = decoded.indexOf(":");
    return i < 0 ? null : decoded.slice(i + 1);
  } catch {
    return null;
  }
}

const okNum = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

export async function POST(req: Request) {
  if (!ready()) return Response.json({ error: "Not set up." }, { status: 503 });
  if (!passOk(passFrom(req))) return Response.json({ error: "Wrong passcode." }, { status: 401, headers: { "WWW-Authenticate": 'Basic realm="trip"' } });
  let b: Record<string, unknown>;
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Bad request." }, { status: 400 });
  }

  // OwnTracks: {"_type":"location","lat":..,"lon":..,"acc":..,"tst":<unix s>}. It wants a JSON array back.
  const owntracks = typeof b._type === "string";
  if (owntracks && b._type !== "location") return Response.json([]);
  const pos = owntracks ? [b.lat, b.lon] : b.pos;
  const accuracy = owntracks ? b.acc : b.accuracy;
  if (!Array.isArray(pos) || pos.length !== 2 || !pos.every(okNum) || Math.abs(pos[0]) > 90 || Math.abs(pos[1]) > 180) return Response.json({ error: "Bad request." }, { status: 400 });
  // A fix older than the one we hold (OwnTracks resends queued points after a dead zone) must not move them backwards.
  const at = owntracks && okNum(b.tst) ? Math.min(Date.now(), b.tst * 1000) : Date.now();
  if (owntracks) {
    try {
      const cur = await get(PATH, { access: "private", useCache: false });
      if (cur && cur.statusCode === 200) {
        const held = JSON.parse(await new Response(cur.stream).text()) as { at?: number };
        if (okNum(held.at) && held.at >= at) return Response.json([]);
      }
    } catch {
      /* nothing held yet */
    }
  }
  const where = { pos: [Number(pos[0].toFixed(5)), Number(pos[1].toFixed(5))], accuracy: okNum(accuracy) ? Math.round(accuracy) : null, at, src: owntracks ? "app" : "page" };
  try {
    await put(PATH, JSON.stringify(where), { access: "private", allowOverwrite: true, addRandomSuffix: false, contentType: "application/json" });
    return owntracks ? Response.json([]) : Response.json({ ok: true });
  } catch {
    return Response.json({ error: "Could not save the location." }, { status: 502 });
  }
}
