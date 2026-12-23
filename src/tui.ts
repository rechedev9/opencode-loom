import { Plugin } from "@opencode/plugin/tui";
import { ProjectsRpc } from "./rpc.ts";

type TuiContext = Plugin.Context;

function connectProjects(client: TuiContext["client"]) {
  return client.rpc(ProjectsRpc);
}

type ProjectsClient = ReturnType<typeof connectProjects>;
type ToastVariant = "info" | "success" | "warning" | "error";

interface SelectOption<Value> {
  readonly title: string;
  readonly description?: string;
  readonly category?: string;
  readonly value: Value;
}

interface ProjectInfo {
  readonly id: string;
  readonly name: string;
  readonly goal: string;
  readonly directory: string;
  readonly coordinatorSessionID: string;
  readonly waitingCount: number;
  readonly workingCount: number;
  readonly reviewCount: number;
  readonly totalThreads: number;
  readonly paused: boolean;
  readonly pinned: boolean;
}

interface ThreadInfo {
  readonly id: string;
  readonly sessionID: string;
  readonly title: string;
  readonly status: string;
  readonly subtitle: string;
  readonly prUrl?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly updatedAt: number;
  readonly collisionCount: number;
}

interface SnapshotInfo {
  readonly project: ProjectInfo;
  readonly threads: readonly ThreadInfo[];
}

interface AttentionEntry {
  readonly projectID: string;
  readonly projectName: string;
  readonly thread: ThreadInfo;
}

interface WorkspaceOverviewInfo {
  readonly totalProjects: number;
  readonly totalWorking: number;
  readonly totalWaiting: number;
  readonly totalReview: number;
  readonly totalQueued: number;
  readonly totalSnoozed: number;
  readonly projects: readonly ProjectInfo[];
  readonly attentionThreads: readonly AttentionEntry[];
}

type OverviewTarget =
  | { readonly kind: "project"; readonly sessionID: string }
  | { readonly kind: "thread"; readonly sessionID: string };

interface PrEntry {
  readonly project: ProjectInfo;
  readonly thread: ThreadInfo;
}

type CleanupMode = "resolve" | "delete";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && Array.isArray(value) === false;
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (isRecord(error)) {
    const message = readString(error, "message");
    if (message !== undefined && message.length > 0) return message;
  }
  return "Error desconocido";
}

function notify(
  context: TuiContext,
  message: string,
  variant: ToastVariant = "info",
  title = "OpenCode Loom",
): void {
  context.ui.toast.show({ title, message, variant });
}

function statusLabel(status: string): string {
  switch (status) {
    case "working":
      return "trabajando";
    case "waiting_on_you":
      return "esperando decisión";
    case "ready_for_review":
      return "listo para revisar";
    case "landing":
      return "aterrizando";
    case "queued":
      return "en cola";
    case "snoozed":
      return "pospuesto";
    case "idle":
      return "inactivo";
    case "resolved":
      return "resuelto";
    default:
      return status;
  }
}

function statusIcon(status: string): string {
  switch (status) {
    case "working":
      return "●";
    case "waiting_on_you":
      return "◆";
    case "ready_for_review":
      return "✓";
    case "landing":
      return "↗";
    case "queued":
      return "⏳";
    case "snoozed":
      return "⏰";
    case "idle":
      return "○";
    case "resolved":
      return "✓";
    default:
      return "·";
  }
}

function parseProject(value: unknown): ProjectInfo | undefined {
  if (isRecord(value) === false) return undefined;
  const id = readString(value, "id");
  const name = readString(value, "name");
  const coordinatorSessionID = readString(value, "coordinatorSessionID");
  if (id === undefined || name === undefined || coordinatorSessionID === undefined) {
    return undefined;
  }
  return {
    id,
    name,
    goal: readString(value, "goal") ?? "",
    directory: readString(value, "directory") ?? "",
    coordinatorSessionID,
    waitingCount: readNumber(value, "waitingCount") ?? 0,
    workingCount: readNumber(value, "workingCount") ?? 0,
    reviewCount: readNumber(value, "reviewCount") ?? 0,
    totalThreads: readNumber(value, "totalThreads") ?? 0,
    paused: value.paused === true,
    pinned: value.pinned === true,
  };
}

