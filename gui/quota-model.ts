import { t, type Translator } from "./i18n.ts";

/**
 * Pure rules of the quota meter: what is left, and where the current pace leads.
 * The pace forecast follows the idea of kidandcat's Minerva (MIT).
 */

export interface QuotaWindowView {
  id: string;
  label: string;
  minutes: number | null;
  usedPct: number;
  resetsAt: number | null;
}

export interface QuotaProviderView {
  id: string;
  name: string;
  available: boolean;
  official: boolean;
  stale: boolean;
  fetchedAt: number | null;
  balanceAmount: number | null;
  balanceCurrency: string | null;
  errorCode: string | null;
  windows: QuotaWindowView[];
}

export type UsageRange = "today" | "days7" | "days30";

export interface UsageTotalsView {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  chargedUsd: number;
  equivalentUsd: number;
  messages: number;
}

export interface UsageRowView extends UsageTotalsView {
  id: string;
  label: string;
}

export interface UsageWindowView {
  totals: UsageTotalsView;
  models: UsageRowView[];
  projects: UsageRowView[];
  threads: UsageRowView[];
}

export interface UsageFreeLimitView {
  modelID: string;
  until: number;
}

export interface UsageBreakdownView {
  today: string;
  sinceDay: string;
  freeLimits: UsageFreeLimitView[];
  windows: {
    today: UsageWindowView;
    days7: UsageWindowView;
    days30: UsageWindowView;
  };
}

export const USAGE_RANGES: readonly { readonly id: UsageRange; readonly label: string }[] = [
  { id: "today", label: "Hoy" },
  { id: "days7", label: "7 días" },
  { id: "days30", label: "30 días" },
];

export type QuotaLevel = "ok" | "warn" | "danger";

export interface QuotaForecast {
  readonly left: number;
  readonly level: QuotaLevel;
  /** When it runs out at this pace, only if that is before the reset. */
  readonly runsOutAt: number | null;
  /** Null once the reset time has passed: the next one is not known yet. */
  readonly resetsAt: number | null;
}

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;
/** Before this share of the window has passed, a little use would read as a lot. */
const MIN_ELAPSED_SHARE = 0.1;

/** `measuredAt` is when `usedPct` was read: an old figure must not read as a slower pace. */
export function forecastWindow(window: QuotaWindowView, now: number, measuredAt: number | null = null): QuotaForecast {
  const hasReset = window.resetsAt !== null && window.resetsAt <= now;
  const used = hasReset ? 0 : Math.min(100, Math.max(0, window.usedPct));
  const resetsAt = hasReset ? null : window.resetsAt;
  const left = 100 - used;
  if (used >= 99.5) return { left, level: "danger", runsOutAt: null, resetsAt };

  const byUse: QuotaLevel = used >= 90 ? "danger" : used >= 75 ? "warn" : "ok";
  if (resetsAt === null || window.minutes === null) return { left, level: byUse, runsOutAt: null, resetsAt };
  const length = window.minutes * MINUTE_MS;
  const start = resetsAt - length;
  const elapsed = Math.min(now, measuredAt ?? now) - start;
  if (used === 0 || elapsed / length < MIN_ELAPSED_SHARE) {
    return { left, level: byUse, runsOutAt: null, resetsAt };
  }
  const runsOutAt = start + (elapsed * 100) / used;
  if (runsOutAt < resetsAt) return { left, level: "danger", runsOutAt, resetsAt };
  const projected = (used * length) / elapsed;
  return { left, level: projected > 85 ? "warn" : "ok", runsOutAt: null, resetsAt };
}

/** The two rings: the first short window outside and the first long one inside. */
export function ringWindows(provider: QuotaProviderView): QuotaWindowView[] {
  const known = provider.windows.filter((window) => window.minutes !== null);
  const short = known.find((window) => (window.minutes ?? 0) <= DAY_MINUTES);
  const long = known.find((window) => (window.minutes ?? 0) > DAY_MINUTES);
  return [short, long].filter((window): window is QuotaWindowView => window !== undefined);
}

export interface GoMeter {
  readonly percent: number;
  readonly resetsAt: number;
}

