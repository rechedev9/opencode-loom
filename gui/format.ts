import type { CatalogModel } from "./model-options";
import { t, type Translator } from "./i18n.ts";
import ui from "@opencode/ui";
import { formatModelRef, getProp } from "./parsers-common";
import type {
  AutomationsState,
  ContextItem,
  ModelTiersConfig,
  ProjectUsageState,
  ThreadPrInfo,
  ThreadRecord,
  ThreadStatus,
  ThreadTimelineState,
} from "./types";

export function num(translator: Translator | undefined, value: number): string {
  return translator ? translator.Number(value) : String(value);
}

export function parseModelTiers(value: unknown): ModelTiersConfig {
  if (typeof value !== "object" || value === null) return {};
  const fast = formatModelRef(getProp(value, "fast"));
  const standard = formatModelRef(getProp(value, "standard"));
  const heavy = formatModelRef(getProp(value, "heavy"));
  return {
    fast: fast || undefined,
    standard: standard || undefined,
    heavy: heavy || undefined,
  };
}

export function formatShortModelName(modelRef: string, catalog: readonly CatalogModel[], translator?: Translator): string {
  const trimmed = modelRef.trim();
  if (!trimmed) return translator ? t(translator, "format.defaultModel") : "Modelo predeterminado";
  const hashIdx = trimmed.indexOf("#");
  const baseRef = hashIdx > 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const variant = hashIdx > 0 ? trimmed.slice(hashIdx + 1) : "";
  const slashIdx = baseRef.indexOf("/");
  if (slashIdx > 0 && slashIdx < baseRef.length - 1) {
    const providerId = baseRef.slice(0, slashIdx);
    const modelId = baseRef.slice(slashIdx + 1);
    const match = catalog.find(
      (entry) => entry.providerId === providerId && entry.modelId === modelId,
    );
    const label = match && match.name ? match.name : modelId;
    return variant ? `${label} · ${variant}` : label;
  }
  return trimmed;
}

export function formatRelativeTime(timestamp: number, translator?: Translator): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return translator ? t(translator, "format.now") : "ahora";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return translator ? translator.RelativeTime(-diffMin, "minute") : `${diffMin}m`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return translator ? translator.RelativeTime(-diffHours, "hour") : `${diffHours}h`;
  return translator ? translator.RelativeTime(-Math.floor(diffHours / 24), "day") : `${Math.floor(diffHours / 24)}d`;
}

export function formatDayTimeHeader(timestamp: number, translator?: Translator): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  if (translator) {
    const now = new Date();
    const diffDays = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 86_400_000);
    const timeStr = translator.Date(timestamp, "time");
    if (diffDays === 0) return t(translator, "format.todayAt", { time: timeStr });
    if (diffDays === 1) return t(translator, "format.yesterdayAt", { time: timeStr });
    return translator.Date(timestamp, "monthDayYearTime");
  }
  const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n));
  const timeStr = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((todayStart - targetStart) / 86_400_000);
  if (diffDays === 0) return `Hoy a las ${timeStr}`;
  if (diffDays === 1) return `Ayer a las ${timeStr}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)} a las ${timeStr}`;
  }
  return `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()} a las ${timeStr}`;
}

export function formatElapsedTime(timestamp: number, translator?: Translator): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) return `${mins}m ${secs < 10 ? `0${secs}` : String(secs)}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins < 10 ? `0${remMins}` : String(remMins)}m`;
}

