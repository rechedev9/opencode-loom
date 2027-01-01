// Display-time translation of the fixed texts the server stores in a thread's
// `subtitle` and `waitingReason`. Stored data stays Spanish; anything not listed
// here (above all, agent-written status lines) is shown unchanged.
import type { Translator } from "./i18n.ts";

const EXACT: ReadonlyMap<string, string> = new Map([
  ["Iniciando tarea", "stored.startingTask"],
  ["Error al iniciar tarea", "stored.taskStartError"],
  ["Error al iniciar el hilo", "stored.threadStartError"],
  ["Error al iniciar el hilo en cola", "stored.queuedThreadStartError"],
  ["Error al crear worktree", "stored.worktreeError"],
  ["Error al entregar mensaje", "stored.deliveryError"],
  ["Error al enviar mensaje al hilo", "stored.sendError"],
  ["Proyecto en pausa", "stored.projectPaused"],
  ["Esperando dependencias...", "stored.waitingDependencies"],
  ["En cola...", "stored.queued"],
  ["Recordatorio cancelado", "stored.reminderCancelled"],
  ["Procesando seguimiento", "stored.processingFollowUp"],
  ["Recibiendo mensaje", "stored.receivingMessage"],
  ["Esperando reset de cuota (429)", "stored.quotaReset"],
  ["Resuelto", "actions.subtitleResolved"],
  ["Reabierto", "actions.subtitleReopened"],
  ["Resuelto (limpieza)", "stored.resolvedCleanup"],
  ["Resuelto automáticamente (>7d inactivo)", "stored.resolvedAuto"],
  ["Verificación fallida", "stored.verificationFailed"],
  ["Esperando aprobación de permiso", "stored.awaitingPermission"],
  ["Esperando tu respuesta a una pregunta", "stored.awaitingAnswer"],
  ["Continuando trabajo", "stored.continuing"],
  ["Error en la ejecución", "stored.executionError"],
  ["Error del proveedor", "stored.providerError"],
  ["Interrumpido", "stored.interrupted"],
  ["Sesión ausente", "stored.sessionMissing"],
  ["Sesión no encontrada tras reinicio: escribe un mensaje para recuperar el hilo", "stored.sessionNotFound"],
  ["Interrumpido (reinicio)", "stored.interruptedRestart"],
  ["Hilo interrumpido tras reinicio del servidor", "stored.threadInterruptedRestart"],
  ["PR lista para revisar", "stored.prReady"],
  ["Turno terminado", "stored.turnFinished"],
  ["PR fusionada", "stored.prMerged"],
  ["PR cerrada", "stored.prClosed"],
  ["CI fallando", "stored.ciFailing"],
  ["PR en cola de merge", "stored.prMergeQueue"],
  ["PR lista para revisar (CI verde)", "stored.prReadyCiGreen"],
  ["Auto-fix de CI en curso", "stored.ciAutoFix"],
  ["Archivado", "stored.archived"],
  ["Límite de uso alcanzado", "stored.usageLimit"],
  ["En pausa", "stored.paused"],
  ["Detenido", "stored.stopped"],
  ["Permiso respondido", "stored.permissionAnswered"],
  ["Formulario respondido", "stored.formAnswered"],
  ["Esperando fin de hilo en colisión", "stored.awaitingCollision"],
  ["Aislado en worktree", "stored.isolated"],
  ["Sesión movida al proyecto", "stored.sessionMoved"],
  ["Trabajando...", "stored.working"],
  ["Límite de uso gratuito del modelo agotado: cambia de modelo", "stored.freeLimit"],
  ["Límite de peticiones del proveedor (429): espera o cambia de modelo", "stored.rateLimit"],
  ["Cuota del modelo agotada: cambia de modelo", "stored.quota"],
  ["Presupuesto de la cuenta agotado", "stored.budget"],
  ["Sin saldo en el proveedor (402): recarga créditos o cambia de modelo", "stored.payment"],
  ["Error de autenticación con el proveedor", "stored.auth"],
]);

