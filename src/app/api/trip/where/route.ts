import { getCache } from "@vercel/functions";
import { passOk } from "@/lib/trip/auth";

/**
 * Where the travellers were last seen. Two ways in, both need the trip passcode:
 * - the trip page itself, while it is open on their phone (x-trip-pass header);
 * - the OwnTracks app in HTTP mode, which keeps reporting with the screen off
 *   (HTTP Basic auth, any username, the trip passcode as the password).
 * Anyone with the /trip?family link can read it. Only the latest point is kept,
 * in Vercel's runtime cache: OwnTracks reports every few seconds while moving,
 * which used up the Blob store's monthly operations in hours (it was suspended 12-05).
 */

export const dynamic = "force-dynamic";

const KEY = "trip-wa-2026:where";
const TTL = 14 * 86400;
/** Keep at most one stored point per this many ms (per server instance): plenty for a map that refreshes every minute. */
const MIN_GAP = 45000;

type Where = { pos: [number, number]; accuracy: number | null; at: number; src: "app" | "page" };
let lastWrite = 0;
let held: Where | null = null;

const cache = () => getCache({ namespace: "trip" });

async function readWhere(): Promise<Where | null> {
  try {
    const stored = (await cache().get(KEY)) as Where | null;
    return stored && (!held || stored.at >= held.at) ? stored : held;
  } catch {
    return held;
  }
}

export async function GET() {
  const where = await readWhere();
  // A short CDN cache: every family phone polling still costs one function call per 20 s at most.
  return Response.json({ where }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=20" } });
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
  const now = Date.now();
  // After a dead zone or an outage, OwnTracks replays its whole queue oldest first. Points older
  // than 15 minutes would drag the family view back in time: accept and drop them.
  if (now - at > 15 * 60000) return owntracks ? Response.json([]) : Response.json({ ok: true });
  // Throttle: OwnTracks in Move mode reports every few seconds.
  if (now - lastWrite < MIN_GAP && held && held.at <= at) {
    held = { pos: [Number(pos[0].toFixed(5)), Number(pos[1].toFixed(5))], accuracy: okNum(accuracy) ? Math.round(accuracy) : null, at, src: owntracks ? "app" : "page" };
    return owntracks ? Response.json([]) : Response.json({ ok: true });
  }
  if (held && held.at > at) return owntracks ? Response.json([]) : Response.json({ ok: true });
  const where: Where = { pos: [Number(pos[0].toFixed(5)), Number(pos[1].toFixed(5))], accuracy: okNum(accuracy) ? Math.round(accuracy) : null, at, src: owntracks ? "app" : "page" };
  held = where;
  lastWrite = now;
  try {
    await cache().set(KEY, where, { ttl: TTL, name: "trip-where" });
    return owntracks ? Response.json([]) : Response.json({ ok: true });
  } catch {
    return Response.json({ error: "Could not save the location." }, { status: 502 });
  }
}
