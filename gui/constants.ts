import type { GroupSpec } from "./types";
import { t, type Translator } from "./i18n.ts";

export const GROUP_ORDER: GroupSpec[] = [
  { status: "waiting_on_you", label: "Esperando tu respuesta", defaultOpen: true },
  { status: "ready_for_review", label: "Listos para revisar", defaultOpen: true },
  { status: "working", label: "Trabajando", defaultOpen: true },
  { status: "landing", label: "Integrando", defaultOpen: true },
  { status: "queued", label: "En cola", defaultOpen: true },
  { status: "idle", label: "Sin actividad", defaultOpen: true },
  { status: "snoozed", label: "Pospuestos", defaultOpen: false },
  { status: "resolved", label: "Resuelto", defaultOpen: false },
];

export function groupSpecs(translator?: Translator): GroupSpec[] {
  if (!translator) return GROUP_ORDER;
  return GROUP_ORDER.map((group) => ({ ...group, label: t(translator, `group.${group.status}`) }));
}

const PROJECT_FOLDER_COLORS: readonly SemanticToken[] = [
  "avatar-orange",
  "avatar-blue",
  "avatar-pink",
  "avatar-green",
  "avatar-purple",
];

const PROJECT_ICON_CHOICES_BASE: readonly { icon: BuiltinIconName; label: string }[] = [
  { icon: "folder", label: "Carpeta" },
  { icon: "code", label: "Código" },
  { icon: "terminal", label: "Terminal" },
  { icon: "globe", label: "Web" },
  { icon: "cube", label: "Paquete" },
  { icon: "branch", label: "Rama" },
  { icon: "server", label: "Servidor" },
  { icon: "flask", label: "Experimento" },
  { icon: "brain", label: "IA" },
  { icon: "shield", label: "Seguridad" },
  { icon: "window-analytics", label: "Analítica" },
  { icon: "monitor", label: "App" },
  { icon: "extensions", label: "Plugin" },
  { icon: "workspace", label: "Workspace" },
  { icon: "mcp", label: "MCP" },
  { icon: "graduation-cap", label: "Estudio" },
];

const PROJECT_COLOR_CHOICES_BASE: readonly { color: SemanticToken; label: string }[] = [
  { color: "avatar-orange", label: "Naranja" },
  { color: "avatar-yellow", label: "Amarillo" },
  { color: "avatar-cyan", label: "Cian" },
  { color: "avatar-green", label: "Verde" },
  { color: "avatar-red", label: "Rojo" },
  { color: "avatar-pink", label: "Rosa" },
  { color: "avatar-blue", label: "Azul" },
  { color: "avatar-purple", label: "Morado" },
];

export function projectIconChoices(translator?: Translator): readonly { icon: BuiltinIconName; label: string }[] {
  if (!translator) return PROJECT_ICON_CHOICES_BASE;
  return PROJECT_ICON_CHOICES_BASE.map((choice) => ({ ...choice, label: t(translator, `picker.icon.${choice.icon}`) }));
}

export function projectColorChoices(translator?: Translator): readonly { color: SemanticToken; label: string }[] {
  if (!translator) return PROJECT_COLOR_CHOICES_BASE;
  return PROJECT_COLOR_CHOICES_BASE.map((choice) => ({ ...choice, label: t(translator, `picker.color.${choice.color}`) }));
}

export function getProjectFolderColor(name: string): SemanticToken {
  const normalized = name.trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const idx = (hash >>> 0) % PROJECT_FOLDER_COLORS.length;
  return PROJECT_FOLDER_COLORS[idx] ?? "avatar-blue";
}

export const LABEL_MUTED: UiTextProps = Object.freeze({
  size: 11,
  weight: "semibold",
  color: "text-muted",
});
export const LABEL_FIELD: UiTextProps = Object.freeze({
  size: 12,
  weight: "medium",
  color: "text-strong",
});
export const TEXT_HINT: UiTextProps = Object.freeze({ size: 11, color: "text-weak" });
export const TEXT_FAINT: UiTextProps = Object.freeze({ size: 11, color: "text-weaker" });
