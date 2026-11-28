import { startMonitoring } from "@/services/monitoring";
import { useMetricsStore } from "@/stores/metricsStore";
import { EmptyState } from "./EmptyState";

/**
 * Shown in place of live content when there is no data yet. Returns null once
 * the first tick has arrived.
 */
export function ConnectionNotice() {
  const status = useMetricsStore((s) => s.status);
  const error = useMetricsStore((s) => s.error);
  const hasTick = useMetricsStore((s) => s.tick !== null);
  if (hasTick) return null;

  if (status === "unavailable") {
    return (
      <EmptyState title="Monitoring backend not available">
        The interface is running outside the desktop app, so no system data can be read.
      </EmptyState>
    );
  }
  if (status === "error") {
    return (
      <EmptyState title="Unable to start monitoring">
        <p>{error?.message}</p>
        <button
          type="button"
          className="mt-3 rounded-md bg-accent px-3 py-1.5 text-sm text-accent-fg"
          onClick={() => void startMonitoring()}
        >
          Retry
        </button>
      </EmptyState>
    );
  }
  return <EmptyState title="Collecting first sample…" />;
}
