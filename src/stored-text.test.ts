import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { displaySubtitle } from "../gui/stored-text.ts";
import type { Translator } from "../gui/i18n.ts";
import { classifyProviderError } from "./errors.ts";

const srcDir = path.dirname(fileURLToPath(import.meta.url));

function translatorFor(id: string): Translator {
  const catalog: Record<string, string> = JSON.parse(
    fs.readFileSync(path.join(srcDir, "..", "gui", "locales", `${id}.json`), "utf8"),
  );
  return {
    T: (key, args) => {
      const count = args?.["count"];
      const plural = typeof count === "number" ? `${key}.${new Intl.PluralRules(id).select(count)}` : key;
      const text = catalog[plural] ?? catalog[`${key}.other`] ?? catalog[key] ?? key;
      return text.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(args?.[name] ?? ""));
    },
    Has: (key) => key in catalog,
    Locale: () => ({ id, tag: id, name: id, direction: "ltr" }),
    Number: (value) => String(value),
    Date: (ms) => String(ms),
    RelativeTime: (value, unit) => `${value} ${unit}`,
    RelativeDay: () => null,
    List: (items) => items.join(", "),
  };
}

const FIXED = [
  "Iniciando tarea",
  "Error al iniciar tarea",
  "Error al iniciar el hilo",
  "Error al iniciar el hilo en cola",
  "Error al crear worktree",
  "Error al entregar mensaje",
  "Error al enviar mensaje al hilo",
  "Proyecto en pausa",
  "Esperando dependencias...",
  "En cola...",
  "Recordatorio cancelado",
  "Procesando seguimiento",
  "Recibiendo mensaje",
  "Esperando reset de cuota (429)",
  "Resuelto",
  "Reabierto",
  "Resuelto (limpieza)",
  "Resuelto automáticamente (>7d inactivo)",
  "Verificación fallida",
  "Esperando aprobación de permiso",
  "Esperando tu respuesta a una pregunta",
  "Continuando trabajo",
  "Error en la ejecución",
  "Error del proveedor",
  "Interrumpido",
  "Sesión ausente",
  "Sesión no encontrada tras reinicio: escribe un mensaje para recuperar el hilo",
  "Interrumpido (reinicio)",
  "Hilo interrumpido tras reinicio del servidor",
  "PR lista para revisar",
  "Turno terminado",
  "PR fusionada",
  "PR cerrada",
  "CI fallando",
  "PR en cola de merge",
  "PR lista para revisar (CI verde)",
  "Auto-fix de CI en curso",
  "Archivado",
  "Límite de uso alcanzado",
  "En pausa",
  "Detenido",
  "Permiso respondido",
  "Formulario respondido",
  "Esperando fin de hilo en colisión",
  "Aislado en worktree",
  "Sesión movida al proyecto",
  "Trabajando...",
];

test("every fixed stored text is translated, and es shows it as stored", () => {
  for (const stored of FIXED) {
    for (const id of ["en", "de"]) {
      const shown = displaySubtitle(stored, translatorFor(id));
      assert.notEqual(shown, stored, `${id}: ${stored}`);
      assert.ok(!shown.startsWith("stored.") && !shown.startsWith("actions."), `${id}: missing key for ${stored}`);
    }
    assert.equal(displaySubtitle(stored, translatorFor("es")), stored);
  }
  assert.equal(displaySubtitle("Iniciando tarea", translatorFor("de")), "Aufgabe wird gestartet");
});

test("stored text with variables keeps the variable part", () => {
  const cases: Array<[string, string]> = [
    ["Esperando 1 tarea(s) en segundo plano", "Waiting for 1 background task"],
    ["Esperando 3 tarea(s) en segundo plano", "Waiting for 3 background tasks"],
    ["Verificación fallida (1/2)", "Verification failed (1/2)"],
    ["Escalado a tier deep", "Escalated to tier deep"],
    ["Pospuesto: llamar a Ana", "Snoozed: llamar a Ana"],
    ["Pospuesto (30m)", "Snoozed (30m)"],
    ["Recordatorio: llamar a Ana", "Reminder: llamar a Ana"],
    ['Recordatorio: revisar hilo "Login"', 'Reminder: check thread "Login"'],
    ["Leyendo src/index.ts", "Reading src/index.ts"],
    ["Editando docs/notes.md", "Editing docs/notes.md"],
    ['Buscando "foo bar"', 'Searching "foo bar"'],
    ["Buscando en web: node test", "Searching the web: node test"],
    ["Ejecutando pnpm test", "Running pnpm test"],
    ["⚠ Colisión en src/a.ts con Login", "⚠ Collision on src/a.ts with Login"],
    ["CI fallando en PR #12", "CI failing on PR #12"],
    ['verifyCommand "pnpm test" falló tras 2 reintentos', 'verifyCommand "pnpm test" failed after 2 retries'],
    ["Error al iniciar el hilo: boom", "Error starting the thread: boom"],
    ["Error al crear worktree aislado: boom", "Error creating the isolated worktree: boom"],
  ];
  const en = translatorFor("en");
  const es = translatorFor("es");
  for (const [stored, shown] of cases) {
    assert.equal(displaySubtitle(stored, en), shown);
    if (!stored.startsWith("Esperando 1 ")) {
      assert.notEqual(displaySubtitle(stored, translatorFor("de")), stored, stored);
    }
  }
  assert.equal(displaySubtitle("Verificación fallida (1/2)", es), "Verificación fallida (1/2)");
});

test("provider error summaries translate the label and keep the provider's message", () => {
  const de = translatorFor("de");
  for (const type of ["free-limit", "rate-limit", "quota", "budget", "payment", "auth", "unknown"]) {
    const bare = classifyProviderError({ type }).summary;
    const translated = displaySubtitle(bare, de);
    assert.notEqual(translated, bare, type);
    const withRaw = classifyProviderError({ type, message: "upstream said no" }).summary;
    assert.equal(displaySubtitle(withRaw, de), `${translated} — upstream said no`);
  }
});

test("agent-written text is left as it is", () => {
  const en = translatorFor("en");
  for (const text of [
    "Running test suite",
    "Leyendo el issue",
    "Leyendo el archivo src/x.ts",
    "Editando la función en src/x.ts",
    "Editando el README.md",
    "Iniciando tarea de migración",
    "Interrumpido por el usuario",
    "Pospuesto hasta mañana",
    "Editando Claude Folder/notes.md",
    "",
  ]) {
    assert.equal(displaySubtitle(text, en), text);
  }
  assert.equal(displaySubtitle("Iniciando tarea"), "Iniciando tarea");
});

test("every literal subtitle and waitingReason in the server has a translation", () => {
  const de = translatorFor("de");
  const missing: string[] = [];
  for (const file of fs.readdirSync(srcDir)) {
    // fsm.ts is the formal model: its transition reasons are never stored.
    if (!file.endsWith(".ts") || file.endsWith(".test.ts") || file === "fsm.ts") continue;
    const source = fs.readFileSync(path.join(srcDir, file), "utf8");
    for (const match of source.matchAll(/\b(?:subtitle|waitingReason): "([^"]+)"/g)) {
      const stored = match[1] ?? "";
      if (displaySubtitle(stored, de) === stored) missing.push(`${file}: ${stored}`);
    }
  }
  assert.deepEqual(missing, []);
});