/** The OpenCode Go allowance, which the host reads with the user's own OpenCode sign-in. */
export function goProvider(
  rolling: GoMeter,
  weekly: GoMeter,
  monthly: GoMeter,
  fetchedAt: number,
): QuotaProviderView {
  const window = (id: string, minutes: number, meter: GoMeter): QuotaWindowView => ({
    id,
    label: id,
    minutes,
    usedPct: meter.percent,
    resetsAt: meter.resetsAt,
  });
  const week = window("weekly", 10_080, weekly);
  const month = window("monthly", 43_200, monthly);
  return {
    id: "opencode-go",
    name: "OpenCode Go",
    available: true,
    official: true,
    stale: false,
    fetchedAt,
    balanceAmount: null,
    balanceCurrency: null,
    errorCode: null,
    // The inner ring shows the first long window, so the tighter of the two goes first.
    windows: [window("5h", 300, rolling), ...(monthly.percent > weekly.percent ? [month, week] : [week, month])],
  };
}

export function balanceLevel(amount: number): QuotaLevel {
  if (amount < 0.5) return "danger";
  return amount < 2 ? "warn" : "ok";
}

const LEVEL_ORDER: Record<QuotaLevel, number> = { ok: 0, warn: 1, danger: 2 };

export function worstLevel(levels: readonly QuotaLevel[]): QuotaLevel {
  return levels.reduce<QuotaLevel>((worst, level) => (LEVEL_ORDER[level] > LEVEL_ORDER[worst] ? level : worst), "ok");
}

export function formatBalance(amount: number, currency: string | null, translator?: Translator): string {
  if (translator) return translator.Number(amount, { style: "currency", currency: currency ?? "USD", maxFraction: 2 });
  const text = amount.toFixed(2).replace(".", ",");
  return `${text} ${currency === "USD" || currency === null ? "$" : currency}`;
}

/** Rounds down, so a quota never looks fuller than it is. */
export function formatLeft(left: number, translator?: Translator): string {
  if (left > 0 && left < 1) return translator ? t(translator, "quota.lessThanOne") : "<1 %";
  return translator ? t(translator, "quota.percent", { value: translator.Number(Math.floor(left)) }) : `${Math.floor(left)} %`;
}

export function windowLengthLabel(minutes: number | null, translator?: Translator): string {
  if (minutes === null) return "";
  if (minutes === 10_080) return translator ? t(translator, "quota.windowWeekly") : "Semanal";
  if (minutes === 43_200) return translator ? t(translator, "quota.windowMonthly") : "Mensual";
  if (minutes === DAY_MINUTES) return translator ? t(translator, "quota.windowDaily") : "Diario";
  if (minutes % DAY_MINUTES === 0) return translator ? t(translator, "quota.days", { count: minutes / DAY_MINUTES }) : `${minutes / DAY_MINUTES} días`;
  return translator ? t(translator, "quota.hours", { count: Math.round(minutes / 60) }) : `${Math.round(minutes / 60)} horas`;
}

/** `Claude Fable 7d` of Claude reads `Fable · Semanal`. */
export function windowTitle(provider: QuotaProviderView, window: QuotaWindowView, translator?: Translator): string {
  let group = window.label.replace(/\s*(\d+[hd]|weekly|daily|monthly)\s*$/i, "").trim();
  if (group === provider.name) group = "";
  else if (group.startsWith(`${provider.name} `)) group = group.slice(provider.name.length + 1);
  const length = windowLengthLabel(window.minutes, translator);
  if (!length) return window.label;
  return group ? `${group} · ${length}` : length;
}

