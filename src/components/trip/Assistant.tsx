"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { DayId, LatLng } from "@/data/trip";
import type { Guidance } from "@/lib/trip/engine";
import { distanceM, fmtDay, fmtTime, zoneAbbr } from "@/lib/trip/geo";
import { applyEdits, getLastFill, getStops, retrySync, undoEdits, type Edit } from "@/lib/trip/store";
import { Icon } from "./primitives";

/**
 * The trip assistant: a chat sheet over the page. Each request carries the live
 * context (time, GPS, the current plan); the server runs Claude with weather,
 * road-sensor, places, detour and itinerary tools and streams the answer back.
 */

type Msg = { id: string; role: "user" | "assistant"; text: string; auto?: boolean; edits?: number; undone?: boolean; error?: boolean };

const K = { pass: "trip-wa-2026:pass", chat: "trip-wa-2026:chat", live: "trip-wa-2026:live", cost: "trip-wa-2026:cost" };
const CHIPS = ["How is the road ahead?", "Where should we take a break?", "Where should we eat next?", "Cheap, reliable hotel for tonight", "Where should we get gas?", "Anything worth seeing nearby?"];
const BRIEF_EVERY_MS = 30 * 60000;
const BRIEF_MIN_MOVE_M = 32000; // ~20 mi
const BRIEF_MAX_WAIT_MS = 75 * 60000;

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
const uid = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

function buildContext(now: number, pos: LatLng | null, day: DayId, g: Guidance) {
  const plan = new Map(g.plan.items.map((i) => [i.stop.id, i]));
  const itinerary = getStops().map((s) => {
    const start = new Date(s.start).getTime();
    const end = new Date(s.end).getTime();
    const item = plan.get(s.id);
    const status = item ? (item.status === "dropped" || item.status === "missed" ? `plan:${item.status}` : item.inProgress ? "now" : "later") : now >= end ? "done" : now >= start ? "now" : "later";
    const retimed = item && Math.abs(item.shiftMin) >= 5 && item.status !== "dropped" ? `, now expected ${fmtTime(item.start)}` : "";
    return {
      id: s.id,
      day: s.day,
      kind: s.kind,
      title: s.title,
      place: s.place.name,
      placeId: s.place.id,
      lat: s.place.pos[0],
      lng: s.place.pos[1],
      when: `${fmtDay(start)} ${fmtTime(start)} to ${fmtTime(end)} ${zoneAbbr(start)}${retimed}`,
      status,
    };
  });
  const changes = g.changes.map((c) => `${c.stop.title} ${c.status}${c.note ? ` (${c.note})` : ""}`).join("; ");
  return {
    now: `${fmtDay(now)} ${fmtTime(now)} ${zoneAbbr(now)} (${new Date(now).toISOString()})`,
    nowMs: now,
    pos,
    day,
    guidance: `[${g.pill}] ${g.headline}. ${g.detail}${changes ? ` Schedule adjustments: ${changes}.` : ""}`,
    nextId: g.nav?.id ?? g.target?.id ?? null,
    lastFill: getLastFill(),
    itinerary,
  };
}

function Rich({ text }: { text: string }) {
  const parts = text.split("\n");
  return (
    <>
      {parts.map((line, i) => {
        const bullet = /^\s*[-•]\s+/.test(line);
        const body = line.replace(/^\s*[-•]\s+/, "");
        const bits = body.split(/(https?:\/\/[^\s)]+)/g);
        const content = bits.map((b, j) =>
          /^https?:\/\//.test(b) ? (
            <a key={j} href={b} target="_blank" rel="noreferrer" className="break-all text-(--t-accent) underline underline-offset-2">
              {b.replace(/^https?:\/\/(www\.)?/, "").slice(0, 40)}
            </a>
          ) : (
            b
          ),
        );
        if (!line.trim()) return <span key={i} className="block h-2" />;
        return bullet ? (
          <span key={i} className="flex gap-2">
            <span className="mt-[9px] size-1 shrink-0 rounded-full bg-(--t-faint)" />
            <span className="min-w-0">{content}</span>
          </span>
        ) : (
          <span key={i} className="block">
            {content}
          </span>
        );
      })}
    </>
  );
}

