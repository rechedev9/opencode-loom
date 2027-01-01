import { getArray, getBool, getNumber, getProp, getString, unwrapRpc } from "./parsers-common";
import { t, type Translator } from "./i18n.ts";
import {
  goProvider,
  parseUsageBreakdown,
  type GoMeter,
  type QuotaProviderView,
  type QuotaWindowView,
  type UsageBreakdownView,
  type UsageRange,
} from "./quota-model";

/** Also moves the countdowns, so it stays short: the server decides when to run the meter. */
const POLL_SECONDS = 120;
const REFRESHING_POLL_SECONDS = 4;
const UNCONFIGURED_POLL_SECONDS = 600;
const GO_MAX_AGE_MS = 5 * 60 * 1000;
/** The spend view refreshes only while open, and never more often than this. */
const USAGE_MIN_AGE_MS = 30_000;
const PANEL_POLL_SECONDS = 30;

export interface UsageState {
  loading: boolean;
  loaded: boolean;
  error: string | null;
  readAt: number | null;
  data: UsageBreakdownView | null;
}

export interface QuotaState {
  configured: boolean;
  refreshing: boolean;
  error: string | null;
  readAt: number | null;
  providers: QuotaProviderView[];
  usage: UsageState;
  usageRange: UsageRange;
}

export interface QuotaController {
  state(): QuotaState;
  refresh(force: boolean): void;
  requestUsage(force?: boolean): void;
  /** For renders, which must not change state: defers the open mark and the first request. */
  usageDrawn(surface: "panel" | "dialog"): void;
  setUsageRange(range: UsageRange): void;
  setUsagePanelOpen(open: boolean): void;
  setUsageDialogOpen(open: boolean): void;
  dispose(): void;
}

function emptyUsageState(): UsageState {
  return { loading: false, loaded: false, error: null, readAt: null, data: null };
}

function parseWindow(raw: unknown): QuotaWindowView | null {
  const id = getString(raw, "id");
  const usedPct = getNumber(raw, "usedPct");
  if (id === undefined || usedPct === undefined) return null;
  return {
    id,
    label: getString(raw, "label") ?? id,
    minutes: getNumber(raw, "minutes") ?? null,
    usedPct,
    resetsAt: getNumber(raw, "resetsAt") ?? null,
  };
}

function parseProvider(raw: unknown): QuotaProviderView | null {
  const id = getString(raw, "id");
  if (!id) return null;
  const windows: QuotaWindowView[] = [];
  for (const item of getArray(raw, "windows") ?? []) {
    const window = parseWindow(item);
    if (window) windows.push(window);
  }
  return {
    id,
    name: getString(raw, "name") ?? id,
    available: getBool(raw, "available") === true,
    official: getBool(raw, "official") !== false,
    stale: getBool(raw, "stale") === true,
    fetchedAt: getNumber(raw, "fetchedAt") ?? null,
    balanceAmount: getNumber(raw, "balanceAmount") ?? null,
    balanceCurrency: getString(raw, "balanceCurrency") ?? null,
    errorCode: getString(raw, "errorCode") ?? null,
    windows,
  };
}

function parseMeter(raw: unknown): GoMeter | null {
  const percent = getNumber(raw, "percent");
  const resetsAt = getNumber(raw, "resetsAt");
  return percent === undefined || resetsAt === undefined ? null : { percent, resetsAt };
}

function parseGo(json: unknown, now: number): QuotaProviderView | null {
  const go = getProp(getProp(json, "data"), "go");
  const rolling = parseMeter(getProp(go, "rolling"));
  const weekly = parseMeter(getProp(go, "weekly"));
  const monthly = parseMeter(getProp(go, "monthly"));
  return rolling && weekly && monthly ? goProvider(rolling, weekly, monthly, now) : null;
}

function parseStatus(json: unknown): QuotaState {
  const payload = unwrapRpc(json);
  const providers: QuotaProviderView[] = [];
  for (const item of getArray(payload, "providers") ?? []) {
    const provider = parseProvider(item);
    if (provider) providers.push(provider);
  }
  return {
    configured: getBool(payload, "configured") === true,
    refreshing: getBool(payload, "refreshing") === true,
    error: getString(payload, "error") ?? null,
    readAt: getNumber(payload, "readAt") ?? null,
    providers,
    usage: emptyUsageState(),
    usageRange: "today",
  };
}

