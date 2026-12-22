import plugin from "@opencode/plugin";
import ui from "@opencode/ui";

type ThreadStatus =
  | "waiting_on_you"
  | "ready_for_review"
  | "working"
  | "landing"
  | "idle"
  | "resolved";

interface ProjectSummary {
  id: string;
  name: string;
  goal: string;
  directory: string;
  coordinatorSessionID: string;
  pinned: boolean;
  paused: boolean;
  waitingCount: number;
  workingCount: number;
  reviewCount: number;
  totalThreads: number;
  updatedAt: number;
}

interface ThreadRecord {
  id: string;
  projectID: string;
  sessionID: string;
  title: string;
  goal: string;
  status: ThreadStatus;
  subtitle: string;
  waitingReason?: string;
  directory: string;
  worktreeDirectory?: string;
  branch?: string;
  prUrl?: string;
  prNumber?: number;
  createdAt: number;
  updatedAt: number;
}

interface MemoryEntry {
  key: string;
  content: string;
  updatedAt: number;
}

interface ArtifactRecord {
  id: string;
  title: string;
  path: string;
  summary: string;
  createdAt: number;
}

interface ContextItem {
  id: string;
  kind: "repo" | "folder" | "file" | "url";
  label: string;
  target: string;
}

interface ProjectSnapshot {
  project: {
    id: string;
    name: string;
    goal: string;
    directory: string;
    coordinatorSessionID: string;
    instructions: string;
    pinned: boolean;
    paused: boolean;
    contextItems: ContextItem[];
    memory: MemoryEntry[];
    artifacts: ArtifactRecord[];
  };
  threads: ThreadRecord[];
}

