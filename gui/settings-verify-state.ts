import { t, type Translator } from "./i18n.ts";

export interface CrossProjectPermissionLists {
  readonly read: string[];
  readonly manage: string[];
}

function readField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  for (const [entryKey, entryValue] of Object.entries(value)) {
    if (entryKey === key) return entryValue;
  }
  return undefined;
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && entry.trim().length > 0) {
      items.push(entry);
    }
  }
  return items;
}

export function readSavedVerifyCommand(project: unknown): string {
  const value = readField(project, "verifyCommand");
  return typeof value === "string" ? value.trim() : "";
}

export function isVerifyCommandPending(project: unknown): boolean {
  const pending = readField(project, "verifyCommandPendingConfirmation");
  return readSavedVerifyCommand(project).length > 0 && pending === true;
}

export function buildVerifyCommandDialogBody(command: string, translator?: Translator): string {
  return translator ? t(translator, "verify.dialogBody", { command }) : `Comando de verificación:\n${command}\n\nSe ejecutará automáticamente al terminar los hilos que modifiquen archivos. Si lo cancelas, el resto de ajustes quedará guardado y el comando quedará pendiente de confirmación en Ajustes.`;
}

export function readCrossProjectPermissionLists(project: unknown): CrossProjectPermissionLists {
  return {
    read: readStringList(readField(project, "crossProjectReadAllowList")),
    manage: readStringList(readField(project, "crossProjectManageAllowList")),
  };
}

export function hasCrossProjectPermissions(project: unknown): boolean {
  const lists = readCrossProjectPermissionLists(project);
  return lists.read.length > 0 || lists.manage.length > 0;
}