function parseThread(value: unknown): ThreadInfo | undefined {
  if (isRecord(value) === false) return undefined;
  const id = readString(value, "id");
  const sessionID = readString(value, "sessionID");
  if (id === undefined || sessionID === undefined) return undefined;
  const rawCollisions = value.collisions;
  const collisionCount = Array.isArray(rawCollisions) ? rawCollisions.length : 0;
  return {
    id,
    sessionID,
    title: readString(value, "title") ?? "Hilo sin título",
    status: readString(value, "status") ?? "idle",
    subtitle: readString(value, "subtitle") ?? "",
    prUrl: readString(value, "prUrl"),
    prNumber: readNumber(value, "prNumber"),
    updatedAt: readNumber(value, "updatedAt") ?? 0,
    collisionCount,
  };
}

function parseSnapshot(value: unknown): SnapshotInfo | undefined {
  if (isRecord(value) === false) return undefined;
  const project = parseProject(value.project);
  if (project === undefined) return undefined;
  const threads: ThreadInfo[] = [];
  const rawThreads = value.threads;
  if (Array.isArray(rawThreads)) {
    for (const item of rawThreads) {
      const thread = parseThread(item);
      if (thread !== undefined) threads.push(thread);
    }
  }
  return { project, threads };
}

function parseAttentionEntry(value: unknown): AttentionEntry | undefined {
  if (isRecord(value) === false) return undefined;
  const rawThread = value.thread === undefined ? value : value.thread;
  const thread = parseThread(rawThread);
  if (thread === undefined) return undefined;
  const projectID = readString(value, "projectID") ?? "";
  const projectName = readString(value, "projectName") ?? projectID;
  return { projectID, projectName, thread };
}

function parseWorkspaceOverview(value: unknown): WorkspaceOverviewInfo | undefined {
  if (isRecord(value) === false) return undefined;
  const root = isRecord(value.overview) ? value.overview : value;

  const projects: ProjectInfo[] = [];
  if (Array.isArray(root.projects)) {
    for (const item of root.projects) {
      const project = parseProject(item);
      if (project !== undefined) projects.push(project);
    }
  }

  const attentionThreads: AttentionEntry[] = [];
  if (Array.isArray(root.attentionThreads)) {
    for (const item of root.attentionThreads) {
      const entry = parseAttentionEntry(item);
      if (entry !== undefined) attentionThreads.push(entry);
    }
  }

  let fallbackWorking = 0;
  let fallbackWaiting = 0;
  let fallbackReview = 0;
  for (const project of projects) {
    fallbackWorking += project.workingCount;
    fallbackWaiting += project.waitingCount;
    fallbackReview += project.reviewCount;
  }

  return {
    totalProjects: readNumber(root, "totalProjects") ?? projects.length,
    totalWorking: readNumber(root, "totalWorking") ?? fallbackWorking,
    totalWaiting: readNumber(root, "totalWaiting") ?? fallbackWaiting,
    totalReview: readNumber(root, "totalReview") ?? fallbackReview,
    totalQueued: readNumber(root, "totalQueued") ?? 0,
    totalSnoozed: readNumber(root, "totalSnoozed") ?? 0,
    projects,
    attentionThreads,
  };
}

async function loadProjects(rpc: ProjectsClient): Promise<ProjectInfo[]> {
  const result: unknown = await rpc.listProjects({});
  if (isRecord(result) === false) return [];
  const rawProjects = result.projects;
  if (Array.isArray(rawProjects) === false) return [];
  const projects: ProjectInfo[] = [];
  for (const item of rawProjects) {
    const project = parseProject(item);
    if (project !== undefined) projects.push(project);
  }
  return projects;
}

async function loadSnapshot(rpc: ProjectsClient, projectID: string): Promise<SnapshotInfo | undefined> {
  const result: unknown = await rpc.getProject({ projectID });
  if (isRecord(result) === false) return undefined;
  const snapshot = result.snapshot;
  if (snapshot === null || snapshot === undefined) return undefined;
  return parseSnapshot(snapshot);
}

