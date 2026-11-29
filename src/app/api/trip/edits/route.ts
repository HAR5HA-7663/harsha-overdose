import { get, put } from "@vercel/blob";
import { passOk } from "@/lib/trip/auth";
import type { Edit } from "@/lib/trip/store";

/**
 * Shared itinerary edits: one small JSON file in a private Blob store, so a change
 * made on one phone reaches the other. Reads and writes need the trip passcode.
 */

export const dynamic = "force-dynamic";

const PATH = "trip-wa-2026/edits.json";
const MAX_EDITS = 300;

const configured = () => !!process.env.BLOB_READ_WRITE_TOKEN && !!process.env.TRIP_PASSCODE;

async function readAll(): Promise<Edit[]> {
  const res = await get(PATH, { access: "private", useCache: false });
  if (!res || res.statusCode !== 200) return [];
  try {
    const data = JSON.parse(await new Response(res.stream).text()) as { edits?: Edit[] };
    return Array.isArray(data.edits) ? data.edits : [];
  } catch {
    return [];
  }
}

async function writeAll(edits: Edit[]) {
  await put(PATH, JSON.stringify({ edits, savedAt: new Date().toISOString() }), { access: "private", allowOverwrite: true, addRandomSuffix: false, contentType: "application/json" });
}

function validEdit(e: unknown): e is Edit {
  if (!e || typeof e !== "object") return false;
  const x = e as Record<string, unknown>;
  if (typeof x.id !== "string" || x.id.length > 60) return false;
  if (x.op === "remove" || x.op === "update") return JSON.stringify(x).length < 4000;
  if (x.op === "fuel") return Array.isArray(x.pos) && x.pos.length === 2 && x.pos.every((n) => typeof n === "number" && Number.isFinite(n)) && typeof x.at === "number";
  if (x.op !== "add") return false;
  return typeof x.title === "string" && typeof x.afterId === "string" && Array.isArray(x.pos) && x.pos.length === 2 && x.pos.every((n) => typeof n === "number" && Number.isFinite(n)) && typeof x.minutes === "number" && JSON.stringify(x).length < 4000;
}

function guard(req: Request): Response | null {
  if (!configured()) return Response.json({ error: "Shared edits are not set up." }, { status: 503 });
  if (!passOk(req.headers.get("x-trip-pass"))) return Response.json({ error: "Wrong passcode." }, { status: 401 });
  return null;
}

export async function GET(req: Request) {
  const no = guard(req);
  if (no) return no;
  try {
    return Response.json({ edits: await readAll() }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not read shared edits." }, { status: 502 });
  }
}

export async function POST(req: Request) {
  const no = guard(req);
  if (no) return no;
  let body: { append?: unknown; undo?: unknown; reset?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Bad request." }, { status: 400 });
  }
  try {
    let edits = await readAll();
    if (body.reset === true) edits = [];
    if (typeof body.undo === "number" && body.undo > 0) edits = edits.slice(0, Math.max(0, edits.length - Math.min(20, Math.floor(body.undo))));
    if (Array.isArray(body.append)) {
      const add = body.append.filter(validEdit).slice(0, 20);
      const have = new Set(edits.filter((e) => e.op === "add").map((e) => e.id));
      for (const e of add) if (e.op !== "add" || !have.has(e.id)) edits.push(e);
    }
    if (edits.length > MAX_EDITS) return Response.json({ error: "Too many changes. Reset the itinerary edits." }, { status: 409 });
    await writeAll(edits);
    return Response.json({ edits }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not save shared edits." }, { status: 502 });
  }
}
