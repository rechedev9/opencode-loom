import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { addLocalized, type Translator } from "../gui/i18n.ts";
import { displaySubtitle } from "../gui/stored-text.ts";
import { describeForecast, formatLocalDayLabel, formatSpan } from "../gui/quota-model.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

type Catalog = Record<string, string>;

function isCatalog(value: unknown): value is Catalog {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === "string")
  );
}

function loadCatalog(id: string): Catalog {
  const parsed: unknown = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "gui", "locales", `${id}.json`), "utf8"),
  );
  assert.ok(isCatalog(parsed), `gui/locales/${id}.json must be a flat object of strings`);
  return parsed;
}

const PLURAL_CATEGORIES = ["zero", "one", "two", "few", "many", "other"] as const;

function placeholders(value: string): string[] {
  const names = new Set<string>();
  for (const match of value.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)) {
    names.add(match[1] ?? "");
  }
  return [...names].sort();
}

test("locales: en, es and de have identical key sets", () => {
  const en = loadCatalog("en");
  const es = loadCatalog("es");
  const de = loadCatalog("de");
  assert.ok(Object.keys(en).length > 0, "en catalog must not be empty");
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort(), "es keys must match en");
  assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort(), "de keys must match en");
});

test("locales: every value is a non-empty string and none is just the key", () => {
  for (const id of ["en", "es", "de"]) {
    const catalog = loadCatalog(id);
    for (const [key, value] of Object.entries(catalog)) {
      assert.equal(typeof value, "string", `${id}:${key} must be a string`);
      assert.ok(value.trim().length > 0, `${id}:${key} must not be empty`);
      assert.notEqual(value, key, `${id}:${key} must be translated, not the key itself`);
    }
  }
});

test("locales: placeholder sets are identical across en, es and de for every key", () => {
  const en = loadCatalog("en");
  const es = loadCatalog("es");
  const de = loadCatalog("de");
  for (const key of Object.keys(en)) {
    assert.deepEqual(
      placeholders(es[key] ?? ""),
      placeholders(en[key] ?? ""),
      `es:${key} placeholder set must match en`,
    );
    assert.deepEqual(
      placeholders(de[key] ?? ""),
      placeholders(en[key] ?? ""),
      `de:${key} placeholder set must match en`,
    );
  }
});

test("locales: every plural family has an .other form and matching placeholders", () => {
  for (const id of ["en", "es", "de"]) {
    const catalog = loadCatalog(id);
    const families = new Set<string>();
    for (const key of Object.keys(catalog)) {
      for (const category of PLURAL_CATEGORIES) {
        if (key.endsWith(`.${category}`)) families.add(key.slice(0, -(category.length + 1)));
      }
    }
    assert.ok(families.size > 0, `${id} must define plural families`);
    for (const family of families) {
      assert.ok(
        `${family}.other` in catalog,
        `${id}:${family}.other is required as the plural fallback`,
      );
      const expected = placeholders(catalog[`${family}.other`] ?? "");
      for (const category of PLURAL_CATEGORIES) {
        const variant = `${family}.${category}`;
        if (variant in catalog) {
          // `.one` forms may hardcode "1" and drop the count placeholder;
          // every placeholder a variant uses must still exist in `.other`.
          for (const name of placeholders(catalog[variant] ?? "")) {
            assert.ok(
              expected.includes(name),
              `${id}:${variant} uses placeholder {{${name}}} missing from ${family}.other`,
            );
          }
        }
      }
    }
  }
});

function translatorFor(id: string): Translator {
  const catalog = loadCatalog(id);
  return {
    T: (key, args) =>
      (catalog[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(args?.[name] ?? "")),
    Has: (key) => key in catalog,
    Locale: () => ({ id, tag: id, name: id, direction: "ltr" }),
    Number: (value) => String(value),
    Date: (ms) => {
      const date = new Date(ms);
      return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    },
    RelativeTime: (value, unit) => `in ${value} ${unit}`,
    RelativeDay: () => null,
    List: (items) => items.join(", "),
  };
}

test("translated durations carry no direction of their own", () => {
  const de = translatorFor("de");
  assert.equal(formatSpan(2.5 * 3_600_000, de), "2 Std. 30 Min.");
  assert.equal(describeForecast({ left: 50, level: "ok", resetsAt: 3_600_000, runsOutAt: null }, 0, de).includes("(in 1 Std.)"), true);
});

test("a local record day keeps its date", () => {
  assert.equal(formatLocalDayLabel("2026-03-10", translatorFor("en")), "2026-3-10");
});

test("stored resolve and reopen subtitles are translated for display only", () => {
  const de = translatorFor("de");
  assert.equal(displaySubtitle("Resuelto", de), "Gelöst");
  assert.equal(displaySubtitle("Tests laufen", de), "Tests laufen");
});

test("a localized contribution is added anew as the language changes", () => {
  const log: string[] = [];
  let change = (): void => {};
  addLocalized({ Connect: (callback) => (change = callback) }, () => {
    log.push("add");
    return { Withdraw: () => log.push("withdraw") };
  });
  change();
  assert.deepEqual(log, ["add", "withdraw", "add"]);
});
