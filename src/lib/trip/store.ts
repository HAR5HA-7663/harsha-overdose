import { useSyncExternalStore } from "react";
import { PLACES, STOPS, type DayId, type LatLng, type Place, type Stop, type StopKind } from "@/data/trip";
import { distanceM, estimateDriveMin } from "./geo";

/**
 * The live itinerary: the planned stops plus whatever was changed on the road
 * (by hand or by the assistant). Changes are a list of edits replayed over the plan,
 * so the written plan itself never mutates. The list is cached on the phone and,
 * once the passcode is entered, shared through /api/trip/edits so every phone sees it.
 */

export type AddEdit = {
  op: "add";
  id: string;
  day: DayId;
  /** The new stop goes right after this one. */
  afterId: string;
  kind: StopKind;
  title: string;
  placeName: string;
  pos: LatLng;
  nav: string;
  minutes: number;
  priority: "must" | "nice" | "optional";
  todo: string[];
  tips?: string[];
};

export type UpdateEdit = {
  op: "update";
  id: string;
  title?: string;
  minutes?: number;
  todo?: string[];
  tips?: string[];
  booked?: string;
  /** Re-point the stop (a booked hotel replaces the town-centre placeholder). */
  place?: { name: string; pos: LatLng; nav: string };
};

export type RemoveEdit = { op: "remove"; id: string };

/** A fill-up, logged so the fuel estimate knows where the tank was last full. */
export type FuelEdit = { op: "fuel"; id: string; pos: LatLng; at: number };

export type Edit = AddEdit | UpdateEdit | RemoveEdit | FuelEdit;

const KEY = "trip-wa-2026:edits";
const MIN = 60000;
const ms = (iso: string) => new Date(iso).getTime();
const iso = (t: number) => new Date(t).toISOString();

type Snapshot = { stops: Stop[]; places: Place[]; edits: Edit[]; version: number };

let edits: Edit[] | null = null;
let snap: Snapshot = { stops: STOPS, places: PLACES, edits: [], version: 0 };
const listeners = new Set<() => void>();

function load(): Edit[] {
  if (edits) return edits;
  edits = [];
  if (typeof window === "undefined") return edits;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as Edit[];
    if (Array.isArray(raw)) edits = raw;
  } catch {
    edits = [];
  }
  snap = build(edits, snap.version + 1);
  return edits;
}

function build(list: Edit[], version: number): Snapshot {
  let stops = STOPS.map((s) => ({ ...s }));
  for (const e of list) {
    if (e.op === "fuel") continue;
    if (e.op === "remove") {
      stops = stops.filter((s) => s.id !== e.id);
    } else if (e.op === "update") {
      stops = stops.map((s) => {
        if (s.id !== e.id) return s;
        const next: Stop = { ...s };
        if (e.title) next.title = e.title;
        if (e.todo) next.todo = e.todo;
        if (e.tips) next.tips = e.tips;
        if (e.booked !== undefined) next.booked = e.booked || undefined;
        if (e.place) next.place = { id: `x-${s.id}`, name: e.place.name, pos: e.place.pos, radius: 400, nav: e.place.nav };
        if (e.minutes && !s.flex?.open) {
          next.end = iso(ms(s.start) + e.minutes * MIN);
          if (next.flex) next.flex = { ...next.flex, min: Math.min(next.flex.min, e.minutes) };
        }
        return next;
      });
    } else {
      const at = stops.findIndex((s) => s.id === e.afterId);
      if (at < 0 || stops.some((s) => s.id === e.id)) continue;
      const prev = stops[at];
      const place: Place = { id: `x-${e.id}`, name: e.placeName, pos: e.pos, radius: 500, nav: e.nav };
      const d = distanceM(prev.place.pos, e.pos);
      const start = ms(prev.flex?.open ? prev.start : prev.end) + (d <= prev.place.radius ? 0 : estimateDriveMin(d)) * MIN;
      const stop: Stop = {
        id: e.id,
        day: e.day,
        kind: e.kind,
        title: e.title,
        place,
        start: iso(start),
        end: iso(start + e.minutes * MIN),
        flex: { min: Math.min(e.minutes, Math.max(10, Math.round(e.minutes / 2))), priority: e.priority },
        todo: e.todo,
        tips: e.tips,
      };
      stops.splice(at + 1, 0, stop);
    }
  }
  // A drive leads to the stop after it. When an edit removes or adds stops, point each
  // drive at whatever now follows it, so its target, ETA and Navigate button stay right.
  if (list.length) {
    // Removing a stop leaves two drives back to back: keep only the second.
    stops = stops.filter((s, i) => !(s.kind === "drive" && stops[i + 1]?.kind === "drive" && stops[i + 1].day === s.day));
    stops = stops.map((s, i) => {
      if (s.kind !== "drive") return s;
      const next = stops.slice(i + 1).find((x) => x.kind !== "drive");
      return next && next.day === s.day && next.place.id !== s.place.id ? { ...s, place: next.place } : s;
    });
  }
  const seen = new Set<string>();
  const places: Place[] = [];
  for (const p of [...PLACES, ...stops.map((s) => s.place)]) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    places.push(p);
  }
  return { stops, places, edits: list, version };
}