function currentDirectory(context: TuiContext): string {
  if (context.location !== undefined) return context.location.directory;
  try {
    return context.data.location.default().directory;
  } catch {
    return "";
  }
}

function openSession(context: TuiContext, sessionID: string): void {
  if (context.ui.tabs.enabled()) {
    if (context.ui.tabs.focus(sessionID)) return;
  }
  context.ui.router.navigate({ type: "session", sessionID });
}

function projectSummaryLine(project: ProjectInfo, snapshot: SnapshotInfo | undefined): string {
  if (snapshot !== undefined) {
    const active = snapshot.threads.filter((thread) => thread.status !== "resolved");
    const waiting = active.filter((thread) => thread.status === "waiting_on_you").length;
    const working = active.filter((thread) => thread.status === "working").length;
    const review = active.filter((thread) => thread.status === "ready_for_review").length;
    const parts = [`${active.length} activo(s)`];
    if (waiting > 0) parts.push(`${waiting} esperando`);
    if (working > 0) parts.push(`${working} trabajando`);
    if (review > 0) parts.push(`${review} en revisión`);
    return parts.join(" · ");
  }
  const parts: string[] = [];
  if (project.waitingCount > 0) parts.push(`${project.waitingCount} esperando`);
  if (project.workingCount > 0) parts.push(`${project.workingCount} trabajando`);
  if (project.reviewCount > 0) parts.push(`${project.reviewCount} en revisión`);
  if (parts.length === 0) return `${project.totalThreads} hilo(s)`;
  return parts.join(" · ");
}

async function runSafely(
  context: TuiContext,
  label: string,
  task: () => Promise<void>,
): Promise<void> {
  try {
    await task();
  } catch (error) {
    notify(context, `${label}: ${errorMessage(error)}`, "error");
  }
}

async function listProjectsAndThreads(context: TuiContext, rpc: ProjectsClient): Promise<void> {
  const projects = await loadProjects(rpc);
  if (projects.length === 0) {
    notify(context, "No hay proyectos todavía. Usa «Loom: Nuevo proyecto rápido».", "info");
    return;
  }

  const entries = await Promise.all(
    projects.map(async (project) => ({ project, snapshot: await loadSnapshot(rpc, project.id) })),
  );

  const options: Array<SelectOption<OverviewTarget>> = [];
  for (const entry of entries) {
    const { project, snapshot } = entry;
    const threads = snapshot === undefined ? [] : snapshot.threads.filter((thread) => thread.status !== "resolved");
    const prefix = project.paused ? "⏸" : "📁";
    const detail = project.goal.trim().length > 0 ? project.goal : project.directory;
    options.push({
      title: `${prefix} ${project.name}`,
      description: `${projectSummaryLine(project, snapshot)}${detail.length > 0 ? ` · ${detail}` : ""}`,
      category: "Proyectos",
      value: { kind: "project", sessionID: project.coordinatorSessionID },
    });
    for (const thread of threads) {
      const description = [statusLabel(thread.status), thread.subtitle, thread.prUrl]
        .filter((part) => typeof part === "string" && part.length > 0)
        .join(" · ");
      options.push({
        title: `  ${statusIcon(thread.status)} ${thread.title}`,
        description,
        category: project.name,
        value: { kind: "thread", sessionID: thread.sessionID },
      });
    }
  }

  const selected = await context.ui.dialog.select<OverviewTarget>({
    title: "Proyectos e hilos activos",
    placeholder: "Filtrar proyecto o hilo…",
    options,
  });
  if (selected === undefined) return;
  openSession(context, selected.sessionID);
}

