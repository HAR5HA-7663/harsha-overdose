import routes from "@/data/trip-routes.json";
import { DAYS, type DayId, type LatLng } from "@/data/trip";
import { distanceM } from "./geo";

/**
 * Live data for the trip assistant, from free public sources (no keys):
 * weather.gov (forecast + alerts), Iowa Environmental Mesonet (state DOT road
 * sensors), OpenStreetMap Overpass (places), the public OSRM router (detours).
 * Server-side only: every function returns compact text for the model to read.
 */

const UA = "har5ha.in trip companion (personal road-trip page)";
const DAY_LINE = routes as unknown as Record<DayId, LatLng[]>;
const MI = 1609.34;

async function getJson<T>(url: string, init?: RequestInit, timeoutMs = 12000): Promise<T> {
  const res = await fetch(url, { ...init, headers: { "User-Agent": UA, Accept: "application/json", ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return (await res.json()) as T;
}

const f1 = (n: number) => Number(n.toFixed(4));
const round = (n: number | null | undefined) => (n === null || n === undefined ? null : Math.round(n));

/* ---------- weather.gov ---------- */

type NwsPoint = { properties: { forecastHourly: string; relativeLocation: { properties: { city: string; state: string } } } };
type NwsHourly = { properties: { periods: { startTime: string; temperature: number; temperatureUnit: string; windSpeed: string; windDirection: string; shortForecast: string; probabilityOfPrecipitation?: { value: number | null } }[] } };
type NwsAlerts = { features: { properties: { event: string; severity: string; headline: string | null; ends: string | null; expires: string | null; instruction: string | null } }[] };

async function nwsPoint(pos: LatLng) {
  const p = await getJson<NwsPoint>(`https://api.weather.gov/points/${f1(pos[0])},${f1(pos[1])}`);
  return { hourly: p.properties.forecastHourly, city: p.properties.relativeLocation.properties.city, state: p.properties.relativeLocation.properties.state };
}

async function alertsAt(pos: LatLng): Promise<string[]> {
  const a = await getJson<NwsAlerts>(`https://api.weather.gov/alerts/active?point=${f1(pos[0])},${f1(pos[1])}`, { headers: { Accept: "application/geo+json" } });
  return a.features.map((f) => {
    const p = f.properties;
    return `${p.event} (${p.severity})${p.headline ? `: ${p.headline}` : ""}${p.instruction ? ` Advice: ${p.instruction.replace(/\s+/g, " ").slice(0, 260)}` : ""}`;
  });
}

const hourLabel = (iso: string) => iso.slice(5, 16).replace("T", " ");

/* ---------- road sensors (RWIS) ---------- */

type Rwis = { name: string; lat: number; lon: number; tmpf: number | null; tsf0: number | null; tsf1: number | null; scond0: string | null; sknt: number | null; gust: number | null; vsby: number | null; local_valid: string };
const rwisCache = new Map<string, Promise<Rwis[]>>();

function rwisNetwork(state: string): Promise<Rwis[]> {
  const key = `${state}_RWIS`;
  let hit = rwisCache.get(key);
  if (!hit) {
    hit = getJson<{ data: Rwis[] }>(`https://mesonet.agron.iastate.edu/api/1/currents.json?network=${key}`, undefined, 15000)
      .then((d) => d.data ?? [])
      .catch(() => []);
    rwisCache.set(key, hit);
    setTimeout(() => rwisCache.delete(key), 5 * 60000).unref?.();
  }
  return hit;
}

async function roadSensor(pos: LatLng, state: string): Promise<string> {
  const rows = await rwisNetwork(state);
  let best: Rwis | null = null;
  let bestD = Infinity;
  for (const r of rows) {
    if (r.tsf0 === null && r.tsf1 === null) continue;
    const d = distanceM(pos, [r.lat, r.lon]);
    if (d < bestD) {
      bestD = d;
      best = r;
    }
  }
  if (!best || bestD > 80000) return "no road sensor reporting pavement temperature within 50 mi";
  const surf = best.tsf0 ?? best.tsf1;
  const kt = (n: number | null) => (n === null ? null : Math.round(n * 1.15078));
  return `road sensor ${best.name.replace(/^[A-Z]{2} RWIS /, "")} (${Math.round(bestD / MI)} mi away, read ${best.local_valid.slice(11, 16)} local): pavement ${round(surf)}°F, air ${round(best.tmpf)}°F${best.scond0 ? `, surface "${best.scond0}"` : ""}${best.sknt !== null ? `, wind ${kt(best.sknt)} mph${best.gust ? ` gusting ${kt(best.gust)}` : ""}` : ""}${best.vsby !== null ? `, visibility ${best.vsby} mi` : ""}`;
}

/** Forecast, alerts and the nearest road sensor for one spot. `atMs` picks the forecast hour (an ETA). */
export async function conditionsAt(pos: LatLng, atMs?: number, hours = 6): Promise<string> {
  const lines: string[] = [];
  let state = "";
  try {
    const pt = await nwsPoint(pos);
    state = pt.state;
    const h = await getJson<NwsHourly>(pt.hourly);
    const periods = h.properties.periods;
    let i = 0;
    if (atMs) {
      i = periods.findIndex((p) => new Date(p.startTime).getTime() + 3600000 > atMs);
      if (i < 0) i = 0;
    }
    lines.push(`Near ${pt.city}, ${pt.state}:`);
    for (const p of periods.slice(i, i + hours).filter((_, k) => k % 2 === 0 || hours <= 3)) {
      const pop = p.probabilityOfPrecipitation?.value;
      lines.push(`  ${hourLabel(p.startTime)}: ${p.temperature}°${p.temperatureUnit}, ${p.shortForecast}, wind ${p.windDirection} ${p.windSpeed}${pop ? `, ${pop}% precip` : ""}`);
    }
  } catch (e) {
    lines.push(`Forecast unavailable (${(e as Error).message}).`);
  }
  const [alerts, sensor] = await Promise.all([alertsAt(pos).catch(() => null), state ? roadSensor(pos, state).catch(() => "road sensor lookup failed") : Promise.resolve("road sensor lookup skipped")]);
  lines.push(alerts === null ? "  Alerts: lookup failed" : alerts.length ? `  ALERTS: ${alerts.join(" | ")}` : "  Alerts: none active");
  lines.push(`  ${sensor}`);
  return lines.join("\n");
}

/* ---------- the road ahead ---------- */

/** Conditions at points along the rest of a day's route, each at the hour you'd get there. */
export async function routeOutlook(day: DayId, from: LatLng | null, nowMs: number): Promise<string> {
  const line = DAY_LINE[day];
  if (!line?.length) return "No route for that day.";
  let start = 0;
  if (from) {
    let best = Infinity;
    line.forEach((p, i) => {
      const d = distanceM(from, p);
      if (d < best) {
        best = d;
        start = i;
      }
    });
    if (best > 120000) return `You are ${Math.round(best / MI)} mi off that day's route, so there is no outlook along it. Ask for conditions at a specific place instead.`;
  }
  const picks: { pos: LatLng; mi: number }[] = [];
  let run = 0;
  let lastPick = -Infinity;
  for (let i = start + 1; i < line.length; i++) {
    run += distanceM(line[i - 1], line[i]);
    if (run - lastPick >= 70 * MI || i === line.length - 1) {
      picks.push({ pos: line[i], mi: Math.round((run * 1.03) / MI) });
      lastPick = run;
    }
  }
  const use = picks.length > 7 ? picks.filter((_, i) => i % Math.ceil(picks.length / 7) === 0 || i === picks.length - 1) : picks;
  if (!use.length) return "You are at the end of that day's route.";
  const out = await Promise.all(
    use.map(async (p) => {
      const eta = nowMs + (p.mi / 62) * 3600000;
      return `~${p.mi} mi ahead (about ${(p.mi / 62).toFixed(1)} hr of driving):\n${await conditionsAt(p.pos, eta, 2)}`;
    }),
  );
  return out.join("\n\n");
}

/* ---------- places ---------- */

const PLACE_FILTERS: Record<string, string[]> = {
  indian_food: ['nwr["amenity"~"restaurant|fast_food"]["cuisine"~"indian|nepalese|pakistani",i]'],
  mexican_food: ['nwr["amenity"~"restaurant|fast_food"]["cuisine"~"mexican|tex-mex|burrito|taco",i]', 'nwr["amenity"~"restaurant|fast_food"]["brand"~"Chipotle|Taco Bell|Qdoba",i]'],
  chicken: ['nwr["amenity"~"restaurant|fast_food"]["cuisine"~"chicken|peri|kebab|mediterranean|halal",i]'],
  vegetarian_food: ['nwr["amenity"~"restaurant|fast_food|cafe"]["diet:vegetarian"~"yes|only"]', 'nwr["amenity"~"restaurant|fast_food"]["cuisine"~"vegetarian|vegan|indian|mediterranean|thai",i]'],
  restaurant: ['nwr["amenity"="restaurant"]'],
  fast_food: ['nwr["amenity"="fast_food"]'],
  coffee: ['nwr["amenity"="cafe"]'],
  fuel: ['nwr["amenity"="fuel"]'],
  rest_area: ['nwr["highway"~"rest_area|services"]'],
  hotel: ['nwr["tourism"~"hotel|motel"]'],
  attraction: ['nwr["tourism"~"attraction|viewpoint|museum|gallery"]', 'nwr["historic"~"monument|memorial|ruins|battlefield"]["name"]', 'nwr["natural"~"waterfall|hot_spring|cave_entrance"]["name"]', 'nwr["leisure"="nature_reserve"]["name"]', 'nwr["boundary"="national_park"]["name"]'],
  indian_grocery: ['nwr["shop"~"supermarket|convenience|grocery|spices|greengrocer"]["name"~"india|indian|desi|patel|apna|bombay|namaste|spice|asian|international|halal",i]', 'nwr["shop"]["cuisine"~"indian|asian",i]', 'nwr["shop"]["origin"~"india|asia",i]'],
  grocery: ['nwr["shop"~"supermarket|convenience"]'],
  auto_parts: ['nwr["shop"~"car_parts|tyres"]'],
};

export const PLACE_KINDS = Object.keys(PLACE_FILTERS);

const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"];

type OsmEl = { lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> };

export async function findPlaces(kind: string, pos: LatLng, radiusMi: number): Promise<string> {
  const filters = PLACE_FILTERS[kind];
  if (!filters) return `Unknown kind. Use one of: ${PLACE_KINDS.join(", ")}.`;
  const r = Math.round(Math.min(Math.max(radiusMi, 1), 60) * MI);
  const q = `[out:json][timeout:15];(${filters.map((f) => `${f}(around:${r},${f1(pos[0])},${f1(pos[1])});`).join("")});out center 60;`;
  // The public mirrors are often at capacity: ask all of them at once, take the first answer, give up fast.
  const els = await Promise.any(OVERPASS.map((host) => getJson<{ elements: OsmEl[] }>(host, { method: "POST", body: new URLSearchParams({ data: q }) }, 9000).then((d) => d.elements))).catch(() => null);
  if (!els) return "The map database is busy and did not answer. Use web_search for this instead.";
  const rows = els
    .map((e) => {
      const lat = e.lat ?? e.center?.lat;
      const lon = e.lon ?? e.center?.lon;
      const t = e.tags ?? {};
      if (lat === undefined || lon === undefined || !t.name) return null;
      return { name: t.name, lat, lon, d: distanceM(pos, [lat, lon]), t };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.d - b.d);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of rows) {
    if (seen.has(x.name)) continue;
    seen.add(x.name);
    const addr = [x.t["addr:housenumber"], x.t["addr:street"], x.t["addr:city"]].filter(Boolean).join(" ");
    const extra = [x.t.cuisine && `cuisine ${x.t.cuisine}`, x.t.opening_hours && `hours ${x.t.opening_hours}`, x.t.stars && `${x.t.stars} star`, x.t.brand && `brand ${x.t.brand}`, x.t.website ?? x.t["contact:website"], x.t.phone ?? x.t["contact:phone"]].filter(Boolean).join("; ");
    out.push(`- ${x.name} | ${(x.d / MI).toFixed(1)} mi straight-line | ${f1(x.lat)},${f1(x.lon)}${addr ? ` | ${addr}` : ""}${extra ? ` | ${extra}` : ""}`);
    if (out.length >= 15) break;
  }
  if (!out.length) return `Nothing tagged "${kind}" within ${radiusMi} mi in the map database. It has gaps: try web_search, or a wider radius.`;
  return `${out.join("\n")}\n(OpenStreetMap data: no ratings or prices, hours may be stale. Verify anything that matters with web_search.)`;
}

/* ---------- detours ---------- */

type Osrm = { code: string; routes?: { duration: number; distance: number }[] };

async function drive(points: LatLng[]): Promise<{ min: number; mi: number }> {
  const path = points.map((p) => `${f1(p[1])},${f1(p[0])}`).join(";");
  const d = await getJson<Osrm>(`https://router.project-osrm.org/route/v1/driving/${path}?overview=false`, undefined, 15000);
  const r = d.routes?.[0];
  if (d.code !== "Ok" || !r) throw new Error("no route");
  // The public router runs slow on highways; same trim as the rest of the page.
  return { min: (r.duration / 60) * 0.85, mi: r.distance / MI };
}

/** Extra time and distance to go from `from` to `to` by way of `via`, against going straight there. */
export async function detour(from: LatLng, via: LatLng, to: LatLng): Promise<string> {
  try {
    const [direct, withStop, leg] = await Promise.all([drive([from, to]), drive([from, via, to]), drive([from, via])]);
    const extra = Math.max(0, withStop.min - direct.min);
    return `Detour adds about ${Math.round(extra)} min and ${Math.max(0, Math.round(withStop.mi - direct.mi))} mi of driving (not counting time spent there). It is ${Math.round(leg.min)} min / ${Math.round(leg.mi)} mi from the starting point to the stop. Direct drive without it: ${Math.round(direct.min)} min.`;
  } catch (e) {
    return `Could not route that detour (${(e as Error).message}). Estimate from distance instead and say it is an estimate.`;
  }
}

/* ---------- fuel ---------- */

/** Rough position along the whole trip in road miles from home, from the nearest point on the planned route. */
export function routeMile(pos: LatLng): { mile: number; offMi: number } {
  let before = 0;
  let best = { mile: 0, offMi: Infinity };
  for (const d of DAYS) {
    const line = DAY_LINE[d.id];
    let total = 0;
    const cum = [0];
    for (let i = 1; i < line.length; i++) cum.push((total += distanceM(line[i - 1], line[i])));
    line.forEach((p, i) => {
      const off = distanceM(pos, p) / MI;
      if (off < best.offMi) best = { mile: before + (total ? cum[i] / total : 0) * d.miles, offMi: off };
    });
    before += d.miles;
  }
  return best;
}

const STATE_OF: Record<string, string> = {
  home: "Michigan", kzoo: "Michigan", chicago: "Illinois", dubuque: "Iowa", waterloo: "Iowa", siouxcity: "Iowa", siouxfalls: "South Dakota", cornpalace: "South Dakota", dignity: "South Dakota", badlands: "South Dakota", wall: "South Dakota", rushmore: "South Dakota", rapidcity: "South Dakota",
  devils: "Wyoming", sheridan: "Wyoming", lbh: "Montana", billings: "Montana", bozeman: "Montana", butte: "Montana", missoula: "Montana", cda: "Idaho", spokane: "Washington", vantage: "Washington", ellensburg: "Washington", snofalls: "Washington", redmond: "Washington",
};
const ROUTE_STATES = ["Michigan", "Indiana", "Illinois", "Iowa", "South Dakota", "Wyoming", "Montana", "Idaho", "Washington"];

let gasCache: { at: number; data: Promise<{ asOf: string; price: Record<string, number> } | null> } | null = null;

/** AAA's daily state averages for regular. Not station prices: a guide to which side of a state line to fill on. */
function stateGasPrices() {
  if (gasCache && Date.now() - gasCache.at < 6 * 3600000) return gasCache.data;
  const data = fetch("https://gasprices.aaa.com/state-gas-price-averages/", { headers: { "User-Agent": "Mozilla/5.0 (trip companion; personal page)" }, signal: AbortSignal.timeout(12000) })
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
    .then((html) => {
      const price: Record<string, number> = {};
      for (const m of html.matchAll(/<tr[^>]*>\s*<td[^>]*>\s*<a[^>]*>\s*([A-Za-z .]+?)\s*<\/a>\s*<\/td>\s*<td[^>]*class="regular"[^>]*>\s*\$?([0-9.]+)/g)) price[m[1]] = Number(m[2]);
      const asOf = html.match(/Price as of\s*([0-9/]+)/)?.[1] ?? "today";
      return Object.keys(price).length ? { asOf, price } : null;
    })
    .catch(() => null);
  gasCache = { at: Date.now(), data };
  return data;
}

export type FuelStop = { id: string; title: string; place: string; pos: LatLng; baseId?: string };

/**
 * Where the tank stands and where to fill. Mileage is estimated from the planned route,
 * so it is a guide: the car's own range display wins when they disagree.
 */
export async function fuelPlan(opts: { pos: LatLng | null; lastFill: LatLng | null; ahead: FuelStop[]; rangeMi: number; milesSinceFill?: number }): Promise<string> {
  const here = opts.pos ?? opts.ahead[0]?.pos ?? null;
  if (!here) return "No position and no upcoming stop: cannot estimate fuel.";
  const cur = routeMile(here);
  const fillMile = opts.lastFill ? routeMile(opts.lastFill).mile : 0;
  const used = opts.milesSinceFill ?? Math.max(0, cur.mile - fillMile) * 1.06;
  // Cold weather, winter fuel, a loaded car and headwinds cut real range; plan on 85% of the book figure.
  const usable = Math.round(opts.rangeMi * 0.85);
  const left = Math.round(usable - used);
  const out: string[] = [
    `Estimated ${Math.round(used)} mi driven since the last fill${opts.milesSinceFill === undefined ? (opts.lastFill ? " (from the logged fill-up)" : " (assuming a full tank from home, no fill-up logged since)") : " (their figure)"}.`,
    `Planning range: ${usable} mi (85% of the ${opts.rangeMi} mi full-tank figure, for cold weather and a loaded car). About ${Math.max(0, left)} mi left by that estimate.`,
    left < 100 ? "That is under a quarter tank: fill at the next station, do not wait for a cheaper one." : left < usable / 2 ? "Under half a tank: fill at the next sensible stop, especially west of Sioux Falls where stations are far apart." : "Plenty for now.",
    "Upcoming planned stops (miles ahead, estimated range left on arrival):",
  ];
  let fillBy = "";
  for (const s of opts.ahead.slice(0, 12)) {
    const ahead = Math.round(Math.max(0, routeMile(s.pos).mile - cur.mile));
    const onArrival = left - ahead;
    const st = s.baseId ? STATE_OF[s.baseId] : undefined;
    out.push(`- ${s.title} (${s.place}${st && !s.place.includes(st) ? `, ${st}` : ""}): ${ahead} mi ahead, about ${onArrival} mi left${onArrival < 0 ? " — NOT reachable without filling first" : onArrival < 100 ? " — below a quarter tank" : ""}`);
    if (onArrival >= 100) fillBy = `${s.title} (${ahead} mi ahead)`;
  }
  out.push(fillBy ? `Latest planned stop they can reach with a quarter tank or more in reserve: ${fillBy}. Fill there or earlier.` : "None of the upcoming stops is reachable with a safe reserve: fill before leaving this area.");
  const gas = await stateGasPrices();
  if (gas) {
    const rows = ROUTE_STATES.filter((s) => gas.price[s]).map((s) => `${s} $${gas.price[s].toFixed(2)}`);
    out.push(`AAA state averages for regular, as of ${gas.asOf} (averages, not station prices): ${rows.join(", ")}. Use these to decide which side of a state line to fill on.`);
  } else out.push("State average prices could not be loaded.");
  out.push("For the cheapest station in a specific town, use web_search (station-level prices from GasBuddy, Costco, Sam's Club, Love's, Flying J pages). There is no live station-price feed here, so quote the price with how old it is.");
  return out.join("\n");
}