/** A bare duration ("2 h 30 min"): the sentences around it already say "in" or "ago". */
export function formatSpan(ms: number, translator?: Translator): string {
  const part = (unit: "minutes" | "hours" | "days", count: number): string => {
    if (translator) return t(translator, `span.${unit}`, { count });
    return `${count} ${unit === "minutes" ? "min" : unit === "hours" ? "h" : "d"}`;
  };
  const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
  if (minutes < 60) return part("minutes", minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? part("hours", hours) : `${part("hours", hours)} ${part("minutes", minutes % 60)}`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? part("days", days) : `${part("days", days)} ${part("hours", hours % 24)}`;
}

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

/** `21:50`, or `viernes 17:00` on another day. */
export function formatClock(at: number, now: number, translator?: Translator): string {
  if (translator) {
    const date = new Date(at);
    const today = new Date(now);
    const sameDay = date.getDate() === today.getDate() && date.getMonth() === today.getMonth() && at - now < 24 * 60 * MINUTE_MS;
    return sameDay ? translator.Date(at, "time") : translator.Date(at, "monthDayTime");
  }
  const date = new Date(at);
  const today = new Date(now);
  const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const sameDay = date.getDate() === today.getDate() && at - now < 24 * 60 * MINUTE_MS;
  return sameDay ? clock : `${WEEKDAYS[date.getDay()] ?? ""} ${clock}`;
}

export function describeForecast(forecast: QuotaForecast, now: number, translator?: Translator): string {
  const { resetsAt, runsOutAt } = forecast;
  if (resetsAt === null) return translator ? t(translator, "quota.noReset") : "Sin reinicio pendiente";
  const reset = translator
    ? t(translator, "quota.resetsAt", { clock: formatClock(resetsAt, now, translator), span: formatSpan(resetsAt - now, translator) })
    : `Se reinicia ${formatClock(resetsAt, now)} (en ${formatSpan(resetsAt - now)})`;
  if (runsOutAt === null) return reset;
  if (translator) {
    return runsOutAt <= now + MINUTE_MS
      ? t(translator, "quota.aboutToRunOut", { clock: formatClock(resetsAt, now, translator), span: formatSpan(resetsAt - now, translator) })
      : t(translator, "quota.runsOutAt", { clock: formatClock(resetsAt, now, translator), span: formatSpan(resetsAt - now, translator), clock2: formatClock(runsOutAt, now, translator) });
  }
  return runsOutAt <= now + MINUTE_MS
    ? `${reset}. Está a punto de agotarse`
    : `${reset}. A este ritmo se agota ${formatClock(runsOutAt, now)}`;
}

export function usageRangeOf(value: string | undefined): UsageRange {
  return value === "days7" || value === "days30" ? value : "today";
}

function propOf(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  for (const [name, entry] of Object.entries(value)) {
    if (name === key) return entry;
  }
  return undefined;
}

function stringOf(value: unknown, key: string): string | undefined {
  const found = propOf(value, key);
  return typeof found === "string" ? found : undefined;
}

function numberOf(value: unknown, key: string): number | undefined {
  const found = propOf(value, key);
  return typeof found === "number" && Number.isFinite(found) ? found : undefined;
}

function arrayOf(value: unknown, key: string): unknown[] | undefined {
  const found = propOf(value, key);
  return Array.isArray(found) ? found : undefined;
}

function unwrapOutput(json: unknown): unknown {
  const output = propOf(json, "output");
  return output !== undefined ? output : json;
}

function parseUsageTotals(raw: unknown): UsageTotalsView {
  const metric = (key: string): number => {
    const value = numberOf(raw, key);
    return value !== undefined && value >= 0 ? value : 0;
  };
  return {
    inputTokens: metric("inputTokens"),
    outputTokens: metric("outputTokens"),
    reasoningTokens: metric("reasoningTokens"),
    cacheReadTokens: metric("cacheReadTokens"),
    cacheWriteTokens: metric("cacheWriteTokens"),
    totalTokens: metric("totalTokens"),
    chargedUsd: metric("chargedUsd"),
    equivalentUsd: metric("equivalentUsd"),
    messages: Math.floor(metric("messages")),
  };
}

function parseUsageRow(raw: unknown): UsageRowView | null {
  const id = stringOf(raw, "id");
  if (!id) return null;
  return {
    id,
    label: stringOf(raw, "label") ?? id,
    ...parseUsageTotals(raw),
  };
}

function parseUsageFreeLimit(raw: unknown): UsageFreeLimitView | null {
  const modelID = stringOf(raw, "modelID");
  const until = numberOf(raw, "until");
  if (!modelID || until === undefined || until <= 0) return null;
  return { modelID, until };
}

function parseUsageFreeLimits(raw: unknown): UsageFreeLimitView[] {
  const limits: UsageFreeLimitView[] = [];
  for (const item of arrayOf(raw, "freeLimits") ?? []) {
    const limit = parseUsageFreeLimit(item);
    if (limit) limits.push(limit);
  }
  return limits;
}

function parseUsageRows(raw: unknown, field: string): UsageRowView[] {
  const rows: UsageRowView[] = [];
  for (const item of arrayOf(raw, field) ?? []) {
    const row = parseUsageRow(item);
    if (row) rows.push(row);
  }
  return rows;
}

function parseUsageWindow(raw: unknown): UsageWindowView | null {
  if (typeof raw !== "object" || raw === null) return null;
  const totals = propOf(raw, "totals");
  if (typeof totals !== "object" || totals === null) return null;
  return {
    totals: parseUsageTotals(totals),
    models: parseUsageRows(raw, "models"),
    projects: parseUsageRows(raw, "projects"),
    threads: parseUsageRows(raw, "threads"),
  };
}

export function parseUsageBreakdown(json: unknown): UsageBreakdownView | null {
  const payload = unwrapOutput(json);
  if (typeof payload !== "object" || payload === null) return null;
  const today = stringOf(payload, "today");
  if (!today) return null;
  const windows = propOf(payload, "windows");
  if (typeof windows !== "object" || windows === null) return null;
  const todayWindow = parseUsageWindow(propOf(windows, "today"));
  const days7Window = parseUsageWindow(propOf(windows, "days7"));
  const days30Window = parseUsageWindow(propOf(windows, "days30"));
  if (!todayWindow || !days7Window || !days30Window) return null;
  const sinceRaw = propOf(payload, "sinceDay");
  const sinceDay = typeof sinceRaw === "string" ? sinceRaw.trim() : "";
  return {
    today,
    sinceDay,
    freeLimits: parseUsageFreeLimits(payload),
    windows: { today: todayWindow, days7: days7Window, days30: days30Window },
  };
}

export function usageWindowFor(data: UsageBreakdownView, range: UsageRange): UsageWindowView {
  if (range === "days7") return data.windows.days7;
  if (range === "days30") return data.windows.days30;
  return data.windows.today;
}

function formatUsdAmount(costUsd: number): string {
  const safe = Math.max(0, Number.isFinite(costUsd) ? costUsd : 0);
  if (safe < 0.01) return `${safe.toFixed(4).replace(".", ",")} $`;
  return `${safe.toFixed(2).replace(".", ",")} $`;
}

/** Catalog price split between balance charged and subscription equivalent. */
export function formatUsageCost(chargedUsd: number, equivalentUsd: number, translator?: Translator): string {
  const charged = Number.isFinite(chargedUsd) && chargedUsd > 0 ? chargedUsd : 0;
  const equivalent = Number.isFinite(equivalentUsd) && equivalentUsd > 0 ? equivalentUsd : 0;
  const parts: string[] = [];
  if (charged > 0) parts.push(translator ? t(translator, "quota.balancePart", { amount: translator.Number(charged, { style: "currency", currency: "USD", maxFraction: charged < 0.01 ? 4 : 2 }) }) : `${formatUsdAmount(charged)} de saldo`);
  if (equivalent > 0) parts.push(translator ? t(translator, "quota.equivalentPart", { amount: translator.Number(equivalent, { style: "currency", currency: "USD", maxFraction: equivalent < 0.01 ? 4 : 2 }) }) : `${formatUsdAmount(equivalent)} equivalente en suscripciones`);
  // Free models and providers that report no price both arrive as 0.
  if (parts.length === 0) return translator ? t(translator, "quota.noAmount") : "Sin importe";
  return parts.join(" · ");
}

export function freeLimitLines(freeLimits: readonly UsageFreeLimitView[], now: number, translator?: Translator): string[] {
  const active = freeLimits.filter((limit) => Number.isFinite(limit.until) && limit.until > now);
  if (active.length === 0) return [translator ? t(translator, "quota.freeNoLimits") : "OpenCode gratis: sin avisos de límite"];
  return active.map((limit) => translator ? t(translator, "quota.freeExhausted", { model: limit.modelID, clock: formatClock(limit.until, now, translator) }) : `OpenCode gratis: ${limit.modelID} agotado hasta ${formatClock(limit.until, now)}`);
}

export function formatLocalDayLabel(day: string, translator?: Translator): string {
  if (translator) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (match) return translator.Date(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime(), "monthDayYear");
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  const year = match[1] ?? "";
  const month = match[2] ?? "";
  const dayOfMonth = match[3] ?? "";
  return `${dayOfMonth}/${month}/${year}`;
}

export function usageSinceNote(data: UsageBreakdownView, translator?: Translator): string {
  if (data.sinceDay) return translator ? t(translator, "quota.recordStarted", { day: formatLocalDayLabel(data.sinceDay, translator) }) : `El registro empezó el ${formatLocalDayLabel(data.sinceDay)}; no hay historial anterior.`;
  return translator ? t(translator, "quota.recordStarts") : "El registro empieza el día en que se instala; todavía no hay consumo guardado.";
}