async function openMissionControl(context: TuiContext, rpc: ProjectsClient): Promise<void> {
  const result: unknown = await rpc.getWorkspaceOverview({});
  const overview = parseWorkspaceOverview(result);
  if (overview === undefined || overview.totalProjects === 0) {
    notify(
      context,
      "No hay proyectos todavía. Usa «Loom: Nuevo proyecto rápido».",
      "info",
      "Mission Control",
    );
    return;
  }

  const summaryParts = [
    `${overview.totalProjects} proyecto(s)`,
    `${overview.totalWaiting} esperando`,
    `${overview.totalReview} en revisión`,
    `${overview.totalWorking} trabajando`,
  ];
  if (overview.totalQueued > 0) summaryParts.push(`${overview.totalQueued} en cola`);
  if (overview.totalSnoozed > 0) summaryParts.push(`${overview.totalSnoozed} pospuesto(s)`);
  notify(
    context,
    summaryParts.join(" · "),
    overview.totalWaiting > 0 ? "warning" : "info",
    "Mission Control",
  );

  const options: Array<SelectOption<OverviewTarget>> = [];
  for (const entry of overview.attentionThreads) {
    const thread = entry.thread;
    const details: string[] = [statusLabel(thread.status)];
    if (thread.subtitle.length > 0) details.push(thread.subtitle);
    if (thread.collisionCount > 0) details.push(`⚠ ${thread.collisionCount} colisión(es)`);
    if (thread.prUrl !== undefined && thread.prUrl.length > 0) details.push(thread.prUrl);
    options.push({
      title: `${statusIcon(thread.status)} ${thread.title}`,
      description: `${entry.projectName} · ${details.join(" · ")}`,
      category: "Esperan atención",
      value: { kind: "thread", sessionID: thread.sessionID },
    });
  }
  for (const project of overview.projects) {
    options.push({
      title: `${project.paused ? "⏸" : "📁"} ${project.name}`,
      description: projectSummaryLine(project, undefined),
      category: "Proyectos",
      value: { kind: "project", sessionID: project.coordinatorSessionID },
    });
  }

  const selected = await context.ui.dialog.select<OverviewTarget>({
    title: `Mission Control (${overview.attentionThreads.length} esperan atención)`,
    placeholder: "Filtrar proyecto o hilo…",
    options,
  });
  if (selected === undefined) return;
  openSession(context, selected.sessionID);
}

function handoffPreview(markdown: string): string {
  const maxChars = 1400;
  if (markdown.length <= maxChars) return markdown;
  return `${markdown.slice(0, maxChars).trimEnd()}\n… (vista previa truncada)`;
}

async function exportHandoff(context: TuiContext, rpc: ProjectsClient): Promise<void> {
  const projects = await loadProjects(rpc);
  if (projects.length === 0) {
    notify(context, "No hay proyectos para exportar.", "info", "Exportar handoff");
    return;
  }

  const projectOptions: Array<SelectOption<ProjectInfo>> = projects.map((project) => ({
    title: project.name,
    description: project.goal.trim().length > 0 ? project.goal : project.directory,
    value: project,
  }));
  const project = await context.ui.dialog.select<ProjectInfo>({
    title: "Exportar handoff · Proyecto",
    placeholder: "Filtrar proyecto…",
    options: projectOptions,
  });
  if (project === undefined) return;

  const result: unknown = await rpc.exportProjectHandoff({ projectID: project.id });
  if (isRecord(result) === false) {
    notify(context, "No se pudo generar el handoff.", "error", "Exportar handoff");
    return;
  }
  const markdown = readString(result, "markdown") ?? "";
  const suggestedFilename = readString(result, "suggestedFilename") ?? "HANDOFF.md";
  if (markdown.trim().length === 0) {
    notify(context, `El handoff de «${project.name}» salió vacío.`, "warning");
    return;
  }
  const lineCount = markdown.split(/\r?\n/).length;
  notify(
    context,
    `HANDOFF listo: ${suggestedFilename} (${lineCount} línea(s)).`,
    "success",
    "Exportar handoff",
  );
  await context.ui.dialog.alert({
    title: `HANDOFF.md · ${project.name}`,
    message: `${suggestedFilename} (${lineCount} línea(s)) — guarda este contenido como archivo:\n\n${handoffPreview(markdown)}`,
  });
}

