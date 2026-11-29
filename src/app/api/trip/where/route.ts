import { createHash, timingSafeEqual } from "node:crypto";
import { get, put } from "@vercel/blob";
import { passOk } from "@/lib/trip/auth";

/**
 * Where the travellers were last seen. Their phones post it (trip passcode);
 * family can read it with a separate read-only view code, which cannot spend
 * assistant credit or change the plan. Only the latest point is kept.
 */

export const dynamic = "force-dynamic";

const PATH = "trip-wa-2026/where.json";

function viewOk(given: string | null): boolean {
  const want = process.env.TRIP_VIEW_CODE;
  if (!want || !given) return false;
  return timingSafeEqual(createHash("sha256").update(given).digest(), createHash("sha256").update(want).digest());
}

const ready = () => !!process.env.BLOB_READ_WRITE_TOKEN;

export async function GET(req: Request) {
  if (!ready()) return Response.json({ error: "Not set up." }, { status: 503 });
  if (!viewOk(req.headers.get("x-trip-view")) && !passOk(req.headers.get("x-trip-pass"))) return Response.json({ error: "Wrong code." }, { status: 401 });
  try {
    const res = await get(PATH, { access: "private", useCache: false });
    if (!res || res.statusCode !== 200) return Response.json({ where: null }, { headers: { "Cache-Control": "no-store" } });
    return new Response(`{"where":${await new Response(res.stream).text()}}`, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not read the location." }, { status: 502 });
  }
}

export async function POST(req: Request) {
  if (!ready()) return Response.json({ error: "Not set up." }, { status: 503 });
  if (!passOk(req.headers.get("x-trip-pass"))) return Response.json({ error: "Wrong passcode." }, { status: 401 });
  let b: { pos?: unknown; accuracy?: unknown; at?: unknown };
  try {
    b = (await req.json()) as typeof b;
  } catch {
    return Response.json({ error: "Bad request." }, { status: 400 });
  }
  const p = b.pos;
  if (!Array.isArray(p) || p.length !== 2 || !p.every((n) => typeof n === "number" && Number.isFinite(n)) || Math.abs(p[0]) > 90 || Math.abs(p[1]) > 180) return Response.json({ error: "Bad request." }, { status: 400 });
  const where = { pos: [Number(p[0].toFixed(5)), Number(p[1].toFixed(5))], accuracy: typeof b.accuracy === "number" ? Math.round(b.accuracy) : null, at: Date.now() };
  try {
    await put(PATH, JSON.stringify(where), { access: "private", allowOverwrite: true, addRandomSuffix: false, contentType: "application/json" });
    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: "Could not save the location." }, { status: 502 });
  }
}
