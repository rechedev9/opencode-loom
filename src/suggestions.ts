import { readBool, readString, readStringArray } from "./server-helpers.ts";
import type {
  ModelTier,
  ProjectRecord,
  SetupRecommendation,
  SetupRecommendationKind,
  SuggestedThread,
  ThreadStartMode,
} from "./types.ts";

export const THREAD_START_MODES: readonly ThreadStartMode[] = ["auto", "propose"];

export const SETUP_RECOMMENDATION_KINDS: readonly SetupRecommendationKind[] = [
  "verifyCommand",
  "threadStartMode",
  "maxConcurrentThreads",
  "autoFixCi",
  "autoEscalateTier",
  "allowCrossProjectMessaging",
  "instructions",
];

export interface SuggestedThreadInput {
  readonly title: string;
  readonly prompt: string;
  readonly reason?: string;
  readonly tier?: ModelTier;
  readonly isolate?: boolean;
  readonly model?: string;
  readonly dependsOn?: readonly string[];
}

export interface SetupRecommendationInput {
  readonly kind: SetupRecommendationKind;
  readonly label: string;
  readonly value: string;
  readonly enabled?: boolean;
}

export type ParseResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

export function isThreadStartMode(value: unknown): value is ThreadStartMode {
  return value === "auto" || value === "propose";
}

export function isModelTier(value: unknown): value is ModelTier {
  return value === "fast" || value === "standard" || value === "heavy";
}

const SETUP_RECOMMENDATION_KIND_SET = new Set<string>(SETUP_RECOMMENDATION_KINDS);

export function isSetupRecommendationKind(value: unknown): value is SetupRecommendationKind {
  return typeof value === "string" && SETUP_RECOMMENDATION_KIND_SET.has(value);
}

export function parseSuggestedThreads(raw: unknown): ParseResult<SuggestedThreadInput[]> {
  if (!Array.isArray(raw)) {
    return { ok: false, error: "suggestions must be an array" };
  }
  const suggestions: SuggestedThreadInput[] = [];
  for (const item of raw) {
    const title = readString(item, "title")?.trim();
    const prompt = readString(item, "prompt")?.trim();
    if (!title || !prompt) {
      return { ok: false, error: "each suggestion requires a non-empty title and prompt" };
    }
    const reason = readString(item, "reason")?.trim();
    const model = readString(item, "model")?.trim();
    const tierRaw = readString(item, "tier");
    const tier = tierRaw === undefined ? undefined : isModelTier(tierRaw) ? tierRaw : undefined;
    const isolate = readBool(item, "isolate");
    const dependsOn = readStringArray(item, "dependsOn")?.filter((entry) => entry.trim() !== "");
    suggestions.push({
      title,
      prompt,
      ...(reason ? { reason } : {}),
      ...(tier ? { tier } : {}),
      ...(isolate ? { isolate: true } : {}),
      ...(model ? { model } : {}),
      ...(dependsOn && dependsOn.length > 0 ? { dependsOn } : {}),
    });
  }
  return { ok: true, value: suggestions };
}

export function parseSetupRecommendations(raw: unknown): ParseResult<SetupRecommendationInput[]> {
  if (!Array.isArray(raw)) {
    return { ok: false, error: "recommendations must be an array" };
  }
  const recommendations: SetupRecommendationInput[] = [];
  for (const item of raw) {
    const kindRaw = readString(item, "kind")?.trim();
    const label = readString(item, "label")?.trim();
    const value = readString(item, "value");
    if (!kindRaw || !isSetupRecommendationKind(kindRaw)) {
      return { ok: false, error: `unsupported recommendation kind "${kindRaw ?? ""}"` };
    }
    if (!label || value === undefined) {
      return { ok: false, error: "each recommendation requires a non-empty label and a value" };
    }
    const enabled = readBool(item, "enabled");
    recommendations.push({
      kind: kindRaw,
      label,
      value: value.trim(),
      ...(enabled !== undefined ? { enabled } : {}),
    });
  }
  return { ok: true, value: recommendations };
}

function parseBoolish(value: string): boolean | undefined {
  const normalized = value.toLowerCase().trim();
  if (["true", "1", "si", "sí", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return undefined;
}

function applySingleRecommendation(project: ProjectRecord, rec: SetupRecommendation): ProjectRecord {
  const value = rec.value.trim();
  switch (rec.kind) {
    case "verifyCommand":
      return { ...project, verifyCommand: value || undefined };
    case "threadStartMode":
      return isThreadStartMode(value) ? { ...project, threadStartMode: value } : project;
    case "maxConcurrentThreads": {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < 0) return project;
      const floored = Math.floor(parsed);
      return { ...project, maxConcurrentThreads: floored === 0 ? undefined : floored };
    }
    case "autoFixCi": {
      const parsed = parseBoolish(value);
      return parsed === undefined ? project : { ...project, autoFixCi: parsed };
    }
    case "autoEscalateTier": {
      const parsed = parseBoolish(value);
      return parsed === undefined ? project : { ...project, autoEscalateTier: parsed };
    }
    case "allowCrossProjectMessaging": {
      const parsed = parseBoolish(value);
      return parsed === undefined ? project : { ...project, allowCrossProjectMessaging: parsed };
    }
    case "instructions": {
      if (!value) return project;
      const base = project.instructions.trim();
      return { ...project, instructions: base ? `${base}\n\n${value}` : value };
    }
    default:
      return project;
  }
}

export function selectEnabledRecommendationIndices(
  recommendations: readonly SetupRecommendation[],
  enabledIndices: readonly number[] | undefined,
): number[] {
  if (enabledIndices === undefined) {
    return recommendations
      .map((rec, index) => ({ rec, index }))
      .filter(({ rec }) => rec.enabled !== false)
      .map(({ index }) => index);
  }
  const indexSet = new Set(enabledIndices.filter((index) => Number.isInteger(index) && index >= 0));
  return recommendations.map((_, index) => index).filter((index) => indexSet.has(index));
}

export function applySetupRecommendationsToProject(
  project: ProjectRecord,
  recommendations: readonly SetupRecommendation[],
  enabledIndices?: readonly number[],
): ProjectRecord {
  const selected = selectEnabledRecommendationIndices(recommendations, enabledIndices);
  let next = project;
  for (const index of selected) {
    const rec = recommendations[index];
    if (rec) next = applySingleRecommendation(next, rec);
  }
  return { ...next, setupRecommendations: undefined };
}

export function buildSuggestedThreadRecords(
  suggestions: readonly SuggestedThreadInput[],
  idFactory: () => string,
  now: number,
): SuggestedThread[] {
  return suggestions.map((suggestion) => ({
    id: idFactory(),
    title: suggestion.title.trim(),
    prompt: suggestion.prompt.trim(),
    ...(suggestion.reason?.trim() ? { reason: suggestion.reason.trim() } : {}),
    ...(suggestion.tier ? { tier: suggestion.tier } : {}),
    ...(suggestion.isolate ? { isolate: true } : {}),
    ...(suggestion.model?.trim() ? { model: suggestion.model.trim() } : {}),
    ...(suggestion.dependsOn && suggestion.dependsOn.length > 0 ? { dependsOn: suggestion.dependsOn } : {}),
    createdAt: now,
  }));
}