export function createQuotaController(
  Server: ServerService,
  fire: () => void,
  panelVisible?: () => boolean,
  translator?: Translator,
): QuotaController {
  let state: QuotaState = {
    configured: false,
    refreshing: false,
    error: null,
    readAt: null,
    providers: [],
    usage: emptyUsageState(),
    usageRange: "today",
  };
  let go: QuotaProviderView | null = null;
  let goAskedAt = 0;
  let timer: TaskHandle | null = null;
  let loading = false;
  let forcePending = false;
  let usageLoading = false;
  let usageAskedAt = 0;
  let panelOpen = false;
  let dialogOpen = false;
  let drawnPending = false;
  let lastQuotaWait = POLL_SECONDS;
  let disposed = false;

  function usageUiOpen(): boolean {
    if (dialogOpen) return true;
    if (!panelOpen) return false;
    return panelVisible ? panelVisible() : true;
  }

  function schedule(seconds: number): void {
    if (disposed) return;
    if (timer) timer.cancel();
    timer = task.delay(seconds, () => {
      timer = null;
      refresh(false);
    });
  }

  function scheduleCurrent(): void {
    if (disposed) return;
    const delay = usageUiOpen() ? Math.min(lastQuotaWait, PANEL_POLL_SECONDS) : lastQuotaWait;
    schedule(delay);
  }

  /** No allowance means signed out of OpenCode or no Go plan: nothing to show, not an error. */
  async function refreshGo(force: boolean): Promise<void> {
    const now = Date.now();
    if (!force && now - goAskedAt < GO_MAX_AGE_MS) return;
    goAskedAt = now;
    const res = await Server.RequestAsync<unknown>("GET", "/api/experimental/usage/limits");
    if (res.ok) go = parseGo(res.json, now);
    else if (go) go = { ...go, stale: true };
  }

  function refresh(force: boolean): void {
    if (disposed) return;
    if (loading) {
      forcePending = forcePending || force;
      return;
    }
    loading = true;
    if (force) {
      state = { ...state, refreshing: true };
      fire();
    }
    task.spawn(async () => {
      let wait = POLL_SECONDS;
      try {
        const res = await Server.RpcAsync<unknown>("projects", "getQuotaStatus", { force });
        if (res.ok) {
          const parsed = parseStatus(res.json);
          state = { ...parsed, usage: state.usage, usageRange: state.usageRange };
          if (!state.configured && !go) wait = UNCONFIGURED_POLL_SECONDS;
          else if (state.refreshing) wait = REFRESHING_POLL_SECONDS;
        } else {
          state = { ...state, refreshing: false };
        }
      } catch {
        state = { ...state, refreshing: false };
      } finally {
        loading = false;
      }
      try {
        await refreshGo(force);
      } catch {
        if (go) go = { ...go, stale: true };
      }
      if (disposed) return;
      lastQuotaWait = wait;
      fire();
      if (usageUiOpen()) requestUsage(false);
      if (forcePending) {
        forcePending = false;
        refresh(true);
      } else {
        scheduleCurrent();
      }
    });
  }

  /** Called only while the Cuotas panel or dialog is open, never as a background poll. */
  function requestUsage(force = false): void {
    if (disposed || usageLoading) return;
    const now = Date.now();
    if (!force && now - usageAskedAt < USAGE_MIN_AGE_MS) return;
    usageLoading = true;
    usageAskedAt = now;
    state = { ...state, usage: { ...state.usage, loading: true, error: null } };
    fire();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "getUsageBreakdown", {});
        if (disposed) return;
        if (res.ok) {
          const parsed = parseUsageBreakdown(res.json);
          if (parsed) {
            state = {
              ...state,
              usage: { loading: false, loaded: true, error: null, readAt: Date.now(), data: parsed },
            };
          } else {
            state = {
              ...state,
              usage: { ...state.usage, loading: false, error: translator ? t(translator, "quota.invalidSpendResponse") : "La respuesta de gasto no es válida" },
            };
          }
        } else {
          state = {
            ...state,
            usage: { ...state.usage, loading: false, error: translator ? t(translator, "quota.spendLoadFailed") : "No se pudieron cargar los datos de gasto" },
          };
        }
      } catch {
        if (!disposed) {
          state = {
            ...state,
            usage: { ...state.usage, loading: false, error: translator ? t(translator, "quota.spendLoadFailed") : "No se pudieron cargar los datos de gasto" },
          };
        }
      } finally {
        usageLoading = false;
        if (!disposed) fire();
      }
    });
  }

  /** Never leaves the "loading" text without a request in flight when the panel is visible. */
  function ensureUsage(): void {
    if (disposed || usageLoading || !usageUiOpen()) return;
    if (state.usage.data === null && state.usage.error === null) {
      requestUsage(true);
      return;
    }
    requestUsage(false);
  }

  function setUsageRange(range: UsageRange): void {
    if (disposed || state.usageRange === range) return;
    state = { ...state, usageRange: range };
    fire();
  }

  function setUsagePanelOpen(open: boolean): void {
    if (disposed) return;
    panelOpen = open;
    if (open) ensureUsage();
    if (!loading) scheduleCurrent();
  }

  function setUsageDialogOpen(open: boolean): void {
    if (disposed) return;
    dialogOpen = open;
    if (open) ensureUsage();
    if (!loading) scheduleCurrent();
  }

  function usageDrawn(surface: "panel" | "dialog"): void {
    if (disposed || drawnPending || (surface === "panel" ? panelOpen : dialogOpen)) return;
    drawnPending = true;
    task.delay(0, () => {
      drawnPending = false;
      if (surface === "panel") setUsagePanelOpen(true);
      else setUsageDialogOpen(true);
    });
  }

  return {
    state: () => (go ? { ...state, configured: true, providers: [...state.providers, go] } : state),
    refresh,
    requestUsage,
    usageDrawn,
    setUsageRange,
    setUsagePanelOpen,
    setUsageDialogOpen,
    dispose: () => {
      disposed = true;
      if (timer) timer.cancel();
      timer = null;
    },
  };
}
