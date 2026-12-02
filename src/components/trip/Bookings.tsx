"use client";

import { useCallback, useEffect, useState } from "react";
import { mapsDirectionsUrl } from "@/lib/trip/geo";
import { retrySync } from "@/lib/trip/store";
import { Icon, LinkButton } from "./primitives";

/**
 * Hotel confirmations behind the trip passcode. The details come from /api/trip/bookings
 * (private Blob), then stay cached on this phone so they open at the front desk without signal.
 */

export type Booking = {
  id: string;
  stopIds: string[];
  night: string;
  city: string;
  hotel: string;
  address: string;
  phone?: string;
  checkIn: string;
  checkOut: string;
  room: string;
  via: string;
  codes: { label: string; value: string }[];
  paid: string;
  cancel: string;
  guest: string;
  atDesk: string[];
  email?: { label: string; account: string; subject: string; url: string };
  app: string[];
  manage?: { label: string; url: string };
  help?: string;
};

type Data = { updated?: string; bookings: Booking[]; notes?: string[] };

const PASS_KEY = "trip-wa-2026:pass";
const CACHE_KEY = "trip-wa-2026:bookings";

const read = <T,>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
};
const write = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* private mode */
  }
};

export default function Bookings({ open, focusStop, onClose }: { open: boolean; focusStop: string | null; onClose: () => void }) {
  const [pass, setPass] = useState("");
  const [draft, setDraft] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error" | "denied">("idle");
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    // Read the phone's saved passcode and last copy after mount (localStorage is client-only).
     
    setPass(read(PASS_KEY, ""));
    setData(read<Data | null>(CACHE_KEY, null));
  }, []);

  const load = useCallback(async (code: string) => {
    if (!code) return;
    setState("loading");
    try {
      const res = await fetch("/api/trip/bookings", { headers: { "x-trip-pass": code }, cache: "no-store" });
      if (res.status === 401) {
        write(PASS_KEY, "");
        setPass("");
        setState("denied");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const next = (await res.json()) as Data;
      write(CACHE_KEY, next);
      setData(next);
      setState("idle");
    } catch {
      setState("error");
    }
  }, []);

  useEffect(() => {
     
    if (open && pass) void load(pass);
  }, [open, pass, load]);

  useEffect(() => {
    if (!open || !focusStop || !data) return;
    const b = data.bookings.find((x) => x.stopIds.includes(focusStop));
    if (b) requestAnimationFrame(() => document.getElementById(`booking-${b.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, [open, focusStop, data]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const unlock = (e: React.FormEvent) => {
    e.preventDefault();
    const v = draft.trim();
    if (!v) return;
    write(PASS_KEY, v);
    setPass(v);
    setDraft("");
    retrySync();
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
      setTimeout(() => setCopied((c) => (c === value ? null : c)), 1500);
    } catch {
      /* clipboard blocked: the number is on screen anyway */
    }
  };

  const focusId = focusStop && data ? data.bookings.find((x) => x.stopIds.includes(focusStop))?.id : undefined;

  return (
    <section
      role="dialog"
      aria-label="Hotel bookings"
      aria-hidden={!open}
      inert={!open}
      data-state={open ? "open" : "closed"}
      className="trip-assistant fixed inset-0 z-(--z-assistant) flex flex-col bg-(--t-surface-1) pt-[env(safe-area-inset-top)] lg:top-0 lg:right-0 lg:bottom-0 lg:left-auto lg:w-[440px] lg:border-l lg:border-(--t-border)"
    >
      <header className="flex items-center gap-2 border-b border-(--t-border) px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="font-display text-[17px] leading-tight">Hotel bookings</p>
          <p className="truncate text-[12px] text-(--t-faint)">{data ? `4 nights · what to show at the desk${state === "loading" ? " · updating" : ""}` : "Locked with the trip passcode"}</p>
        </div>
        <button type="button" aria-label="Close bookings" onClick={onClose} className="grid size-11 place-items-center rounded-full text-(--t-muted) transition-colors duration-(--m-control) hover:bg-(--t-surface-2) hover:text-(--t-ink)">
          <Icon name="close" size={20} />
        </button>
      </header>

      <div className="trip-scroll min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-[max(24px,env(safe-area-inset-bottom))]">
        {!pass ? (
          <form onSubmit={unlock} className="rounded-2xl border border-(--t-border) bg-(--t-surface-2) p-4">
            <p className="flex items-center gap-2 text-[15px] text-(--t-ink)">
              <Icon name="lock" /> Passcode
            </p>
            <p className="mt-1 text-[13px] text-(--t-muted)">
              {state === "denied" ? "That passcode was not accepted. Enter it again." : "Confirmation numbers and PINs are private. Enter the trip passcode once on this phone."}
            </p>
            <input
              type="password"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              autoComplete="off"
              aria-label="Trip passcode"
              className="mt-3 h-12 w-full rounded-xl border border-(--t-border-strong) bg-(--t-surface-1) px-3 text-[16px] text-(--t-ink) outline-none! focus-visible:border-(--t-accent)"
            />
            <button type="submit" disabled={!draft.trim()} className="mt-3 min-h-12 w-full rounded-xl bg-(--t-accent) text-[15px] font-medium text-(--t-accent-ink) transition-opacity duration-(--m-control) disabled:opacity-50">
              Unlock
            </button>
          </form>
        ) : null}

        {pass && !data && state === "loading" ? (
          <p className="flex items-center gap-2 py-6 text-[14px] text-(--t-muted)">
            <Icon name="spinner" /> Loading bookings
          </p>
        ) : null}
        {state === "error" ? (
          <p className="mb-3 rounded-xl border border-(--t-warn)/40 bg-(--t-warn)/10 px-3 py-2 text-[13px] text-(--t-warn)">
            {data ? "No connection. Showing the copy saved on this phone." : "Could not load the bookings. Try again when you have signal."}
          </p>
        ) : null}

        {data ? (
          <>
            <ol className="space-y-4">
              {data.bookings.map((b) => (
                <li
                  key={b.id}
                  id={`booking-${b.id}`}
                  className={`scroll-mt-3 rounded-2xl border bg-(--t-surface-2) p-4 ${b.id === focusId ? "border-(--t-accent)" : "border-(--t-border)"}`}
                >
                  <p className="text-[12px] font-medium tracking-wide text-(--t-accent) uppercase">
                    {b.night} · {b.city}
                  </p>
                  <p className="mt-0.5 text-[16px] leading-snug text-(--t-ink)">{b.hotel}</p>
                  <p className="mt-0.5 text-[12px] text-(--t-faint)">
                    {b.room} · booked on {b.via}
                  </p>

                  <dl className="mt-3 space-y-2">
                    {b.codes.map((c) => (
                      <div key={c.value} className="flex items-center gap-3 rounded-xl border border-(--t-border-strong) bg-(--t-surface-1) px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <dt className="text-[11px] text-(--t-faint)">{c.label}</dt>
                          <dd className="font-mono text-[20px] tracking-wider text-(--t-ink) tabular-nums">{c.value}</dd>
                        </div>
                        <button
                          type="button"
                          onClick={() => void copy(c.value)}
                          aria-label={`Copy ${c.label}`}
                          className="min-h-10 shrink-0 rounded-lg border border-(--t-border-strong) px-3 text-[12px] text-(--t-muted) transition-colors duration-(--m-control) hover:text-(--t-ink)"
                        >
                          {copied === c.value ? "Copied" : "Copy"}
                        </button>
                      </div>
                    ))}
                  </dl>

                  <dl className="mt-3 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
                    <dt className="text-(--t-faint)">Guest</dt>
                    <dd className="text-(--t-ink)">{b.guest}</dd>
                    <dt className="text-(--t-faint)">Check-in</dt>
                    <dd className="text-(--t-ink)">{b.checkIn}</dd>
                    <dt className="text-(--t-faint)">Check-out</dt>
                    <dd className="text-(--t-ink)">{b.checkOut}</dd>
                    <dt className="text-(--t-faint)">Paid</dt>
                    <dd className="text-(--t-muted)">{b.paid}</dd>
                    <dt className="text-(--t-faint)">Cancel</dt>
                    <dd className="text-(--t-muted)">{b.cancel}</dd>
                    <dt className="text-(--t-faint)">Address</dt>
                    <dd className="text-(--t-muted)">{b.address}</dd>
                  </dl>

                  <div className="mt-3">
                    <p className="text-[12px] font-medium text-(--t-ink)">Show at the front desk</p>
                    <ul className="mt-1 space-y-1 text-[13px] leading-snug text-(--t-muted)">
                      {b.atDesk.map((t) => (
                        <li key={t} className="flex gap-2">
                          <span className="mt-[7px] size-1 shrink-0 rounded-full bg-(--t-faint)" />
                          {t}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-3">
                    <p className="text-[12px] font-medium text-(--t-ink)">Find it in the app</p>
                    <ol className="mt-1 space-y-1 text-[13px] leading-snug text-(--t-muted)">
                      {b.app.map((t, i) => (
                        <li key={t} className="flex gap-2">
                          <span className="w-4 shrink-0 text-right text-(--t-faint) tabular-nums">{i + 1}.</span>
                          {t}
                        </li>
                      ))}
                    </ol>
                    {b.email ? (
                      <p className="mt-2 text-[12px] text-(--t-faint)">
                        Email: “{b.email.subject}” in {b.email.account}
                      </p>
                    ) : null}
                    {b.help ? <p className="mt-1 text-[12px] text-(--t-sand)">{b.help}</p> : null}
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    {b.email ? (
                      <LinkButton icon="chat" href={b.email.url} className="min-h-10 px-3 text-[13px]">
                        Confirmation email
                      </LinkButton>
                    ) : null}
                    {b.manage ? (
                      <LinkButton icon="check" href={b.manage.url} className="min-h-10 px-3 text-[13px]">
                        {b.manage.label}
                      </LinkButton>
                    ) : null}
                    <LinkButton icon="nav" href={mapsDirectionsUrl(`${b.hotel}, ${b.address}`)} className="min-h-10 px-3 text-[13px]">
                      Navigate
                    </LinkButton>
                    {b.phone ? (
                      <a href={`tel:${b.phone.replace(/[^\d+]/g, "")}`} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-(--t-border-strong) px-3 text-[13px] text-(--t-ink)">
                        Call {b.phone}
                      </a>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
            {data.notes?.length ? (
              <ul className="mt-4 space-y-1.5 text-[12px] leading-snug text-(--t-faint)">
                {data.notes.map((n) => (
                  <li key={n} className="flex gap-2">
                    <Icon name="alert" size={14} className="mt-px" />
                    {n}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
