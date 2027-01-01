import { t, type Translator } from "./i18n.ts";

/** Pure option lists behind the provider, model and effort dropdowns. */

export interface CatalogModel {
  readonly providerId: string;
  readonly modelId: string;
  readonly name: string;
  readonly providerName?: string;
  readonly free?: boolean;
}

export interface ModelOption {
  value: string;
  label: string;
}

/**
 * The window's own list can miss a provider connected while it is open, so the server's answer decides
 * which models exist and the window's entries only add display details.
 */
export function mergeCatalog(
  windowModels: readonly CatalogModel[],
  serverModels: readonly CatalogModel[],
): CatalogModel[] {
  if (serverModels.length === 0) return [...windowModels];
  const known = new Map(windowModels.map((entry) => [`${entry.providerId}/${entry.modelId}`, entry]));
  return serverModels.map((entry) => {
    const own = known.get(`${entry.providerId}/${entry.modelId}`);
    return {
      providerId: entry.providerId,
      modelId: entry.modelId,
      name: entry.name || own?.name || "",
      providerName: entry.providerName || own?.providerName || entry.providerId,
      free: own?.free ?? entry.modelId.endsWith("-free"),
    };
  });
}

export interface ModelRefParts {
  readonly providerId: string;
  readonly modelId: string;
  readonly effort: string;
}

export function effortLabel(effort: string, translator?: Translator): string {
  if (translator) return t(translator, `effort.${effort}`) === `effort.${effort}` ? effort : t(translator, `effort.${effort}`);
  const EFFORT_LABELS: Record<string, string> = {
    none: "Ninguno",
    minimal: "Mínimo",
    low: "Bajo",
    medium: "Medio",
    high: "Alto",
    xhigh: "Muy alto",
    max: "Máximo",
  };
  return EFFORT_LABELS[effort] ?? effort;
}

export function splitModelRef(ref: string): ModelRefParts {
  const trimmed = ref.trim();
  const hash = trimmed.indexOf("#");
  const base = hash >= 0 ? trimmed.slice(0, hash) : trimmed;
  const effort = hash >= 0 ? trimmed.slice(hash + 1) : "";
  const slash = base.indexOf("/");
  if (slash <= 0) return { providerId: "", modelId: base, effort };
  return { providerId: base.slice(0, slash), modelId: base.slice(slash + 1), effort };
}

export function joinModelRef(providerId: string, modelId: string, effort: string): string {
  if (!providerId || !modelId) return "";
  return effort ? `${providerId}/${modelId}#${effort}` : `${providerId}/${modelId}`;
}

function byLabel(a: ModelOption, b: ModelOption): number {
  return a.label.localeCompare(b.label);
}

/** Keeps a saved value that the catalog no longer lists, so it stays visible instead of blank. */
function withCurrent(options: ModelOption[], current: string, translator?: Translator): ModelOption[] {
  if (!current || options.some((option) => option.value === current)) return options;
  return [{ value: current, label: translator ? t(translator, "model.unavailable", { value: current }) : `${current} (no disponible)` }, ...options];
}

export function providerOptions(
  catalog: readonly CatalogModel[],
  current: string,
  emptyLabel: string,
  translator?: Translator,
): ModelOption[] {
  const labels = new Map<string, string>();
  for (const entry of catalog) {
    if (!labels.has(entry.providerId)) labels.set(entry.providerId, entry.providerName || entry.providerId);
  }
  const options = Array.from(labels.entries()).map(([value, label]) => ({ value, label }));
  return [{ value: "", label: emptyLabel }, ...withCurrent(options.sort(byLabel), current, translator)];
}

export function modelOptions(
  catalog: readonly CatalogModel[],
  providerId: string,
  current: string,
  translator?: Translator,
): ModelOption[] {
  const options = catalog
    .filter((entry) => entry.providerId === providerId)
    .map((entry) => ({ value: entry.modelId, label: entry.name || entry.modelId }));
  return withCurrent(options.sort(byLabel), current, translator);
}

export function effortOptions(efforts: readonly string[], current: string, translator?: Translator): ModelOption[] {
  const options = efforts.map((effort) => ({ value: effort, label: effortLabel(effort, translator) }));
  return [{ value: "", label: translator ? t(translator, "model.default") : "Predeterminado" }, ...withCurrent(options, current, translator)];
}

/** The effort to keep when the model changes: only one the new model supports. */
export function keepEffort(effort: string, efforts: readonly string[] | undefined): string {
  if (!effort || !efforts) return "";
  return efforts.includes(effort) ? effort : "";
}
