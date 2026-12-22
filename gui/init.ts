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
  lastReportedSummary?: string;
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

interface GroupSpec {
  status: ThreadStatus;
  label: string;
  defaultOpen: boolean;
}

const GROUP_ORDER: GroupSpec[] = [
  { status: "waiting_on_you", label: "Esperando tu respuesta", defaultOpen: true },
  { status: "ready_for_review", label: "Listos para revisar", defaultOpen: true },
  { status: "working", label: "Trabajando", defaultOpen: true },
  { status: "landing", label: "Integrando", defaultOpen: true },
  { status: "idle", label: "Inactivos", defaultOpen: true },
  { status: "resolved", label: "Resueltos", defaultOpen: false },
];

function getProp(obj: unknown, key: string): unknown {
  if (typeof obj !== "object" || obj === null) return undefined;
  for (const [k, v] of Object.entries(obj)) {
    if (k === key) return v;
  }
  return undefined;
}

function unwrapRpc(json: unknown): unknown {
  const output = getProp(json, "output");
  return output !== undefined ? output : json;
}

function isProjectSnapshot(value: unknown): value is ProjectSnapshot {
  const project = getProp(value, "project");
  const threads = getProp(value, "threads");
  return (
    typeof project === "object" &&
    project !== null &&
    typeof getProp(project, "coordinatorSessionID") === "string" &&
    Array.isArray(threads)
  );
}