/** Provider error labels (src/errors.ts), stored as `label` or `label — provider message`. */
const ERROR_LABELS: readonly string[] = [
  "Error del proveedor",
  "Límite de uso gratuito del modelo agotado: cambia de modelo",
  "Límite de peticiones del proveedor (429): espera o cambia de modelo",
  "Cuota del modelo agotada: cambia de modelo",
  "Presupuesto de la cuenta agotado",
  "Sin saldo en el proveedor (402): recarga créditos o cambia de modelo",
  "Error de autenticación con el proveedor",
];

interface Pattern {
  readonly expression: RegExp;
  readonly key: string;
  readonly names: readonly string[];
}

// Only space-free paths with a slash or an extension: agent sentences such as
// "Leyendo el archivo src/x.ts" stay untouched, at the price of leaving a path
// with a space in it Spanish.
const PATH = "((?:[^/\\s]*/[^/\\s]+)|[^/\\s]+\\.\\w+)";

const PATTERNS: readonly Pattern[] = [
  { expression: /^Esperando (\d+) tarea\(s\) en segundo plano$/, key: "stored.backgroundTasks", names: ["count"] },
  { expression: /^Verificación fallida \((\d+)\/2\)$/, key: "stored.verificationAttempt", names: ["attempt"] },
  { expression: /^Escalado a tier (\S+)$/, key: "stored.escalated", names: ["tier"] },
  { expression: /^Pospuesto: (.*)$/, key: "stored.snoozedNote", names: ["note"] },
  { expression: /^Pospuesto \((\d+)m\)$/, key: "stored.snoozedMinutes", names: ["minutes"] },
  { expression: /^Recordatorio: revisar hilo "(.*)"$/, key: "stored.reminderThread", names: ["title"] },
  { expression: /^Recordatorio: (.*)$/, key: "stored.reminder", names: ["note"] },
  { expression: new RegExp(`^Leyendo ${PATH}$`), key: "stored.reading", names: ["path"] },
  { expression: new RegExp(`^Editando ${PATH}$`), key: "stored.editing", names: ["path"] },
  { expression: /^Buscando "(.*)"$/, key: "stored.searching", names: ["pattern"] },
  { expression: /^Buscando en web: (.*)$/, key: "stored.searchingWeb", names: ["query"] },
  // A command cannot be told apart from prose: an agent's Spanish
  // "Ejecutando …" line is translated the same way.
  { expression: /^Ejecutando ([\s\S]*)$/, key: "stored.running", names: ["command"] },
  { expression: /^⚠ Colisión en (.+?) con (.*)$/, key: "stored.collision", names: ["path", "title"] },
  { expression: /^CI fallando en (PR(?: #\d+)?)$/, key: "stored.ciFailingOn", names: ["pr"] },
  { expression: /^verifyCommand "([\s\S]*)" falló tras (\d+) reintentos$/, key: "stored.verifyExhausted", names: ["command", "count"] },
  { expression: /^Error al iniciar el hilo: ([\s\S]*)$/, key: "stored.threadStartErrorReason", names: ["reason"] },
  { expression: /^Error al crear worktree aislado: ([\s\S]*)$/, key: "stored.worktreeErrorReason", names: ["reason"] },
];

export function displaySubtitle(stored: string, translator?: Translator): string {
  if (!translator) return stored;
  const exact = EXACT.get(stored);
  if (exact) return translator.T(exact);

  for (const label of ERROR_LABELS) {
    const key = EXACT.get(label);
    if (key && stored.startsWith(`${label} — `)) return `${translator.T(key)}${stored.slice(label.length)}`;
  }

  for (const { expression, key, names } of PATTERNS) {
    const match = expression.exec(stored);
    if (!match) continue;
    const args: Record<string, string | number> = {};
    names.forEach((name, index) => {
      const value = match[index + 1] ?? "";
      // A numeric `count` selects the plural form.
      args[name] = name === "count" ? Number(value) : value;
    });
    return translator.T(key, args);
  }

  return stored;
}
