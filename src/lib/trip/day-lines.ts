"use client";

import { useEffect, useMemo, useState } from "react";
import routes from "@/data/trip-routes.json";
import { DAYS, STOPS, type DayId, type LatLng, type Stop } from "@/data/trip";

/**
 * The road line for each day. The generated line is used while a day's stops are
 * as planned; once the itinerary is edited (by hand or by the assistant), the line
 * is re-routed through the edited stops so the map follows the new plan.
 */

const PLANNED = routes as unknown as Record<DayId, LatLng[]>;
const CACHE_KEY = "trip-wa-2026:day-lines";

const waypoints = (stops: Stop[], day: DayId): LatLng[] => {
  const pts: LatLng[] = [];
  for (const s of stops) {
    if (s.day !== day || s.kind === "drive") continue;
    const last = pts.at(-1);
    if (last && last[0] === s.place.pos[0] && last[1] === s.place.pos[1]) continue;
    pts.push(s.place.pos);
  }
  return pts;
};

const keyOf = (pts: LatLng[]) => pts.map((p) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`).join(";");

const PLANNED_KEY = Object.fromEntries(DAYS.map((d) => [d.id, keyOf(waypoints(STOPS, d.id))])) as Record<DayId, string>;

function readCache(): Record<string, LatLng[]> {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}") as Record<string, LatLng[]>;
  } catch {
    return {};
  }
}

function writeCache(c: Record<string, LatLng[]>) {
  try {
    // Keep only a handful of recent lines: each is a few kB.
    const keys = Object.keys(c);
    const trimmed = Object.fromEntries(keys.slice(-12).map((k) => [k, c[k]]));
    localStorage.setItem(CACHE_KEY, JSON.stringify(trimmed));
  } catch {
    /* private mode */
  }
}

const inflight = new Map<string, Promise<LatLng[] | null>>();

function fetchLine(pts: LatLng[]): Promise<LatLng[] | null> {
  const key = keyOf(pts);
  let p = inflight.get(key);
  if (!p) {
    const path = pts.map(([lat, lng]) => `${lng.toFixed(5)},${lat.toFixed(5)}`).join(";");
    p = fetch(`https://router.project-osrm.org/route/v1/driving/${path}?overview=simplified&geometries=geojson`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { routes?: { geometry: { coordinates: [number, number][] } }[] }) => {
        const c = d.routes?.[0]?.geometry.coordinates;
        return c?.length ? c.map(([lng, lat]) => [Number(lat.toFixed(5)), Number(lng.toFixed(5))] as LatLng) : null;
      })
      .catch(() => null)
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

/** Road lines for every day, following the live itinerary. `stops` is the edited stop list. */
export function useDayLines(stops: Stop[]): Record<DayId, LatLng[]> {
  const want = useMemo(() => {
    const out: { day: DayId; key: string; pts: LatLng[] }[] = [];
    for (const d of DAYS) {
      const pts = waypoints(stops, d.id);
      const key = keyOf(pts);
      if (pts.length >= 2 && key !== PLANNED_KEY[d.id]) out.push({ day: d.id, key, pts });
    }
    return out;
  }, [stops]);

  const [lines, setLines] = useState<Record<string, LatLng[]>>({});

  useEffect(() => {
    if (!want.length) return;
    let alive = true;
    const cache = readCache();
    const hit = Object.fromEntries(want.filter((w) => cache[w.key]).map((w) => [w.key, cache[w.key]]));
    if (Object.keys(hit).length) queueMicrotask(() => alive && setLines((l) => ({ ...l, ...hit })));
    for (const w of want) {
      if (cache[w.key]) continue;
      void fetchLine(w.pts).then((line) => {
        if (!line || !alive) return;
        writeCache({ ...readCache(), [w.key]: line });
        setLines((l) => ({ ...l, [w.key]: line }));
      });
    }
    return () => {
      alive = false;
    };
  }, [want]);

  return useMemo(() => {
    const out = { ...PLANNED };
    for (const w of want) {
      const line = lines[w.key];
      // Until the new road line arrives, a straight path through the stops beats the old route.
      out[w.day] = line ?? w.pts;
    }
    return out;
  }, [want, lines]);
}
