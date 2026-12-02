"use client";

import { useState } from "react";
import { Icon } from "@/components/trip/primitives";

const PASS_KEY = "trip-wa-2026:pass";

export default function UnlockForm() {
  const [pass, setPass] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "wrong" | "error">("idle");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = pass.trim();
    if (!v) return;
    setState("busy");
    try {
      const res = await fetch("/api/trip/unlock", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pass: v }) });
      if (res.status === 401) return setState("wrong");
      if (!res.ok) return setState("error");
      try {
        // The assistant, bookings and shared edits read the same saved passcode.
        localStorage.setItem(PASS_KEY, JSON.stringify(v));
      } catch {
        /* private mode: those panels will ask again */
      }
      window.location.replace("/trip");
    } catch {
      setState("error");
    }
  };

  return (
    <main className="trip-root fixed inset-0 grid place-items-center overflow-y-auto px-4 py-[max(24px,env(safe-area-inset-top))]">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-(--t-border) bg-(--t-surface-1) p-5">
        <p className="flex items-center gap-2 font-display text-[20px] text-(--t-ink)">
          <Icon name="lock" size={20} /> Michigan to Redmond
        </p>
        <p className="mt-1 text-[14px] text-(--t-muted)">
          {state === "wrong" ? "That passcode was not accepted. Try again." : state === "error" ? "Could not check the passcode. Try again when you have signal." : "Enter the trip passcode. This phone stays unlocked for 60 days."}
        </p>
        <input
          type="password"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          autoComplete="current-password"
          autoFocus
          aria-label="Trip passcode"
          className="mt-4 h-12 w-full rounded-xl border border-(--t-border-strong) bg-(--t-surface-2) px-3 text-[16px] text-(--t-ink) outline-none! focus-visible:border-(--t-accent)"
        />
        <button
          type="submit"
          disabled={!pass.trim() || state === "busy"}
          className="mt-3 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-(--t-accent) text-[15px] font-medium text-(--t-accent-ink) transition-opacity duration-(--m-control) disabled:opacity-50"
        >
          {state === "busy" ? <Icon name="spinner" /> : null}
          Unlock
        </button>
      </form>
    </main>
  );
}