async function cleanupInactiveThreads(context: TuiContext, rpc: ProjectsClient): Promise<void> {
  const projects = await loadProjects(rpc);
  if (projects.length === 0) {
    notify(context, "No hay proyectos que limpiar.", "info");
    return;
  }

  const projectOptions: Array<SelectOption<ProjectInfo>> = projects.map((project) => ({
    title: project.name,
    description: `${projectSummaryLine(project, undefined)}${project.goal.length > 0 ? ` · ${project.goal}` : ""}`,
    value: project,
  }));
  const project = await context.ui.dialog.select<ProjectInfo>({
    title: "Limpiar hilos inactivos · Proyecto",
    placeholder: "Filtrar proyecto…",
    options: projectOptions,
  });
  if (project === undefined) return;

  const mode = await context.ui.dialog.select<CleanupMode>({
    title: "Limpiar hilos inactivos · Modo",
    options: [
      {
        title: "Resolver hilos inactivos",
        description: "Marca como resueltos los hilos idle/resolved de más de 24 h y limpia sus worktrees",
        value: "resolve",
      },
      {
        title: "Eliminar hilos inactivos",
        description: "Borra del store los hilos idle/resolved de más de 24 h",
        value: "delete",
      },
    ],
    current: "resolve",
  });
  if (mode === undefined) return;

  const action = mode === "delete" ? "Eliminar" : "Resolver";
  const confirmed = await context.ui.dialog.confirm({
    title: "Confirmar limpieza",
    message: `${action} los hilos idle/resolved con más de 24 h de «${project.name}»?`,
    label: { confirm: action, cancel: "Cancelar" },
  });
  if (confirmed !== true) return;

  const result: unknown = await rpc.cleanupThreads({
    projectID: project.id,
    statuses: ["idle", "resolved"],
    mode,
    olderThanHours: 24,
  });
  const affected = isRecord(result) ? readNumber(result, "affected") ?? 0 : 0;
  if (affected === 0) {
    notify(context, `No había hilos inactivos que limpiar en «${project.name}».`, "info");
    return;
  }
  const pastParticiple = mode === "delete" ? "eliminado(s)" : "resuelto(s)";
  notify(context, `${affected} hilo(s) ${pastParticiple} en «${project.name}».`, "success");
}

async function createProjectQuick(context: TuiContext, rpc: ProjectsClient): Promise<void> {
  const name = await context.ui.dialog.prompt({
    title: "Nuevo proyecto",
    description: "Nombre del proyecto",
    placeholder: "Mi proyecto",
  });
  if (name === undefined || name.trim().length === 0) return;

  const goal = await context.ui.dialog.prompt({
    title: "Objetivo del proyecto",
    description: "¿Qué quieres conseguir? (opcional)",
    placeholder: "Objetivo del proyecto…",
  });
  if (goal === undefined) return;

  const directoryDefault = currentDirectory(context);
  const directory = await context.ui.dialog.prompt({
    title: "Directorio del proyecto",
    description: "Ruta local del repositorio (opcional, vacío usa el directorio actual)",
    placeholder: directoryDefault,
    value: directoryDefault,
  });
  if (directory === undefined) return;

  const input: { name: string; goal: string; directory?: string } = {
    name: name.trim(),
    goal: goal.trim(),
  };
  const trimmedDirectory = directory.trim();
  if (trimmedDirectory.length > 0) input.directory = trimmedDirectory;

  const result: unknown = await rpc.createProject(input);
  let created: ProjectInfo | undefined;
  if (isRecord(result)) {
    const snapshot = result.snapshot;
    if (isRecord(snapshot)) {
      created = parseProject(snapshot.project);
    }
  }
  const displayName = created === undefined ? name.trim() : created.name;
  notify(context, `Proyecto «${displayName}» creado.`, "success");

  if (created === undefined) return;
  const open = await context.ui.dialog.confirm({
    title: "Abrir Coordinator",
    message: `¿Abrir el chat del Coordinator de «${created.name}»?`,
    label: { confirm: "Abrir", cancel: "Quedarme aquí" },
  });
  if (open === true) openSession(context, created.coordinatorSessionID);
}

