import { prop, readString } from "./server-helpers.ts";
import type { PendingFormInfo } from "./types.ts";

export function normalizeOptionalText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseFormOptionLabel(raw: unknown): string | undefined {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  const label =
    readString(raw, "label") ??
    readString(raw, "title") ??
    readString(raw, "value") ??
    readString(raw, "text");
  if (label === undefined) return undefined;
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function extractFormOptions(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const options: string[] = [];
  for (const item of raw) {
    const label = parseFormOptionLabel(item);
    if (label !== undefined) options.push(label);
  }
  return options.length > 0 ? options : undefined;
}

export function buildPendingFormInfo(
  formID: string,
  title: string,
  fields: unknown,
): PendingFormInfo {
  const base: PendingFormInfo = { formID, title };
  if (!Array.isArray(fields) || fields.length === 0) return base;
  const firstField = fields[0];

  const fieldKeyRaw =
    readString(firstField, "key") ?? readString(firstField, "name") ?? readString(firstField, "id");
  const questionRaw =
    readString(firstField, "title") ??
    readString(firstField, "label") ??
    readString(firstField, "question") ??
    readString(firstField, "description");
  const options =
    extractFormOptions(prop(firstField, "options")) ??
    extractFormOptions(prop(firstField, "choices"));

  const fieldKey = fieldKeyRaw?.trim();
  const question = questionRaw?.trim();
  return {
    ...base,
    ...(fieldKey ? { fieldKey } : {}),
    ...(question ? { question } : {}),
    ...(options ? { options } : {}),
  };
}