const GROUP_ORDER: Array<{ status: ThreadStatus; label: string; tone: "warning" | "info" | "accent" | "success" | "neutral" }> = [
  { status: "waiting_on_you", label: "Esperando tu respuesta", tone: "warning" },
  { status: "ready_for_review", label: "Listos para revisar", tone: "success" },
  { status: "working", label: "Trabajando", tone: "accent" },
  { status: "landing", label: "Integrando", tone: "info" },
  { status: "idle", label: "Inactivos", tone: "neutral" },
  { status: "resolved", label: "Resueltos", tone: "neutral" },
];

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "ahora";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h`;
  return `${Math.floor(diffHours / 24)}d`;
}

function unwrapRpc(json: unknown): object | undefined {
  if (typeof json !== "object" || json === null) return undefined;
  const output = Reflect.get(json, "output");
  if (typeof output === "object" && output !== null) {
    return output;
  }
  return json;
}

function isProjectSnapshot(value: unknown): value is ProjectSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const project = Reflect.get(value, "project");
  const threads = Reflect.get(value, "threads");
  return (
    typeof project === "object" &&
    project !== null &&
    typeof Reflect.get(project, "coordinatorSessionID") === "string" &&
    Array.isArray(threads)
  );
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const Sessions = ctx.GetService("Sessions");
  const Tabs = ctx.GetService("Tabs");
  const Layout = ctx.GetService("Layout");
  const Dialog = ctx.GetService("Dialog");
  const Toast = ctx.GetService("Toast");
  const changed = ctx.CreateSignal();

  let projects: ProjectSummary[] = [];
  const snapshotsBySession = new Map<string, ProjectSnapshot>();
  let activeTab: "threads" | "context" = "threads";
  const filterEditor = ctx.CreateEditor("");
  const nameEditor = ctx.CreateEditor("");
  const goalEditor = ctx.CreateEditor("");
  const directoryEditor = ctx.CreateEditor("");
  const instructionsEditor = ctx.CreateEditor("");
  let creatingProject = false;

  function applySessionOwnership(snapshot: ProjectSnapshot): void {
    Sessions.SetOwner(snapshot.project.coordinatorSessionID, {
      badge: "Proyecto",
      hideFromList: false,
    });
    for (const thread of snapshot.threads) {
      Sessions.SetOwner(thread.sessionID, {
        badge: snapshot.project.name,
        hideFromList: true,
      });
    }
  }

  function refreshAll(): void {
    if (!Server.IsLive()) return;
    task.spawn(async () => {
      const listRes = await Server.RpcAsync<unknown>("projects", "listProjects", {});
      const listData = unwrapRpc(listRes.json);
      const rawProjects = listData ? Reflect.get(listData, "projects") : undefined;
      if (listRes.ok && Array.isArray(rawProjects)) {
        projects = rawProjects;
      }

      const routed = Sessions.Routed();
      if (routed) {
        const snapRes = await Server.RpcAsync<unknown>("projects", "getProject", {
          sessionID: routed.id,
        });
        const snapData = unwrapRpc(snapRes.json);
        const rawSnap = snapData ? Reflect.get(snapData, "snapshot") : undefined;
        if (snapRes.ok && isProjectSnapshot(rawSnap)) {
          const snap = rawSnap;
          snapshotsBySession.set(snap.project.coordinatorSessionID, snap);
          for (const thread of snap.threads) {
            snapshotsBySession.set(thread.sessionID, snap);
          }
          applySessionOwnership(snap);
        }
      }
      changed.Fire();
    });
  }

  function openProject(project: ProjectSummary): void {
    Tabs.Open({ sessionId: project.coordinatorSessionID, focus: true });
    Layout.OpenPanel("overview");
    refreshAll();
  }

  function openThread(thread: ThreadRecord): void {
    Tabs.Open({ sessionId: thread.sessionID, focus: true });
  }

  Server.Connected.Connect((connected) => {
    if (connected) refreshAll();
  });

  Server.OnEvent("rpc.projects.", { allServers: true }).Connect(() => {
    refreshAll();
  });

  Sessions.RoutedChanged.Connect(() => {
    refreshAll();
  });

  ctx.AddCommand({
    id: "new",
    title: "Proyectos: Nuevo proyecto",
    slash: { name: "new-project" },
    run: () => {
      nameEditor.SetText("");
      goalEditor.SetText("");
      directoryEditor.SetText("");
      instructionsEditor.SetText("");
      Dialog.Open("new-project");
    },
  });

  ctx.AddCommand({
    id: "overview",
    title: "Proyectos: Abrir panel de hilos",
    bind: "mod+shift+p",
    run: () => Layout.TogglePanel("overview"),
  });

  ctx.AddDialog({
    id: "new-project",
    title: "Nuevo proyecto",
    size: "medium",
    render: (view) =>
      view.Memo(
        "new-project-dialog",
        `${changed.Version()}:${creatingProject}:${nameEditor.Version()}:${goalEditor.Version()}:${directoryEditor.Version()}:${instructionsEditor.Version()}`,
        () =>
          ui.col({ w: "full", pad: 16, gap: 12 }, [
            ui.text("Nombre del proyecto", { size: 12, weight: "medium" }),
            ui.field({
              key: "project-name",
              editor: nameEditor,
              placeholder: "Ej. ClipHub",
            }),
            ui.text("Objetivo principal (opcional)", { size: 12, weight: "medium" }),
            ui.field({
              key: "project-goal",
              editor: goalEditor,
              placeholder: "Ej. Coordinar issues, PRs y mejoras de ClipHub",
            }),
            ui.text("Carpeta del repositorio (opcional, usa el workspace actual si se deja vacía)", {
              size: 12,
              weight: "medium",
            }),
            ui.field({
              key: "project-dir",
              editor: directoryEditor,
              placeholder: "C:\\Users\\...\\mi-repo",
            }),
            ui.text("Instrucciones permanentes para todos los hilos", { size: 12, weight: "medium" }),
            ui.field({
              key: "project-instructions",
              editor: instructionsEditor,
              placeholder: "Reglas de ramas, tests obligatorios, convenciones...",
              multiline: true,
            }),
            ui.row({ w: "full", justify: "end", gap: 8 }, [
              ui.button({
                text: "Cancelar",
                variant: "ghost",
                onPress: view.Handler(() => Dialog.Close()),
              }),
              ui.button({
                text: creatingProject ? "Creando..." : "Crear proyecto",
                disabled: creatingProject,
                onPress: view.Handler(() => {
                  const name = nameEditor.Text().trim();
                  if (!name) {
                    Toast.Show({ title: "Escribe un nombre para el proyecto" });
                    return;
                  }
                  creatingProject = true;
                  changed.Fire();
                  task.spawn(async () => {
                    const res = await Server.RpcAsync<unknown>("projects", "createProject", {
                      name,
                      goal: goalEditor.Text().trim() || undefined,
                      directory: directoryEditor.Text().trim() || undefined,
                      instructions: instructionsEditor.Text().trim() || undefined,
                      pinned: true,
                    });
                    const data = unwrapRpc(res.json);
                    const rawSnap = data ? Reflect.get(data, "snapshot") : undefined;
                    creatingProject = false;
                    if (res.ok && isProjectSnapshot(rawSnap)) {
                      const snap = rawSnap;
                      snapshotsBySession.set(snap.project.coordinatorSessionID, snap);
                      applySessionOwnership(snap);
                      Dialog.Close();
                      Tabs.Open({ sessionId: snap.project.coordinatorSessionID, focus: true });
                      Layout.OpenPanel("overview");
                      refreshAll();
                    } else {
                      Toast.Show({ title: res.error ?? "No se pudo crear el proyecto" });
                      changed.Fire();
                    }
                  });
                }),
              }),
            ]),
          ]),
      ),
  });

  ctx.AddSlot({
    id: "projects-sidebar",
    at: "sidebar.section",
    order: 5,
    render: (view) =>
      view.Memo("sidebar-projects", `${changed.Version()}:${projects.length}`, () =>
        ui.col({ w: "full", px: 8, py: 6, gap: 4 }, [
          ui.row({ w: "full", align: "center", justify: "between", px: 4 }, [
            ui.text("Proyectos", { size: 11, weight: "semibold", color: "text-weak" }),
            ui.button({
              text: "+",
              size: "small",
              variant: "ghost",
              onPress: view.Handler(() => {
                nameEditor.SetText("");
                goalEditor.SetText("");
                directoryEditor.SetText("");
                instructionsEditor.SetText("");
                Dialog.Open("new-project");
              }),
            }),
          ]),
          ...(projects.length === 0
            ? [
                ui.text("Sin proyectos todavía", {
                  size: 11,
                  color: "text-weak",
                }),
              ]
            : projects.map((project) =>
                ui.button({
                  key: project.id,
                  text:
                    project.waitingCount > 0
                      ? `${project.name} (${project.waitingCount})`
                      : project.workingCount > 0
                        ? `${project.name} · ${project.workingCount}`
                        : project.name,
                  variant: "ghost",
                  onPress: view.Handler(() => openProject(project)),
                }),
              )),
        ]),
      ),
  });

  ctx.AddSlot({
    id: "project-header",
    at: "session.header",
    order: 10,
    render: (view, props) => {
      const version = changed.Version();
      if (!props.sessionId) return null;
      const snap = snapshotsBySession.get(props.sessionId);
      if (!snap) return null;
      const isWorker = props.sessionId !== snap.project.coordinatorSessionID;
      return view.Memo("project-header", `${props.sessionId}:${version}`, () =>
        ui.row({ w: "full", px: 12, py: 4, align: "center", justify: "between", fill: "surface-1" }, [
          ui.row({ align: "center", gap: 8 }, [
            ui.badge({ text: isWorker ? "Hilo" : "Proyecto", variant: "accent" }),
            ui.text(snap.project.name, { size: 12, weight: "semibold" }),
            ...(snap.project.goal
              ? [ui.text(snap.project.goal, { size: 11, color: "text-weak" })]
              : []),
          ]),
          ui.row({ align: "center", gap: 6 }, [
            ...(isWorker
              ? [
                  ui.button({
                    text: "Volver al coordinador",
                    size: "small",
                    variant: "ghost",
                    onPress: view.Handler(() => {
                      Tabs.Open({ sessionId: snap.project.coordinatorSessionID, focus: true });
                      Layout.OpenPanel("overview");
                    }),
                  }),
                ]
              : []),
            ui.button({
              text: "Hilos",
              size: "small",
              variant: "ghost",
              onPress: view.Handler(() => Layout.TogglePanel("overview")),
            }),
          ]),
        ]),
      );
    },
  });

  ctx.AddPanel({
    id: "overview",
    title: "Hilos",
    description: "Hilos paralelos, contexto y artefactos del proyecto",
    first: true,
    width: 360,
    enabled: true,
    tabTitle: (sessionId) => {
      void changed.Version();
      const snap = snapshotsBySession.get(sessionId);
      if (!snap) return "Hilos";
      const waiting = snap.threads.filter((t) => t.status === "waiting_on_you").length;
      const working = snap.threads.filter((t) => t.status === "working").length;
      if (waiting > 0) return `Hilos (${waiting})`;
      if (working > 0) return `Hilos · ${working}`;
      return "Hilos";
    },
    render: (view, props) => {
      const version = changed.Version();
      const snap = snapshotsBySession.get(props.sessionId);
      const filterText = filterEditor.Text();
      return view.Memo(
        "overview-panel",
        `${props.sessionId}:${activeTab}:${filterEditor.Version()}:${version}:${projects.length}`,
        () => {
          if (!snap) {
            return ui.col({ w: "full", pad: 16, gap: 10 }, [
              ui.text("Proyectos", { size: 13, weight: "semibold" }),
              ui.text("Esta sesión no pertenece a un proyecto. Abre uno o crea uno nuevo:", {
                size: 12,
                color: "text-weak",
              }),
              ...projects.map((project) =>
                ui.button({
                  key: project.id,
                  text: `${project.name} (${project.workingCount} activos · ${project.waitingCount} esperando)`,
                  variant: "ghost",
                  onPress: view.Handler(() => openProject(project)),
                }),
              ),
              ui.button({
                text: "+ Nuevo proyecto",
                onPress: view.Handler(() => Dialog.Open("new-project")),
              }),
            ]);
          }

          const waitingCount = snap.threads.filter((t) => t.status === "waiting_on_you").length;
          const query = filterText.trim().toLowerCase();
          const filteredThreads = query
            ? snap.threads.filter(
                (t) =>
                  t.title.toLowerCase().includes(query) ||
                  t.subtitle.toLowerCase().includes(query) ||
                  (t.branch ?? "").toLowerCase().includes(query),
              )
            : snap.threads;

          return ui.col({ w: "full", pad: 12, gap: 12, fill: "bg-base" }, [
            ui.tabs({
              value: activeTab,
              variant: "underline",
              items: [
                { id: "threads", label: waitingCount > 0 ? `Hilos (${waitingCount})` : "Hilos" },
                { id: "context", label: "Contexto" },
              ],
              onChange: view.Handler((ev) => {
                activeTab = ev.value === "context" ? "context" : "threads";
                changed.Fire();
              }),
            }),
            ...(activeTab === "threads"
              ? [
                  ui.field({
                    key: "filter-threads",
                    editor: filterEditor,
                    placeholder: "Buscar hilos...",
                  }),
                ...(snap.project.artifacts.length > 0
                  ? [
                      ui.col({ w: "full", gap: 6 }, [
                        ui.text("Artefactos", { size: 11, weight: "semibold", color: "text-weak" }),
                        ...snap.project.artifacts.slice(0, 4).map((artifact) =>
                          ui.frame(
                            {
                              key: artifact.id,
                              direction: "col",
                              w: "full",
                              px: 10,
                              py: 8,
                              fill: "surface-1",
                              border: "border-weak",
                              borderWidth: 1,
                            },
                            [
                              ui.text(artifact.title, { size: 12, weight: "medium" }),
                              ui.text(artifact.summary, { size: 11, color: "text-weak" }),
                            ],
                          ),
                        ),
                      ]),
                    ]
                  : []),
                ...GROUP_ORDER.flatMap((group) => {
                  const items = filteredThreads.filter((t) => t.status === group.status);
                  if (items.length === 0) return [];
                  return [
                    ui.col({ key: group.status, w: "full", gap: 6 }, [
                      ui.text(`${group.label} · ${items.length}`, {
                        size: 11,
                        weight: "semibold",
                        color: group.tone === "warning" ? "status-warning" : "text-weak",
                      }),
                      ...items.map((thread) =>
                        ui.frame(
                          {
                            key: thread.id,
                            direction: "col",
                            w: "full",
                            px: 10,
                            py: 8,
                            gap: 4,
                            fill: "surface-1",
                            border: "border-weak",
                            borderWidth: 1,
                          },
                          [
                            ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
                              ui.text(thread.title, { size: 12, weight: "medium" }),
                              ui.text(formatRelativeTime(thread.updatedAt), {
                                size: 10,
                                color: "text-weak",
                              }),
                            ]),
                            ui.text(thread.waitingReason ?? thread.subtitle, {
                              size: 11,
                              color: "text-weak",
                            }),
                            ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
                              ui.row({ gap: 6 }, [
                                ...(thread.branch
                                  ? [ui.badge({ text: thread.branch, variant: "neutral" })]
                                  : []),
                                ...(thread.prNumber
                                  ? [ui.badge({ text: `PR #${thread.prNumber}`, variant: "success" })]
                                  : []),
                              ]),
                              ui.row({ gap: 4 }, [
                                ui.button({
                                  text: "Abrir",
                                  size: "small",
                                  variant: "ghost",
                                  onPress: view.Handler(() => openThread(thread)),
                                }),
                                ...(thread.status === "working"
                                  ? [
                                      ui.button({
                                        text: "Parar",
                                        size: "small",
                                        variant: "ghost",
                                        onPress: view.Handler(() => {
                                          task.spawn(async () => {
                                            await Server.RpcAsync("projects", "stopThread", {
                                              threadID: thread.id,
                                            });
                                            refreshAll();
                                          });
                                        }),
                                      }),
                                    ]
                                  : thread.status !== "resolved"
                                    ? [
                                        ui.button({
                                          text: "Resolver",
                                          size: "small",
                                          variant: "ghost",
                                          onPress: view.Handler(() => {
                                            task.spawn(async () => {
                                              await Server.RpcAsync("projects", "setThreadStatus", {
                                                threadID: thread.id,
                                                status: "resolved",
                                                subtitle: "Resuelto",
                                              });
                                              refreshAll();
                                            });
                                          }),
                                        }),
                                      ]
                                    : []),
                              ]),
                            ]),
                          ],
                        ),
                      ),
                    ]),
                  ];
                }),
                ...(filteredThreads.length === 0
                  ? [
                      ui.text("Pídele al coordinador que empiece tareas y aparecerán aquí como hilos paralelos.", {
                        size: 11,
                        color: "text-weak",
                      }),
                    ]
                  : []),
              ]
            : [
                ui.col({ w: "full", gap: 10 }, [
                  ui.text("Instrucciones del proyecto", { size: 11, weight: "semibold", color: "text-weak" }),
                  ui.text(snap.project.instructions || "Sin instrucciones configuradas todavía.", {
                    size: 12,
                  }),
                  ui.text(`Memoria compartida (${snap.project.memory.length})`, {
                    size: 11,
                    weight: "semibold",
                    color: "text-weak",
                  }),
                  ...(snap.project.memory.length === 0
                    ? [ui.text("Sin recuerdos guardados.", { size: 11, color: "text-weak" })]
                    : snap.project.memory.map((entry) =>
                        ui.frame(
                          {
                            key: entry.key,
                            direction: "col",
                            w: "full",
                            px: 10,
                            py: 8,
                            gap: 2,
                            fill: "surface-1",
                            border: "border-weak",
                            borderWidth: 1,
                          },
                          [
                            ui.text(entry.key, { size: 12, weight: "medium" }),
                            ui.text(entry.content, { size: 11, color: "text-weak" }),
                          ],
                        ),
                      )),
                  ui.text(`Contexto vinculado (${snap.project.contextItems.length})`, {
                    size: 11,
                    weight: "semibold",
                    color: "text-weak",
                  }),
                  ...snap.project.contextItems.map((item) =>
                    ui.text(`[${item.kind}] ${item.label} — ${item.target}`, {
                      size: 11,
                      color: "text-weak",
                    }),
                  ),
                ]),
              ]),
        ]);
      });
    },
  });

  refreshAll();
});