export function formatCountdown(untilTimestamp: number, translator?: Translator): string {
  if (!Number.isFinite(untilTimestamp)) return "";
  const diffMs = untilTimestamp - Date.now();
  if (diffMs <= 0) return translator ? t(translator, "format.now") : "ahora";
  const totalSec = Math.ceil(diffMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const remMins = totalMin % 60;
  if (hours < 24) {
    return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatTokens(count: number, translator?: Translator): string {
  if (translator) return translator.Number(Math.max(0, Math.round(count)), { notation: "compact", maxFraction: 1 });
  const n = Math.max(0, Math.round(count));
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

export function formatCost(usd: number, translator?: Translator): string {
  const safe = Math.max(0, Number.isFinite(usd) ? usd : 0);
  if (translator) return translator.Number(safe, { style: "currency", currency: "USD", maxFraction: safe > 0 && safe < 0.01 ? 4 : 2 });
  if (safe === 0) return "$0.00";
  if (safe < 0.01) return `$${safe.toFixed(4)}`;
  return `$${safe.toFixed(2)}`;
}


export function formatPrBadgeText(prNumber?: number, prInfo?: ThreadPrInfo, translator?: Translator): string {
  const base = prNumber !== undefined ? `#${prNumber}` : "PR";
  if (!prInfo) return base;
  if (prInfo.state === "MERGED") return `${base} · ${translator ? t(translator, "pr.merged") : "merged"}`;
  if (prInfo.state === "CLOSED") return `${base} · ${translator ? t(translator, "pr.closed") : "cerrada"}`;

  const parts: string[] = [base];
  if (prInfo.checkStatus === "passing") {
    parts.push("CI ✓");
  } else if (prInfo.checkStatus === "failing") {
    parts.push("CI ✗");
  } else if (prInfo.checkStatus === "pending") {
    parts.push("CI …");
  }

  const review = prInfo.reviewDecision?.trim().toUpperCase();
  if (review === "APPROVED") {
    parts.push(translator ? t(translator, "pr.approved") : "aprobada");
  } else if (review === "CHANGES_REQUESTED") {
    parts.push(translator ? t(translator, "pr.changes") : "cambios");
  } else if (review === "REVIEW_REQUIRED") {
    parts.push(translator ? t(translator, "pr.review") : "revisión");
  }

  if (prInfo.mergeQueue) {
    parts.push(translator ? t(translator, "pr.queue") : "cola");
  }

  return parts.join(" · ");
}

export function getPrStatusColor(prInfo?: ThreadPrInfo): SemanticToken {
  if (!prInfo) return "status-success";
  if (prInfo.state === "MERGED") return "avatar-purple";
  if (prInfo.state === "CLOSED") return "text-muted";
  if (prInfo.checkStatus === "failing") return "status-danger";
  if (prInfo.checkStatus === "pending") return "status-warning";
  return "status-success";
}

export function getPrStatusTone(prInfo?: ThreadPrInfo): Tone | undefined {
  if (!prInfo) return "success";
  if (prInfo.state === "MERGED" || prInfo.state === "CLOSED") {
    return undefined;
  }
  if (prInfo.checkStatus === "failing") return "danger";
  if (prInfo.checkStatus === "pending") return "warning";
  return "success";
}

export function getPrPillFill(prInfo?: ThreadPrInfo): SemanticToken {
  if (!prInfo) return "status-success-bg";
  if (prInfo.state === "MERGED" || prInfo.state === "CLOSED") {
    return "surface-1";
  }
  if (prInfo.checkStatus === "failing") return "status-danger-bg";
  if (prInfo.checkStatus === "pending") return "status-warning-bg";
  return "status-success-bg";
}

export function deriveContextLabel(target: string, translator?: Translator): string {
  const trimmed = target.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return translator ? t(translator, "format.element") : "Elemento";
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const withoutProto = trimmed.replace(/^https?:\/\//, "");
    return withoutProto.length > 48 ? withoutProto.slice(0, 48) : withoutProto;
  }
  const slashIdx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (slashIdx >= 0 && slashIdx < trimmed.length - 1) {
    return trimmed.slice(slashIdx + 1);
  }
  return trimmed;
}

export function formatSnoozedUntilLabel(snoozedUntil?: number, translator?: Translator): string {
  if (!snoozedUntil || !Number.isFinite(snoozedUntil)) return translator ? t(translator, "format.snoozed") : "Pospuesto";
  const d = new Date(snoozedUntil);
  const hh = d.getHours();
  const mm = d.getMinutes();
  const timeStr = `${hh < 10 ? `0${hh}` : String(hh)}:${mm < 10 ? `0${mm}` : String(mm)}`;
  const countdown = formatCountdown(snoozedUntil, translator);
  if (translator) {
    return countdown && countdown !== t(translator, "format.now")
      ? t(translator, "format.snoozedUntilCountdown", { time: timeStr, countdown })
      : t(translator, "format.snoozedUntil", { time: timeStr });
  }
  return countdown && countdown !== "ahora"
    ? `Pospuesto hasta ${timeStr} (${countdown})`
    : `Pospuesto hasta ${timeStr}`;
}

export function formatQueuedLabel(thread: ThreadRecord, allThreads: ThreadRecord[], translator?: Translator): string {
  const deps = thread.dependsOn ?? [];
  if (deps.length === 0) return translator ? t(translator, "format.queuedWaiting") : "En cola esperando turno";
  const names = deps.map((depId) => {
    const match = allThreads.find((t) => t.id === depId);
    return match ? match.title : depId;
  });
  return translator ? t(translator, "format.queuedWaitingFor", { names: translator.List(names) }) : `En cola · esperando a: ${names.join(", ")}`;
}

export function statusIcon(status: ThreadStatus): UiNode {
  if (status === "working") {
    return ui.loader({ size: 12 });
  }
  if (status === "waiting_on_you") {
    return ui.icon("circle-exclamation", { size: 13, tone: "warning" });
  }
  if (status === "ready_for_review") {
    return ui.icon("circle-check", { size: 13, tone: "success" });
  }
  if (status === "landing") {
    return ui.icon("branch", { size: 13, tone: "accent" });
  }
  if (status === "queued") {
    return ui.icon("bullet-list", { size: 12, color: "icon-weak" });
  }
  if (status === "snoozed") {
    return ui.icon("clock", { size: 12, color: "icon-weak" });
  }
  if (status === "resolved") {
    return ui.icon("check", { size: 12, color: "icon-weaker" });
  }
  return ui.icon("clock", { size: 12, color: "icon-weaker" });
}

export function statusLabel(status: ThreadStatus, translator?: Translator): string {
  if (translator) return t(translator, `status.${status}`);
  if (status === "waiting_on_you") return "Esperando tu respuesta";
  if (status === "ready_for_review") return "Listo para revisar";
  if (status === "working") return "Trabajando";
  if (status === "landing") return "Integrando";
  if (status === "queued") return "En cola";
  if (status === "snoozed") return "Pospuesto";
  if (status === "resolved") return "Resuelto";
  return "Sin actividad";
}

export function contextItemIcon(kind: ContextItem["kind"]): IconName {
  if (kind === "repo") return "branch";
  if (kind === "folder") return "folder";
  if (kind === "file") return "file-document";
  return "link";
}

export function emptyTimelineState(): ThreadTimelineState {
  return {
    loading: false,
    loaded: false,
    error: null,
    sessionMissing: false,
    messages: [],
    todos: [],
    activeStep: null,
    pendingPermissions: [],
    pendingForms: [],
    model: "",
    updatedAt: 0,
  };
}

export function emptyAutomationsState(): AutomationsState {
  return {
    loading: false,
    loaded: false,
    disabled: false,
    disabledReason: null,
    error: null,
    items: [],
  };
}

export function emptyProjectUsageState(): ProjectUsageState {
  return {
    loading: false,
    loaded: false,
    error: null,
    usage: null,
  };
}

export function renderEmptyState(opts: {
  icon: IconName;
  title: string;
  body: string;
  actionLabel?: string;
  actionIcon?: IconName;
  onAction?: UiHandler;
  secondaryLabel?: string;
  onSecondary?: UiHandler;
}): UiNode {
  const actions: UiNode[] = [];
  if (opts.actionLabel && opts.onAction) {
    actions.push(
      ui.button({
        text: opts.actionLabel,
        ...(opts.actionIcon ? { icon: opts.actionIcon } : {}),
        size: "small",
        variant: "primary",
        onPress: opts.onAction,
      }),
    );
  }
  if (opts.secondaryLabel && opts.onSecondary) {
    actions.push(
      ui.button({
        text: opts.secondaryLabel,
        size: "small",
        variant: "ghost",
        onPress: opts.onSecondary,
      }),
    );
  }

  return ui.col({ w: "full", py: 20, px: 12, align: "center", gap: 8 }, [
    ui.icon(opts.icon, { size: 20, color: "icon-weaker" }),
    ui.text(opts.title, {
      size: 12,
      weight: "medium",
      color: "text-weak",
      textAlign: "center",
    }),
    ...(opts.body
      ? [
          ui.text(opts.body, {
            size: 11,
            color: "text-weaker",
            textAlign: "center",
            wrap: true,
          }),
        ]
      : []),
    ...(actions.length > 0
      ? [
          ui.row({ align: "center", justify: "center", gap: 6, pt: 2, wrap: true }, actions),
        ]
      : []),
  ]);
}