async function refreshPrStatus(context: TuiContext, rpc: ProjectsClient): Promise<void> {
  const projects = await loadProjects(rpc);
  if (projects.length === 0) {
    notify(context, "No hay proyectos con PRs todavía.", "info");
    return;
  }

  const entries = await Promise.all(
    projects.map(async (project) => ({ project, snapshot: await loadSnapshot(rpc, project.id) })),
  );

  const prEntries: PrEntry[] = [];
  for (const entry of entries) {
    if (entry.snapshot === undefined) continue;
    for (const thread of entry.snapshot.threads) {
      if (thread.prUrl !== undefined && thread.prUrl.length > 0) {
        prEntries.push({ project: entry.project, thread });
      }
    }
  }
  if (prEntries.length === 0) {
    notify(context, "Ningún hilo tiene PR vinculado todavía.", "info");
    return;
  }

  const options: Array<SelectOption<PrEntry>> = prEntries.map((entry) => {
    const numberPrefix = entry.thread.prNumber !== undefined ? `#${entry.thread.prNumber} ` : "";
    const url = entry.thread.prUrl ?? "";
    return {
      title: `${numberPrefix}${entry.thread.title}`,
      description: `${entry.project.name} · ${statusLabel(entry.thread.status)} · ${url}`,
      category: entry.project.name,
      value: entry,
    };
  });

  const selected = await context.ui.dialog.select<PrEntry>({
    title: `Estado de PRs (${prEntries.length})`,
    placeholder: "Filtrar PR…",
    options,
  });
  if (selected === undefined) return;
  openSession(context, selected.thread.sessionID);
  if (selected.thread.prUrl !== undefined) {
    notify(context, selected.thread.prUrl, "info", `PR de «${selected.thread.title}»`);
  }
}

export default Plugin.define({
  id: "opencode-loom-tui",
  setup(context) {
    const rpc = connectProjects(context.client);
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "opencode-loom.projects",
          title: "Loom: Proyectos e hilos activos",
          description: "Lista proyectos de opencode-loom y sus hilos activos; abre uno",
          group: "OpenCode Loom",
          palette: true,
          bind: false,
          slash: { name: "loom-projects" },
          run: () => runSafely(context, "Proyectos", () => listProjectsAndThreads(context, rpc)),
        },
        {
          id: "opencode-loom.inbox",
          title: "Loom: Mission Control (/loom-inbox)",
          description: "Resumen global de todos los proyectos e hilos que esperan atención",
          group: "OpenCode Loom",
          palette: true,
          bind: false,
          slash: { name: "loom-inbox" },
          run: () => runSafely(context, "Mission Control", () => openMissionControl(context, rpc)),
        },
        {
          id: "opencode-loom.handoff",
          title: "Loom: Exportar handoff (/loom-handoff)",
          description: "Genera HANDOFF.md con el estado, hilos y decisiones pendientes del proyecto",
          group: "OpenCode Loom",
          palette: true,
          bind: false,
          slash: { name: "loom-handoff" },
          run: () => runSafely(context, "Handoff", () => exportHandoff(context, rpc)),
        },
        {
          id: "opencode-loom.cleanup",
          title: "Loom: Limpiar hilos inactivos",
          description: "Resuelve o elimina hilos idle/resolved antiguos de un proyecto",
          group: "OpenCode Loom",
          palette: true,
          bind: false,
          slash: { name: "loom-cleanup" },
          run: () => runSafely(context, "Limpieza", () => cleanupInactiveThreads(context, rpc)),
        },
        {
          id: "opencode-loom.new-project",
          title: "Loom: Nuevo proyecto rápido",
          description: "Crea un proyecto de opencode-loom desde la TUI",
          group: "OpenCode Loom",
          palette: true,
          bind: false,
          slash: { name: "loom-new" },
          run: () => runSafely(context, "Nuevo proyecto", () => createProjectQuick(context, rpc)),
        },
        {
          id: "opencode-loom.prs",
          title: "Loom: Refrescar estado de PRs",
          description: "Relee los hilos con PR vinculado y abre su sesión",
          group: "OpenCode Loom",
          palette: true,
          bind: false,
          run: () => runSafely(context, "PRs", () => refreshPrStatus(context, rpc)),
        },
      ],
    }));
  },
});
