import { create } from "zustand";
import type { AlertEvent } from "@/types";

const MAX_EVENTS = 100;

function alertKey(e: AlertEvent): string {
  return `${e.ruleId}\0${e.timestampMs}\0${e.message}\0${e.pid ?? ""}`;
}

interface AlertState {
  /** Fired alerts, newest first. */
  events: AlertEvent[];
  /** Appends unseen events (newest first among the batch). Returns those that were new. */
  add: (events: readonly AlertEvent[]) => AlertEvent[];
  replace: (events: readonly AlertEvent[]) => void;
}

export const useAlertStore = create<AlertState>((set, get) => ({
  events: [],
  add: (events) => {
    const seen = new Set(get().events.map(alertKey));
    const fresh: AlertEvent[] = [];
    for (const event of [...events].reverse()) {
      const key = alertKey(event);
      if (seen.has(key)) continue;
      seen.add(key);
      fresh.push(event);
    }
    if (fresh.length > 0) {
      set((s) => ({ events: [...fresh, ...s.events].slice(0, MAX_EVENTS) }));
    }
    return fresh;
  },
  replace: (events) => set({ events: [...events].reverse().slice(0, MAX_EVENTS) }),
}));
