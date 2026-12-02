import { passOk } from "@/lib/trip/auth";
import { TRIP_COOKIE, tripToken } from "@/proxy";

/** Trade the trip passcode for a cookie that opens /trip on this device. */

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!process.env.TRIP_PASSCODE) return Response.json({ error: "Not set up." }, { status: 503 });
  let pass = "";
  try {
    pass = String(((await req.json()) as { pass?: unknown }).pass ?? "");
  } catch {
    return Response.json({ error: "Bad request." }, { status: 400 });
  }
  if (!passOk(pass)) {
    await new Promise((r) => setTimeout(r, 600)); // slow down guessing
    return Response.json({ error: "Wrong passcode." }, { status: 401 });
  }
  const token = await tripToken(process.env.TRIP_PASSCODE);
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return Response.json(
    { ok: true },
    { headers: { "Set-Cookie": `${TRIP_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 60}${secure}`, "Cache-Control": "no-store" } },
  );
}
