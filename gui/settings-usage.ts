import { formatTokens } from "./format";
import { t, type Translator } from "./i18n.ts";
import type { ProjectSnapshot, ProjectUsageSummary } from "./types";

function shortenChartLabel(label: string, maxLen = 18): string {
  const trimmed = label.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

export function buildUsageChartData(
  usage: ProjectUsageSummary,
  snap: ProjectSnapshot,
  translator?: Translator,
): { labels: string[]; values: number[]; tierSummary: string } {
  const tierByThreadId = new Map<string, string>();
  for (const thread of snap.threads) {
    if (thread.tier) tierByThreadId.set(thread.id, thread.tier);
  }

  const labels: string[] = [];
  const values: number[] = [];
  const tokensByTier: Record<string, number> = { fast: 0, standard: 0, heavy: 0 };

  if (usage.coordinatorTokens > 0) {
    labels.push(translator ? t(translator, "ctx.coordinator") : "Coordinador");
    values.push(Math.max(0, Math.round(usage.coordinatorTokens)));
  }

  const sortedThreads = [...usage.threads].sort((a, b) => b.totalTokens - a.totalTokens);
  for (const entry of sortedThreads) {
    const tier = tierByThreadId.get(entry.threadID);
    if (tier && (tier === "fast" || tier === "standard" || tier === "heavy")) {
      tokensByTier[tier] = (tokensByTier[tier] ?? 0) + Math.max(0, Math.round(entry.totalTokens));
    }
  }

  const topThreads = sortedThreads.slice(0, 10);
  for (const entry of topThreads) {
    const tier = tierByThreadId.get(entry.threadID);
    const shortName = shortenChartLabel(entry.title, tier ? 13 : 18);
    const tierTag = tier === "fast" ? "F" : tier === "standard" ? "S" : tier === "heavy" ? "H" : "";
    labels.push(tierTag ? `${shortName} (${tierTag})` : shortName);
    values.push(Math.max(0, Math.round(entry.totalTokens)));
  }

  const tierParts: string[] = [];
  if ((tokensByTier.fast ?? 0) > 0) tierParts.push(`fast: ${formatTokens(tokensByTier.fast ?? 0, translator)}`);
  if ((tokensByTier.standard ?? 0) > 0) tierParts.push(`standard: ${formatTokens(tokensByTier.standard ?? 0, translator)}`);
  if ((tokensByTier.heavy ?? 0) > 0) tierParts.push(`heavy: ${formatTokens(tokensByTier.heavy ?? 0, translator)}`);

  return { labels, values, tierSummary: tierParts.join(" · ") };
}

