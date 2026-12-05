import { DAYS, type DayId, type LatLng, type Stop } from "@/data/trip";
import { distanceM } from "./geo";

/**
 * Progress along the trip from a real position, not the clock: which stops are
 * behind them, which are ahead, and roughly how far. Used by the family view,
 * which should show where they are, not where the schedule says they should be.
 */

type Track = { day: DayId; pts: LatLng[]; cum: number[] }[];

export function buildTrack(lines: Record<DayId, LatLng[]>): Track {
  let run = 0;
  return DAYS.map((d) => {
    const pts = lines[d.id] ?? [];
    const cum: number[] = [];
    pts.forEach((p, i) => {
      if (i) run += distanceM(pts[i - 1], p);
      cum.push(run);
    });
    return { day: d.id, pts, cum };
  });
}

/** Metres from the trip start to the point of `days`' lines nearest `pos`, and how far off the line it is. */
export function alongM(track: Track, pos: LatLng, days?: DayId[]): { m: number; offM: number } {
  let best = { m: 0, offM: Infinity };
  for (const t of track) {
    if (days && !days.includes(t.day)) continue;
    t.pts.forEach((p, i) => {
      const off = distanceM(pos, p);
      if (off < best.offM) best = { m: t.cum[i], offM: off };
    });
  }
  return best;
}

export type Progress = {
  /** Metres along the trip. */
  m: number;
  offM: number;
  /** Stop ids they have passed. */
  passed: Set<string>;
  ahead: { stop: Stop; miles: number; etaMin: number }[];
};

const MI = 1609.34;
// Loaded car in winter with stops for gas: a fair planning average for the family's estimate.
const MPH = 58;

/** Where they are along the trip from a position. `dayHint` is the day the clock says it is. */
export function progressFrom(track: Track, stops: Stop[], pos: LatLng, dayHint: DayId): Progress {
  const di = DAYS.findIndex((d) => d.id === dayHint);
  const near = DAYS.slice(Math.max(0, di - 1), di + 2).map((d) => d.id);
  const here = alongM(track, pos, near);
  const passed = new Set<string>();
  const ahead: Progress["ahead"] = [];
  for (const s of stops) {
    const at = alongM(track, s.place.pos, [s.day]).m;
    const atStop = distanceM(pos, s.place.pos) <= Math.max(s.place.radius, 1500);
    if (!atStop && at <= here.m + 800) passed.add(s.id);
    else if (s.kind !== "drive" && ahead.at(-1)?.stop.place.id !== s.place.id) {
      const miles = Math.max(0, (at - here.m) / MI) * 1.03;
      ahead.push({ stop: s, miles, etaMin: (miles / MPH) * 60 });
    }
  }
  return { m: here.m, offM: here.offM, passed, ahead };
}
