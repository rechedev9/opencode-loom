import { hasKey, t, type Translator } from "./i18n.ts";

export type ProjectTemplateId = "blank" | "code-repo" | "monorepo" | "research";

export interface TemplateModelTiers {
  fast?: string;
  standard?: string;
  heavy?: string;
}

export interface ProjectTemplate {
  id: ProjectTemplateId;
  label: string;
  description: string;
  goal?: string;
  instructions: string;
  modelTiers?: TemplateModelTiers;
}

export interface CatalogModelLike {
  readonly providerId: string;
  readonly modelId: string;
}

export interface SkippedModelTier {
  readonly tier: "fast" | "standard" | "heavy";
  readonly model: string;
}

export interface AvailableModelTiers {
  readonly tiers: TemplateModelTiers;
  readonly skipped: SkippedModelTier[];
}

function baseModelRef(ref: string): string {
  const hashIdx = ref.indexOf("#");
  return (hashIdx >= 0 ? ref.slice(0, hashIdx) : ref).trim();
}

// Applies each template tier only when its model is present in the host
// catalog; unavailable tiers stay unset and are reported back to the caller.
export function filterAvailableModelTiers(
  tiers: TemplateModelTiers | undefined,
  catalog: readonly CatalogModelLike[],
): AvailableModelTiers {
  if (!tiers) return { tiers: {}, skipped: [] };
  const available = new Set(catalog.map((entry) => `${entry.providerId}/${entry.modelId}`));
  const next: TemplateModelTiers = {};
  const skipped: SkippedModelTier[] = [];
  const tierNames: Array<"fast" | "standard" | "heavy"> = ["fast", "standard", "heavy"];
  for (const tier of tierNames) {
    const model = tiers[tier];
    if (!model) continue;
    if (available.has(baseModelRef(model))) next[tier] = model;
    else skipped.push({ tier, model });
  }
  return { tiers: next, skipped };
}

// Localisation for `label` / `description` (display only) and for
// `goal` / `instructions` at dialog-set time. The raw `PROJECT_TEMPLATES`
// entries keep their Spanish text as the translator-less fallback, and
// `goal` / `instructions` fall back to that Spanish source when a catalog
// key is missing (never to the key string). A localized `goal` /
// `instructions` value is what gets persisted for a new project, so
// existing projects keep their saved text.
export function templateLabel(template: ProjectTemplate, translator?: Translator): string {
  return translator ? t(translator, `templates.${template.id}.label`) : template.label;
}

export function templateDescription(template: ProjectTemplate, translator?: Translator): string {
  return translator ? t(translator, `templates.${template.id}.description`) : template.description;
}

export function templateGoal(template: ProjectTemplate, translator?: Translator): string {
  if (!template.goal || template.id === "blank") return "";
  if (!translator) return template.goal;
  const key = `templates.${template.id}.goal`;
  return hasKey(translator, key) ? t(translator, key) : template.goal;
}

export function templateInstructions(template: ProjectTemplate, translator?: Translator): string {
  if (template.id === "blank") return "";
  if (!translator) return template.instructions;
  const key = `templates.${template.id}.instructions`;
  return hasKey(translator, key) ? t(translator, key) : template.instructions;
}

export const PROJECT_TEMPLATES: readonly ProjectTemplate[] = [
  {
    id: "blank",
    label: "Vacío",
    description: "Empieza desde cero sin instrucciones predefinidas.",
    instructions: "",
  },
  {
    id: "code-repo",
    label: "Repo de código",
    description: "Tests obligatorios, directorio compartido (isolate=false) y tiers sugeridos.",
    goal: "Desarrollar, verificar y mantener el repositorio con hilos paralelos coordinados",
    instructions: [
      "- Por defecto trabaja en el directorio compartido (isolate=false) con ownership disjunto de archivos; usa isolate=true solo si dos hilos deben editar los mismos archivos o abrir PRs independientes.",
      "- Antes de reportar como listo o hacer commit, ejecuta los checks del repositorio (lint, typecheck y tests) y verifica el cambio ejecutándolo si modifica comportamiento.",
      "- Mantén los cambios acotados, evita casts inseguros y guarda hallazgos reutilizables en la memoria compartida.",
    ].join("\n"),
    modelTiers: {
      fast: "google-ai-plan/gemini-4-flash",
      standard: "google-ai-plan/gemini-helium",
      heavy: "google-ai-plan/gemini-4-neon#high",
    },
  },
  {
    id: "monorepo",
    label: "Monorepo",
    description: "Ownership estricto por paquete, checks del workspace y tiers sugeridos.",
    goal: "Coordinar cambios entre paquetes del monorepo manteniendo builds y tests verdes",
    instructions: [
      "- Asigna ownership estricto por paquete o directorio a cada hilo paralelo (isolate=false por defecto; isolate=true si dos hilos tocan un paquete compartido).",
      "- Ejecuta los checks del paquete afectado y los checks globales del workspace (typecheck, lint y test suite) antes de cerrar cualquier tarea.",
      "- Coordina cambios en contratos o tipos compartidos antes de lanzar hilos dependientes y registra decisiones transversales en memoria compartida.",
    ].join("\n"),
    modelTiers: {
      fast: "google-ai-plan/gemini-4-flash",
      standard: "google-ai-plan/gemini-helium",
      heavy: "google-ai-plan/gemini-4-neon#high",
    },
  },
  {
    id: "research",
    label: "Investigación y Docs",
    description: "Artefactos en Markdown, fuentes verificables y tiers sugeridos.",
    goal: "Investigar fuentes, sintetizar hallazgos y producir documentación clara en Markdown",
    instructions: [
      "- Guarda los entregables finales (informes, comparativas, specs o resúmenes) como artefactos en Markdown usando project_save_artifact.",
      "- Cita siempre fuentes verificables (URLs, rutas de archivo o referencias concretas) y separa hechos observados de hipótesis o recomendaciones.",
      "- Registra conclusiones clave y glosarios compartidos con project_memory_write para evitar trabajo duplicado entre hilos.",
    ].join("\n"),
    modelTiers: {
      fast: "google-ai-plan/gemini-4-flash",
      standard: "google-ai-plan/gemini-helium",
      heavy: "google-ai-plan/gemini-4-neon#high",
    },
  },
];
