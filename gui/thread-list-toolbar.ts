import ui from "@opencode/ui";
import { t, type Translator } from "./i18n.ts";
import type { ThreadFilterMode, ThreadPrInfo, ThreadRecord, ThreadSortMode, ThreadStatus } from "./types";

export function filterModeLabel(mode: ThreadFilterMode, translator?: Translator): string {
  if (translator) return t(translator, `filter.${mode === "pr" ? "pr" : mode}`);
  if (mode === "waiting") return "Esperando";
  if (mode === "working") return "Trabajando";
  if (mode === "pr") return "Con PR";
  if (mode === "collisions") return "Colisiones";
  return "Todos";
}

export function sortModeLabel(mode: ThreadSortMode, translator?: Translator): string {
  if (translator) return t(translator, `sort.${mode}`);
  if (mode === "priority") return "Prioridad";
  if (mode === "oldest") return "Más antiguos";
  return "Recientes";
}

export function matchesThreadFilter(thread: ThreadRecord, mode: ThreadFilterMode): boolean {
  if (mode === "waiting") return thread.status === "waiting_on_you";
  if (mode === "working") return thread.status === "working" || thread.status === "landing";
  if (mode === "pr") {
    return Boolean(thread.prNumber !== undefined || thread.prUrl || thread.prInfo);
  }
  if (mode === "collisions") {
    return Boolean(thread.collisions && thread.collisions.length > 0);
  }
  return true;
}

function statusSortRank(status: ThreadStatus): number {
  if (status === "waiting_on_you") return 0;
  if (status === "ready_for_review") return 1;
  if (status === "working") return 2;
  if (status === "landing") return 3;
  if (status === "queued") return 4;
  if (status === "idle") return 5;
  if (status === "snoozed") return 6;
  return 7;
}

export function sortThreads(threads: ThreadRecord[], mode: ThreadSortMode): ThreadRecord[] {
  const copy = [...threads];
  copy.sort((a, b) => {
    if (mode === "oldest") {
      return a.updatedAt - b.updatedAt;
    }
    if (mode === "priority") {
      const rankDiff = statusSortRank(a.status) - statusSortRank(b.status);
      if (rankDiff !== 0) return rankDiff;
    }
    return b.updatedAt - a.updatedAt;
  });
  return copy;
}

export function renderCompactPrBadge(prLabel: string, prInfo?: ThreadPrInfo): UiNode {
  let variant: "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" = "success";
  let icon: IconName | undefined;
  if (prInfo) {
    if (prInfo.state === "MERGED" || prInfo.state === "CLOSED") {
      variant = "subtle";
    } else if (prInfo.checkStatus === "failing") {
      variant = "danger";
      icon = "circle-exclamation";
    } else if (prInfo.checkStatus === "pending") {
      variant = "warning";
      icon = "clock";
    } else {
      variant = "success";
      if (prInfo.checkStatus === "passing") {
        icon = "circle-check";
      }
    }
  }
  return ui.badge({
    text: prLabel,
    variant,
    ...(icon ? { icon } : {}),
    mono: true,
  });
}

export function renderPrListIndicator(prInfo?: ThreadPrInfo, translator?: Translator): UiNode[] {
  if (!prInfo) return [];
  if (prInfo.state === "MERGED") {
    return [
      ui.text("merged", {
        size: 10,
        color: "avatar-purple",
        mono: true,
        noWrap: true,
      }),
    ];
  }
  if (prInfo.state === "CLOSED") {
    return [
      ui.text(translator ? t(translator, "prList.closed") : "cerrada", {
        size: 10,
        color: "text-muted",
        mono: true,
        noWrap: true,
      }),
    ];
  }
  if (prInfo.checkStatus === "passing") {
    return [ui.icon("circle-check", { size: 11, tone: "success" })];
  }
  if (prInfo.checkStatus === "failing") {
    return [ui.icon("circle-exclamation", { size: 11, tone: "danger" })];
  }
  if (prInfo.checkStatus === "pending") {
    return [ui.icon("clock", { size: 11, tone: "warning" })];
  }
  return [];
}