function commit(next: Edit[]) {
  edits = next;
  snap = build(next, snap.version + 1);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* private mode: keep it in memory */
  }
  listeners.forEach((l) => l());
}

export function getStops(): Stop[] {
  load();
  return snap.stops;
}

export function getPlaces(): Place[] {
  load();
  return snap.places;
}

/** Where and when the tank was last filled, or null if not since leaving home full. */
export function getLastFill(): { pos: LatLng; at: number } | null {
  const f = load().filter((e): e is FuelEdit => e.op === "fuel").at(-1);
  return f ? { pos: f.pos, at: f.at } : null;
}

export function getEdits(): Edit[] {
  return load();
}

/* ---------- sharing between phones ---------- */

const PASS_KEY = "trip-wa-2026:pass";
let syncOff = false; // the server has no shared store, or the passcode is wrong: stay local
let syncing: Promise<void> | null = null;

function passcode(): string {
  try {
    return (JSON.parse(localStorage.getItem(PASS_KEY) ?? '""') as string) || "";
  } catch {
    return "";
  }
}

/** Changes made here that the shared store has not confirmed yet (no signal, say). */
const PENDING_KEY = "trip-wa-2026:edits-pending";
function pending(): Edit[] {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING_KEY) ?? "[]") as Edit[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function setPending(list: Edit[]) {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(list));
  } catch {
    /* private mode */
  }
}

/** Talk to the shared store. Whatever it answers becomes the truth on this phone. */
async function share(body?: { append?: Edit[]; undo?: number; reset?: boolean }) {
  const pass = typeof window === "undefined" ? "" : passcode();
  if (!pass || syncOff) return;
  // Anything still waiting from an earlier failed send goes first.
  const waiting = pending();
  if (waiting.length && !body?.reset) body = { ...body, append: waiting };
  try {
    const res = await fetch("/api/trip/edits", {
      method: body ? "POST" : "GET",
      headers: { "x-trip-pass": pass, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    if (res.status === 503 || res.status === 401) {
      syncOff = true;
      return;
    }
    if (!res.ok) return;
    if (waiting.length) setPending(pending().filter((e) => !waiting.includes(e) && !waiting.some((w) => JSON.stringify(w) === JSON.stringify(e))));
    const data = (await res.json()) as { edits?: Edit[] };
    if (Array.isArray(data.edits) && JSON.stringify(data.edits) !== JSON.stringify(load())) commit(data.edits);
  } catch {
    /* offline: the change stays on this phone and is sent on the next sync */
  }
}

/** Pull the shared edits (on open, when the page comes back, every so often). */
export function syncEdits(): Promise<void> {
  if (!syncing) syncing = share().finally(() => (syncing = null));
  return syncing;
}

/** Call after the passcode is entered or changed, so sharing is tried again. */
export function retrySync() {
  syncOff = false;
  void syncEdits();
}

export function applyEdits(list: Edit[]) {
  if (!list.length) return;
  commit([...load(), ...list]);
  setPending([...pending(), ...list]);
  void share();
}

export function undoEdits(count = 1) {
  const cur = load();
  if (!cur.length || count < 1) return;
  commit(cur.slice(0, Math.max(0, cur.length - count)));
  void share({ undo: count });
}

export function resetEdits() {
  commit([]);
  setPending([]);
  void share({ reset: true });
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

if (typeof window !== "undefined") {
  void syncEdits();
  window.setInterval(() => document.visibilityState === "visible" && void syncEdits(), 45000);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void syncEdits());
}

/** Re-render when the itinerary changes. Returns a version number to key memos on. */
export function useItinerary(): number {
  return useSyncExternalStore(
    subscribe,
    () => {
      load();
      return snap.version;
    },
    () => 0,
  );
}
