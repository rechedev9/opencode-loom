// GUI-only i18n plumbing. Template `label` / `description` are display
// strings; agent-facing template `goal` / `instructions` are localized at
// dialog-set time in the UI language for new projects (the value set in the
// dialog is persisted verbatim, so existing projects keep their saved
// text). Sentinels and internal detection are never routed through here.
//
// The host `I18n` service (ctx.GetService("I18n")) resolves `key` in the
// interface language, falls back to locales/en.json, then to the key itself.
// `{{name}}` placeholders take `args`; a numeric `args.count` selects the
// `key.<plural-category>` form when present, else `key.other`, else `key`.
// Catalog files live in gui/locales/<id>.json (id is LocaleInfo.id, e.g. "de",
// not the BCP 47 tag "de-DE").
//
// `Translator` is a structural subset of the host `I18nService`, so pure
// helpers (format.ts, quota-model.ts, model-options.ts, rpc-failure.ts)
// stay importable from `src/*.test.ts` under NodeNext, where the host
// globals in opencode.d.ts are not loaded. GUI-only files use the global
// `I18nService` type and pass the service value; it is assignable to
// `Translator` structurally.

export interface NumberFormatInput {
  style?: string;
  notation?: string;
  currency?: string;
  maxFraction?: number;
  localePattern?: boolean;
}

export interface LocaleInfoInput {
  id: string;
  tag: string;
  name: string;
  direction: string;
}

export interface Translator {
  T(key: string, args?: Record<string, any>): string;
  Has(key: string): boolean;
  Locale(): LocaleInfoInput;
  Number(value: number, format?: NumberFormatInput): string;
  Date(ms: number, style: string): string;
  RelativeTime(value: number, unit: string): string;
  RelativeDay(days: number): string | null;
  List(items: string[]): string;
}

export function t(translator: Translator, key: string, args?: Record<string, any>): string {
  return translator.T(key, args);
}

export function localeId(translator: Translator): string {
  try {
    const id = translator.Locale().id;
    return id ? id : "en";
  } catch {
    return "en";
  }
}

export function hasKey(translator: Translator, key: string): boolean {
  try {
    return translator.Has(key);
  } catch {
    return false;
  }
}

/**
 * A contribution's title is read once, when it is added, and `Refresh()` does not
 * read it again. Withdraws and adds it anew as the interface language changes.
 */
export function addLocalized(
  languageChanged: { Connect(callback: () => void): unknown },
  add: () => { Withdraw(): void },
): void {
  let contribution = add();
  languageChanged.Connect(() => {
    contribution.Withdraw();
    contribution = add();
  });
}
