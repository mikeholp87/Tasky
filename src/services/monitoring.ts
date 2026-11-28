/**
 * Monitoring lifecycle and controls. Keeps backend coordination out of React
 * components: components call these functions and read the stores.
 */
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useActivityStore } from "@/stores/activityStore";
import { useAlertStore } from "@/stores/alertStore";
import { useMetricsStore } from "@/stores/metricsStore";
import { mockProcesses } from "@/features/processes/mock";
import { usePerfStore } from "@/stores/perfStore";
import { toast } from "@/stores/toastStore";
import type { MetricsTick, MonitoringState } from "@/types";
import { backend, isBackendAvailable, toAppError } from "./ipc";
import { loadSettings } from "./settings";

/** Seconds of history fetched at startup (the longest chart range). */
const BACKFILL_SECONDS = 3_600;

const WINDOW_VISIBLE_EVENT = "window://visible";
const MONITORING_STATE_EVENT = "monitoring://state";

let started = false;
let watching = false;
const unlisteners: UnlistenFn[] = [];

/**
 * Connects to the engine once per page load. Safe to call repeatedly: a
 * failure before the subscription allows a retry; after it, the stream is
 * live and a retry would subscribe twice, so later failures are only reported.
 */
export async function startMonitoring(): Promise<void> {
  if (started) return;
  started = true;
  const store = useMetricsStore.getState();

  if (!isBackendAvailable()) {
    store.setStatus("unavailable");
    return;
  }

  try {
    await loadSettings();
    const [info, state] = await Promise.all([
      backend.getStaticInfo(),
      backend.getMonitoringState(),
    ]);
    store.setStaticInfo(info);
    store.setMonitoring(state);

    const latest = await backend.subscribeMetrics(onTick);
    if (latest) store.ingestTick(latest);
  } catch (error) {
    started = false;
    store.setStatus("error", toAppError(error));
    return;
  }

  watchVisibility();
  // Backfill after subscribing so no tick falls into a gap.
  try {
    store.backfillHistory(await backend.getHistory(BACKFILL_SECONDS));
  } catch (error) {
    report("Could not load earlier history", error);
  }
  try {
    useAlertStore.getState().replace(await backend.getRecentAlerts());
  } catch (error) {
    report("Could not load recent alerts", error);
  }
  backfillActivity();
}

function report(what: string, error: unknown): void {
  const store = useMetricsStore.getState();
  const appError = toAppError(error);
  store.setStatus(store.status, appError);
  toast.error(`${what}: ${appError.message}`);
}

function onTick(incoming: MetricsTick): void {
  const start = performance.now();
  const tick = withMockProcesses(incoming);
  useMetricsStore.getState().ingestTick(tick);
  const ingested = performance.now();
  requestAnimationFrame(() =>
    usePerfStore.getState().record(ingested - start, performance.now() - start),
  );
  if (tick.alerts.length > 0) {
    const added = useAlertStore.getState().add(tick.alerts);
    for (const alert of added) toast.info(`${alert.ruleName}: ${alert.message}`);
  }
  if (tick.activity.length > 0) useActivityStore.getState().add(tick.activity);
}

/** Fetches timeline events missed while the window was hidden (or before subscribing). */
function backfillActivity(): void {
  void backend
    .getActivity(useActivityStore.getState().lastSeq)
    .then((events) => useActivityStore.getState().add(events))
    .catch(() => {});
}

/** Development-only stress test: swap in N deterministic mock processes. */
function withMockProcesses(tick: MetricsTick): MetricsTick {
  if (!import.meta.env.DEV) return tick;
  const count = usePerfStore.getState().mockProcessCount;
  if (count <= 0) return tick;
  const rows = mockProcesses(count, Math.floor(tick.timestampMs / 1000), tick.seq);
  return { ...tick, processes: rows };
}

/**
 * While the window is hidden the backend stops streaming to it; when it
 * becomes visible again, re-attach the channel (in case a deliver failed
 * while the webview was suspended) and fill the gap from history.
 */
function watchVisibility(): void {
  if (watching) return;
  watching = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    void catchUpAfterShow();
  });
  // Backend focus/resize path covers Wayland cases where document visibility
  // never flips. Failures here leave the document listener as the fallback.
  void listen(WINDOW_VISIBLE_EVENT, () => {
    void catchUpAfterShow();
  }).then(
    (unlisten) => unlisteners.push(unlisten),
    () => {},
  );
  void listen<MonitoringState>(MONITORING_STATE_EVENT, (e) => {
    useMetricsStore.getState().setMonitoring(e.payload);
  }).then(
    (unlisten) => unlisteners.push(unlisten),
    () => {},
  );
}

async function catchUpAfterShow(): Promise<void> {
  try {
    // Replaces the sink keyed by webview label; safe to call again.
    const latest = await backend.subscribeMetrics(onTick);
    if (latest) useMetricsStore.getState().ingestTick(latest);
  } catch {
    // Backfill below still runs; the next show can retry the channel.
  }
  try {
    useMetricsStore.getState().setMonitoring(await backend.getMonitoringState());
  } catch {
    /* ignore */
  }
  try {
    useMetricsStore.getState().backfillHistory(await backend.getHistory(BACKFILL_SECONDS));
  } catch {
    /* ignore: charts keep whatever they already have */
  }
  try {
    useAlertStore.getState().replace(await backend.getRecentAlerts());
  } catch {
    /* ignore */
  }
  backfillActivity();
}

async function applyState(next: MonitoringState): Promise<void> {
  const store = useMetricsStore.getState();
  const previous = store.monitoring;
  store.setMonitoring(next); // optimistic
  try {
    store.setMonitoring(await backend.setMonitoringState(next));
  } catch (error) {
    store.setMonitoring(previous);
    report("Could not change monitoring", error);
  }
}

export function togglePaused(): Promise<void> {
  const { monitoring } = useMetricsStore.getState();
  return applyState({ ...monitoring, paused: !monitoring.paused });
}

export async function refreshNow(): Promise<void> {
  if (!isBackendAvailable()) return;
  try {
    await backend.refreshNow();
  } catch (error) {
    report("Could not refresh", error);
  }
}