function isProjectSummaryList(value: unknown): value is ProjectSummary[] {
  return Array.isArray(value);
}

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "ahora";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h`;
  return `${Math.floor(diffHours / 24)}d`;
}

function statusIcon(status: ThreadStatus): UiNode {
  if (status === "working") {
    return ui.icon("refresh", { size: 13, spin: true, color: "text-weak" });
  }
  if (status === "waiting_on_you") {
    return ui.text("!", { size: 12, weight: "bold", color: "status-warning" });
  }
  if (status === "ready_for_review" || status === "landing") {
    return ui.icon("check", { size: 13, tone: "success" });
  }
  if (status === "resolved") {
    return ui.icon("check", { size: 13, color: "text-weak" });
  }
  return ui.text("•", { size: 13, color: "text-weak" });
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
  let selectedThreadId: string | null = null;
  let lastError: string | null = null;
  let loading = false;
  let lastLoadedSessionId: string | null = null;
  const openGroups: Record<string, boolean> = {
    waiting_on_you: true,
    ready_for_review: true,
    working: true,
    landing: true,
    idle: true,
    resolved: false,
  };

  const filterEditor = ctx.CreateEditor("");
  const replyEditor = ctx.CreateEditor("");
  const nameEditor = ctx.CreateEditor("");
  const goalEditor = ctx.CreateEditor("");
  const directoryEditor = ctx.CreateEditor("");
  const instructionsEditor = ctx.CreateEditor("");
  let creatingProject = false;
  let sendingReply = false;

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

  function refreshAll(explicitSessionId?: string): void {
    loading = true;
    lastError = null;
    task.spawn(async () => {
      try {
        const listRes = await Server.RpcAsync<unknown>("projects", "listProjects", {});
        if (!listRes.ok) {
          lastError = `RPC listProjects fallo (${listRes.status}): ${listRes.error ?? listRes.text}`;
        } else {
          const listPayload = unwrapRpc(listRes.json);
          const rawProjects = getProp(listPayload, "projects");
          if (isProjectSummaryList(rawProjects)) {
            projects = rawProjects;
          }
        }

        const targetSessionId = explicitSessionId ?? Sessions.Routed()?.id;
        if (targetSessionId) {
          lastLoadedSessionId = targetSessionId;
          const snapRes = await Server.RpcAsync<unknown>("projects", "getProject", {
            sessionID: targetSessionId,
          });
          if (!snapRes.ok) {
            lastError = `RPC getProject fallo (${snapRes.status}): ${snapRes.error ?? snapRes.text}`;
          } else {
            const snapPayload = unwrapRpc(snapRes.json);
            const rawSnap = getProp(snapPayload, "snapshot");
            if (isProjectSnapshot(rawSnap)) {
              snapshotsBySession.set(rawSnap.project.coordinatorSessionID, rawSnap);
              for (const thread of rawSnap.threads) {
                snapshotsBySession.set(thread.sessionID, rawSnap);
              }
              applySessionOwnership(rawSnap);
            }
          }
        }
      } catch (err) {
        lastError = String(err);
      } finally {
        loading = false;
        changed.Fire();
      }
    });
  }

  function openProject(project: ProjectSummary): void {
    selectedThreadId = null;
    Tabs.Open({ sessionId: project.coordinatorSessionID, focus: true });
    Layout.OpenPanel("overview");
    refreshAll(project.coordinatorSessionID);
  }

  function openThreadTab(thread: ThreadRecord): void {
    Tabs.Open({ sessionId: thread.sessionID, focus: true });
  }

  Server.Connected.Connect((connected) => {
    if (connected) refreshAll();
  });

  Server.OnEvent("rpc.projects.", { allServers: true }).Connect(() => {
    refreshAll();
  });

  Sessions.RoutedChanged.Connect((session) => {
    selectedThreadId = null;
    refreshAll(session?.id);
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
    run: () => {
      Layout.TogglePanel("overview");
      refreshAll();
    },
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
              placeholder: "Ej. Coordinar issues, PRs y mejoras",
            }),
            ui.text("Carpeta del repositorio (opcional)", { size: 12, weight: "medium" }),
            ui.field({
              key: "project-dir",
              editor: directoryEditor,
              placeholder: "C:\\Users\\...\\mi-repo",
            }),
            ui.text("Instrucciones permanentes", { size: 12, weight: "medium" }),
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
                    try {
                      const res = await Server.RpcAsync<unknown>("projects", "createProject", {
                        name,
                        goal: goalEditor.Text().trim() || undefined,
                        directory: directoryEditor.Text().trim() || undefined,
                        instructions: instructionsEditor.Text().trim() || undefined,
                        pinned: true,
                      });
                      const payload = unwrapRpc(res.json);
                      const rawSnap = getProp(payload, "snapshot");
                      if (res.ok && isProjectSnapshot(rawSnap)) {
                        snapshotsBySession.set(rawSnap.project.coordinatorSessionID, rawSnap);
                        applySessionOwnership(rawSnap);
                        Dialog.Close();
                        Tabs.Open({ sessionId: rawSnap.project.coordinatorSessionID, focus: true });
                        Layout.OpenPanel("overview");
                        refreshAll(rawSnap.project.coordinatorSessionID);
                      } else {
                        Toast.Show({ title: res.error ?? "No se pudo crear el proyecto" });
                      }
                    } finally {
                      creatingProject = false;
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
            ? [ui.text("Sin proyectos", { size: 11, color: "text-weak" })]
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
            ...(snap.project.goal ? [ui.text(snap.project.goal, { size: 11, color: "text-weak" })] : []),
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
    width: 380,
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
      if (props.sessionId && props.sessionId !== lastLoadedSessionId && !loading) {
        refreshAll(props.sessionId);
      }
      const snap = snapshotsBySession.get(props.sessionId);
      const filterText = filterEditor.Text();
      return view.Memo(
        "overview-panel",
        `${props.sessionId}:${activeTab}:${selectedThreadId ?? ""}:${filterEditor.Version()}:${replyEditor.Version()}:${version}:${projects.length}:${loading}:${sendingReply}:${lastError ?? ""}`,
        () => {
          if (!snap) {
            return ui.col({ w: "full", pad: 14, gap: 10, fill: "bg-base" }, [
              ui.row({ w: "full", align: "center", justify: "between" }, [
                ui.text("Proyectos", { size: 13, weight: "semibold" }),
                ui.button({
                  text: loading ? "..." : "Refrescar",
                  size: "small",
                  variant: "ghost",
                  onPress: view.Handler(() => refreshAll(props.sessionId)),
                }),
              ]),
              ...(lastError
                ? [ui.text(lastError, { size: 11, color: "status-danger" })]
                : []),
              ui.text(
                projects.length > 0
                  ? "Selecciona un proyecto o crea uno nuevo:"
                  : "Esta sesión no pertenece a un proyecto todavía.",
                { size: 12, color: "text-weak" },
              ),
              ...projects.map((project) =>
                ui.button({
                  key: project.id,
                  text: `${project.name} · ${project.totalThreads} hilos`,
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

          const selectedThread = selectedThreadId
            ? snap.threads.find((t) => t.id === selectedThreadId) ?? null
            : null;

          if (selectedThread) {
            return ui.col({ w: "full", pad: 12, gap: 10, fill: "bg-base" }, [
              ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
                ui.button({
                  text: "← Hilos",
                  size: "small",
                  variant: "ghost",
                  onPress: view.Handler(() => {
                    selectedThreadId = null;
                    changed.Fire();
                  }),
                }),
                ui.button({
                  text: "Abrir pestaña",
                  size: "small",
                  variant: "ghost",
                  onPress: view.Handler(() => openThreadTab(selectedThread)),
                }),
              ]),
              ui.row({ w: "full", align: "center", gap: 8 }, [
                statusIcon(selectedThread.status),
                ui.text(selectedThread.title, { size: 13, weight: "semibold" }),
              ]),
              ui.text(selectedThread.waitingReason ?? selectedThread.subtitle, {
                size: 11,
                color: selectedThread.status === "waiting_on_you" ? "status-warning" : "text-weak",
              }),
              ...(selectedThread.branch || selectedThread.prNumber
                ? [
                    ui.row({ gap: 6 }, [
                      ...(selectedThread.branch
                        ? [ui.badge({ text: selectedThread.branch, variant: "neutral" })]
                        : []),
                      ...(selectedThread.prNumber
                        ? [ui.badge({ text: `#${selectedThread.prNumber}`, variant: "success" })]
                        : []),
                    ]),
                  ]
                : []),
              ...(selectedThread.lastReportedSummary
                ? [
                    ui.frame(
                      {
                        direction: "col",
                        w: "full",
                        px: 10,
                        py: 8,
                        fill: "surface-1",
                        border: "border-weak",
                        borderWidth: 1,
                      },
                      [ui.markdown({ source: selectedThread.lastReportedSummary, selectable: true })],
                    ),
                  ]
                : []),
              ui.col({ w: "full", gap: 6 }, [
                ui.text("Enviar seguimiento directo a este hilo", { size: 11, color: "text-weak" }),
                ui.field({
                  key: "thread-reply",
                  editor: replyEditor,
                  placeholder: "Escribe una instrucción para este hilo...",
                  multiline: true,
                }),
                ui.row({ w: "full", justify: "between", gap: 6 }, [
                  ui.row({ gap: 4 }, [
                    ...(selectedThread.status === "working"
                      ? [
                          ui.button({
                            text: "Parar",
                            size: "small",
                            variant: "ghost",
                            onPress: view.Handler(() => {
                              task.spawn(async () => {
                                await Server.RpcAsync("projects", "stopThread", {
                                  threadID: selectedThread.id,
                                });
                                refreshAll(props.sessionId);
                              });
                            }),
                          }),
                        ]
                      : selectedThread.status !== "resolved"
                        ? [
                            ui.button({
                              text: "Resolver",
                              size: "small",
                              variant: "ghost",
                              onPress: view.Handler(() => {
                                task.spawn(async () => {
                                  await Server.RpcAsync("projects", "setThreadStatus", {
                                    threadID: selectedThread.id,
                                    status: "resolved",
                                    subtitle: "Resuelto",
                                  });
                                  refreshAll(props.sessionId);
                                });
                              }),
                            }),
                          ]
                        : [
                            ui.button({
                              text: "Reabrir",
                              size: "small",
                              variant: "ghost",
                              onPress: view.Handler(() => {
                                task.spawn(async () => {
                                  await Server.RpcAsync("projects", "setThreadStatus", {
                                    threadID: selectedThread.id,
                                    status: "idle",
                                    subtitle: "Reabierto",
                                  });
                                  refreshAll(props.sessionId);
                                });
                              }),
                            }),
                          ]),
                  ]),
                  ui.button({
                    text: sendingReply ? "Enviando..." : "Enviar",
                    size: "small",
                    disabled: sendingReply,
                    onPress: view.Handler(() => {
                      const msg = replyEditor.Text().trim();
                      if (!msg) return;
                      sendingReply = true;
                      changed.Fire();
                      task.spawn(async () => {
                        try {
                          await Server.RpcAsync("projects", "sendToThread", {
                            threadID: selectedThread.id,
                            message: msg,
                          });
                          replyEditor.SetText("");
                          refreshAll(props.sessionId);
                        } finally {
                          sendingReply = false;
                          changed.Fire();
                        }
                      });
                    }),
                  }),
                ]),
              ]),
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

          return ui.col({ w: "full", pad: 10, gap: 10, fill: "bg-base" }, [
            ui.row({ w: "full", align: "center", justify: "between" }, [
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
              ui.button({
                text: "↻",
                size: "small",
                variant: "ghost",
                onPress: view.Handler(() => refreshAll(props.sessionId)),
              }),
            ]),
            ...(lastError ? [ui.text(lastError, { size: 11, color: "status-danger" })] : []),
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
                                py: 6,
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
                    const isOpen = openGroups[group.status] ?? group.defaultOpen;
                    return [
                      ui.collapsible(
                        {
                          key: group.status,
                          title: `${group.label} · ${items.length}`,
                          open: isOpen,
                          arrow: "after-title",
                          onToggle: view.Handler(() => {
                            openGroups[group.status] = !isOpen;
                            changed.Fire();
                          }),
                        },
                        items.map((thread) =>
                          ui.box(
                            {
                              key: thread.id,
                              w: "full",
                              px: 8,
                              py: 7,
                              radius: 6,
                              hover: "surface-1",
                              cursor: "pointer",
                              onPress: view.Handler(() => {
                                selectedThreadId = thread.id;
                                replyEditor.SetText("");
                                changed.Fire();
                              }),
                            },
                            [
                              ui.col({ w: "full", gap: 2 }, [
                                ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
                                  ui.row({ align: "center", gap: 8 }, [
                                    statusIcon(thread.status),
                                    ui.text(thread.title, { size: 12, weight: "medium" }),
                                  ]),
                                  ui.text(formatRelativeTime(thread.updatedAt), {
                                    size: 11,
                                    color: "text-weak",
                                  }),
                                ]),
                                ui.box({ pl: 21 }, [
                                  ui.text(thread.waitingReason ?? thread.subtitle, {
                                    size: 11,
                                    color:
                                      thread.status === "waiting_on_you" ? "status-warning" : "text-weak",
                                  }),
                                ]),
                                ...(thread.prNumber || thread.branch
                                  ? [
                                      ui.box({ pl: 21, pt: 2 }, [
                                        ui.row({ align: "center", gap: 6 }, [
                                          ui.text("└", { size: 11, color: "text-weak" }),
                                          ...(thread.prNumber
                                            ? [
                                                ui.text(`#${thread.prNumber}`, {
                                                  size: 11,
                                                  color: "status-success",
                                                }),
                                              ]
                                            : []),
                                          ...(thread.branch
                                            ? [
                                                ui.text(thread.branch, {
                                                  size: 11,
                                                  color: "text-weak",
                                                }),
                                              ]
                                            : []),
                                        ]),
                                      ]),
                                    ]
                                  : []),
                              ]),
                            ],
                          ),
                        ),
                      ),
                    ];
                  }),
                  ...(filteredThreads.length === 0
                    ? [
                        ui.text("Pídele al coordinador que lance tareas y aparecerán aquí en vivo.", {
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
        },
      );
    },
  });

  refreshAll();
});