export default function Assistant({ now, pos, day, g }: { now: number; pos: LatLng | null; day: DayId; g: Guidance }) {
  const [open, setOpen] = useState(false);
  const [pass, setPass] = useState<string>(() => read(K.pass, ""));
  const [passDraft, setPassDraft] = useState("");
  const [msgs, setMsgs] = useState<Msg[]>(() => read<Msg[]>(K.chat, []));
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [live, setLive] = useState<boolean>(() => read(K.live, false));
  const [cost, setCost] = useState<number>(() => read(K.cost, 0));
  const [unread, setUnread] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastBrief = useRef<{ t: number; pos: LatLng | null }>({ t: 0, pos: null });
  const latest = useRef({ now, pos, day, g, msgs, open, busy, pass });
  useEffect(() => {
    latest.current = { now, pos, day, g, msgs, open, busy, pass };
  });

  useEffect(() => write(K.chat, msgs.slice(-40)), [msgs]);
  useEffect(() => {
    const el = listRef.current;
    if (el && open) el.scrollTop = el.scrollHeight;
  }, [msgs, status, open]);

  const ask = useCallback(async (kind: "chat" | "briefing", text?: string) => {
    const cur = latest.current;
    if (cur.busy || !cur.pass) return;
    const replyId = uid();
    const history = cur.msgs.filter((m) => !m.error && m.text).slice(-10).map((m) => ({ role: m.role, text: m.text }));
    setBusy(true);
    setStatus(kind === "briefing" ? "Checking the road ahead" : "Thinking");
    setMsgs((all) => [...all, ...(kind === "chat" && text ? [{ id: uid(), role: "user" as const, text }] : []), { id: replyId, role: "assistant" as const, text: "", auto: kind === "briefing" }]);
    const patch = (fn: (m: Msg) => Msg) => setMsgs((all) => all.map((m) => (m.id === replyId ? fn(m) : m)));
    const fail = (message: string) => patch((m) => ({ ...m, text: m.text ? `${m.text}\n\n${message}` : message, error: !m.text }));
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await fetch("/api/trip/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-trip-pass": cur.pass },
        body: JSON.stringify({ kind, text, transcript: history, ctx: buildContext(cur.now, cur.pos, cur.day, cur.g) }),
        signal: ctrl.signal,
      });
      if (res.status === 401) {
        write(K.pass, "");
        setPass("");
        fail("That passcode was not accepted. Enter it again.");
        return;
      }
      if (!res.ok || !res.body) {
        const j = (await res.json().catch(() => null)) as { error?: string } | null;
        fail(j?.error ?? "The assistant is not reachable right now.");
        return;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line) as { t: string; d?: unknown; cost?: number };
          if (ev.t === "text") {
            setStatus("");
            patch((m) => ({ ...m, text: m.text + String(ev.d) }));
          } else if (ev.t === "status") setStatus(String(ev.d));
          else if (ev.t === "edits") {
            const list = ev.d as Edit[];
            applyEdits(list);
            patch((m) => ({ ...m, edits: (m.edits ?? 0) + list.length }));
          } else if (ev.t === "error") fail(String(ev.d));
          else if (ev.t === "done" && ev.cost) {
            setCost((c) => {
              const next = Number((c + (ev.cost ?? 0)).toFixed(4));
              write(K.cost, next);
              return next;
            });
          }
        }
      }
      if (!latest.current.open) setUnread(true);
    } catch (e) {
      if ((e as Error).name !== "AbortError") fail("Lost the connection. Try again when you have signal.");
    } finally {
      abortRef.current = null;
      setBusy(false);
      setStatus("");
      // Drop a reply that never got any text (cancelled before the first word).
      setMsgs((all) => all.filter((m) => m.id !== replyId || m.text));
    }
  }, []);

  // Live suggestions: a short briefing every so often while actually moving along the trip.
  useEffect(() => {
    if (!live || !pass || busy || g.phase !== "during" || !pos || document.visibilityState !== "visible") return;
    const last = lastBrief.current;
    const since = now - last.t;
    const moved = last.pos ? distanceM(last.pos, pos) : Infinity;
    if (last.t && (since < BRIEF_EVERY_MS || (moved < BRIEF_MIN_MOVE_M && since < BRIEF_MAX_WAIT_MS))) return;
    lastBrief.current = { t: now, pos };
    const id = window.setTimeout(() => void ask("briefing"), 0);
    return () => window.clearTimeout(id);
  }, [live, pass, busy, g.phase, pos, now, ask]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft("");
    void ask("chat", text);
  };

  const savePass = (e: FormEvent) => {
    e.preventDefault();
    const v = passDraft.trim();
    if (!v) return;
    write(K.pass, v);
    setPass(v);
    setPassDraft("");
    retrySync();
  };

  const undo = (m: Msg) => {
    undoEdits(m.edits ?? 0);
    setMsgs((all) => all.map((x) => (x.id === m.id ? { ...x, undone: true } : x)));
  };

  const lastEditMsgId = [...msgs].reverse().find((m) => m.edits && !m.undone)?.id;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          setUnread(false);
          window.setTimeout(() => inputRef.current?.focus(), 250);
        }}
        aria-label="Ask the trip assistant"
        className="fixed right-4 bottom-[max(16px,env(safe-area-inset-bottom))] z-(--z-sheet) inline-flex min-h-12 items-center gap-2 rounded-full bg-(--t-accent) px-5 text-[15px] font-medium text-(--t-accent-ink) shadow-xl transition-transform duration-(--m-control) ease-(--m-ease-in) active:scale-95 lg:right-6 lg:bottom-6"
      >
        <Icon name="chat" size={20} />
        Ask
        {unread ? <span className="size-2 rounded-full bg-(--t-warn)" aria-label="New suggestion" /> : null}
      </button>

      <section
        role="dialog"
        aria-label="Trip assistant"
        aria-hidden={!open}
        inert={!open}
        data-state={open ? "open" : "closed"}
        className="trip-assistant fixed inset-0 z-(--z-assistant) flex flex-col bg-(--t-surface-1) pt-[env(safe-area-inset-top)] lg:top-0 lg:right-0 lg:bottom-0 lg:left-auto lg:w-[440px] lg:border-l lg:border-(--t-border)"
      >
        <header className="flex items-center gap-2 border-b border-(--t-border) px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <p className="font-display text-[17px] leading-tight">Trip assistant</p>
            <p className="truncate text-[12px] text-(--t-faint)">{pos ? "Live location" : "No GPS, using schedule"} · ${cost.toFixed(2)} spent</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={live}
            onClick={() => {
              const next = !live;
              setLive(next);
              write(K.live, next);
            }}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-[background-color,color,border-color] duration-(--m-control) ${live ? "border-(--t-accent) bg-(--t-accent)/15 text-(--t-accent)" : "border-(--t-border-strong) text-(--t-muted)"}`}
          >
            <Icon name="spark" size={14} />
            Live tips {live ? "on" : "off"}
          </button>
          <button type="button" aria-label="Close assistant" onClick={() => setOpen(false)} className="grid size-11 place-items-center rounded-full text-(--t-muted) transition-colors duration-(--m-control) hover:bg-(--t-surface-2) hover:text-(--t-ink)">
            <Icon name="close" size={20} />
          </button>
        </header>

        {!pass ? (
          <form onSubmit={savePass} className="m-4 rounded-2xl border border-(--t-border) bg-(--t-surface-2) p-4">
            <p className="flex items-center gap-2 text-[15px] text-(--t-ink)">
              <Icon name="lock" /> Passcode
            </p>
            <p className="mt-1 text-[13px] text-(--t-muted)">The assistant runs on paid credit, so it is locked. Enter the trip passcode once on this phone.</p>
            <input
              type="password"
              value={passDraft}
              onChange={(e) => setPassDraft(e.target.value)}
              autoComplete="off"
              aria-label="Trip passcode"
              className="mt-3 h-12 w-full rounded-xl border border-(--t-border-strong) bg-(--t-surface-1) px-3 text-[16px] text-(--t-ink) outline-none! focus-visible:border-(--t-accent)"
            />
            <button type="submit" disabled={!passDraft.trim()} className="mt-3 min-h-12 w-full rounded-xl bg-(--t-accent) text-[15px] font-medium text-(--t-accent-ink) transition-opacity duration-(--m-control) disabled:opacity-50">
              Unlock
            </button>
          </form>
        ) : null}

        <div ref={listRef} className="trip-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {msgs.length === 0 && pass ? (
            <div className="flex min-h-full flex-col justify-end gap-2 pb-1">
              <p className="pb-2 text-[14px] leading-snug text-(--t-muted)">Ask about the road, weather, food, hotels or what to see. I can also change the itinerary for you.</p>
              {CHIPS.map((c) => (
                <button key={c} type="button" disabled={busy} onClick={() => void ask("chat", c)} className="flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border border-(--t-border) bg-(--t-surface-2) px-4 text-left text-[15px] text-(--t-ink) transition-colors duration-(--m-control) hover:border-(--t-border-strong) active:bg-(--t-surface-3) disabled:opacity-50">
                  {c}
                  <Icon name="chevron" className="text-(--t-faint)" />
                </button>
              ))}
            </div>
          ) : null}
          {msgs.map((m) =>
            m.role === "user" ? (
              <p key={m.id} className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-(--t-accent)/15 px-3.5 py-2 text-[15px] leading-snug text-(--t-ink)">
                {m.text}
              </p>
            ) : (
              <div key={m.id} className={`max-w-[92%] rounded-2xl rounded-bl-md border px-3.5 py-2.5 text-[15px] leading-snug ${m.error ? "border-(--t-neg)/40 text-(--t-neg)" : "border-(--t-border) bg-(--t-surface-2) text-(--t-ink)"}`}>
                {m.auto ? <p className="mb-1 flex items-center gap-1.5 text-[11px] font-medium tracking-[0.12em] text-(--t-accent) uppercase"><Icon name="spark" size={14} /> Live tip</p> : null}
                {m.text ? <Rich text={m.text} /> : <span className="trip-skeleton inline-block h-4 w-24" />}
                {m.edits ? (
                  <p className="mt-2 flex items-center gap-2 border-t border-(--t-border) pt-2 text-[12px] text-(--t-muted)">
                    <Icon name="check" size={14} className="text-(--t-pos)" />
                    {m.undone ? "Change undone" : "Saved to the trip"}
                    {!m.undone && m.id === lastEditMsgId ? (
                      <button type="button" onClick={() => undo(m)} className="ml-auto inline-flex min-h-9 items-center gap-1 rounded-full border border-(--t-border-strong) px-3 text-(--t-ink)">
                        <Icon name="undo" size={14} /> Undo
                      </button>
                    ) : null}
                  </p>
                ) : null}
              </div>
            ),
          )}
          {busy && status ? (
            <p className="flex items-center gap-2 text-[13px] text-(--t-faint)" aria-live="polite">
              <Icon name="spinner" size={14} /> {status}…
            </p>
          ) : null}
        </div>

        {pass ? (
          <div className="border-t border-(--t-border) px-4 pt-2.5 pb-[max(12px,env(safe-area-inset-bottom))]">
            <div className={`trip-noscrollbar -mx-4 gap-1.5 overflow-x-auto px-4 pb-2.5 ${msgs.length ? "flex" : "hidden"}`}>
              {CHIPS.map((c) => (
                <button key={c} type="button" disabled={busy} onClick={() => void ask("chat", c)} className="min-h-10 shrink-0 rounded-full border border-(--t-border-strong) px-3.5 text-[13px] whitespace-nowrap text-(--t-muted) transition-colors duration-(--m-control) hover:text-(--t-ink) disabled:opacity-50">
                  {c}
                </button>
              ))}
            </div>
            <form onSubmit={submit} className="flex gap-2">
              <input
                ref={inputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Ask anything about the trip"
                aria-label="Message the trip assistant"
                maxLength={2000}
                enterKeyHint="send"
                className="h-12 min-w-0 flex-1 rounded-xl border border-(--t-border-strong) bg-(--t-surface-2) px-3.5 text-[16px] text-(--t-ink) outline-none! placeholder:text-(--t-faint) focus-visible:border-(--t-accent)"
              />
              {busy ? (
                <button type="button" onClick={() => abortRef.current?.abort()} aria-label="Stop" className="grid size-12 shrink-0 place-items-center rounded-xl border border-(--t-border-strong) text-(--t-ink)">
                  <Icon name="close" size={20} />
                </button>
              ) : (
                <button type="submit" disabled={!draft.trim()} aria-label="Send" className="grid size-12 shrink-0 place-items-center rounded-xl bg-(--t-accent) text-(--t-accent-ink) transition-opacity duration-(--m-control) disabled:opacity-50">
                  <Icon name="send" size={20} />
                </button>
              )}
            </form>
          </div>
        ) : null}
      </section>
    </>
  );
}
