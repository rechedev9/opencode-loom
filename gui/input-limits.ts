import { t, type Translator } from "./i18n.ts";

export const MAX_PROJECT_INSTRUCTIONS_CHARS = 16000;

function formatThousands(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

export function instructionsLength(text: string): number {
  return text.trim().length;
}

export function isInstructionsOverLimit(text: string): boolean {
  return instructionsLength(text) > MAX_PROJECT_INSTRUCTIONS_CHARS;
}

export function formatInstructionsCounter(text: string, translator?: Translator): string {
  return translator ? t(translator, "input.instructionsCounter", { length: translator.Number(instructionsLength(text)), max: translator.Number(MAX_PROJECT_INSTRUCTIONS_CHARS) }) : `${formatThousands(instructionsLength(text))} / ${formatThousands(MAX_PROJECT_INSTRUCTIONS_CHARS)} caracteres`;
}

export function instructionsLimitError(text: string, translator?: Translator): string | null {
  const length = instructionsLength(text);
  if (length <= MAX_PROJECT_INSTRUCTIONS_CHARS) return null;
  return translator ? t(translator, "input.instructionsOver", { length: translator.Number(length), max: translator.Number(MAX_PROJECT_INSTRUCTIONS_CHARS) }) : `Las instrucciones permanentes ocupan ${formatThousands(length)} caracteres y superan el máximo de ${formatThousands(MAX_PROJECT_INSTRUCTIONS_CHARS)}.`;
}
