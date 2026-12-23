import type { ModelTiersConfig } from "./types";

export type ProjectTemplateId = "blank" | "code-repo" | "monorepo" | "research";

export interface ProjectTemplate {
  id: ProjectTemplateId;
  label: string;
  description: string;
  goal?: string;
  instructions: string;
  modelTiers?: ModelTiersConfig;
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
      standard: "google-ai-plan/gemini-4-hydrogen",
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
      standard: "google-ai-plan/gemini-4-hydrogen",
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
      standard: "google-ai-plan/gemini-4-hydrogen",
      heavy: "google-ai-plan/gemini-4-neon#high",
    },
  },
];
