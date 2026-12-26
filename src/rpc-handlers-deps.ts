import type { Plugin } from "@opencode/plugin";
import type { RpcCallContext } from "@opencode/plugin/promise/rpc";
import type { CrossProjectService } from "./cross-project.ts";
import { parseModelRef, readString } from "./server-helpers.ts";
import type { ProjectStore } from "./store.ts";
import type { SuggestionRuntime } from "./suggestions-runtime.ts";
import type { CleanupThreadsParams, SpawnThreadParams } from "./tools.ts";
import type { ProjectsRpc } from "./rpc.ts";
import type {
  ContextItem,
  ModelSelection,
  ModelTier,
  ProjectAutomationInfo,
  ProjectModelTiers,
  ProjectRecord,
  ProjectSnapshot,
  ThreadRecord,
  TokenCostSummary,
  WorkspaceOverview,
} from "./types.ts";

export interface ProjectsRpcDeps {
  readonly locationDirectory: string;
  readonly store: ProjectStore;
  readonly nowMs: () => number;
  readonly session: Pick<
    Plugin.Context["session"],
    "get" | "switchAgent" | "switchModel" | "synthetic" | "interrupt" | "update" | "context"
  > &
    Partial<Pick<Plugin.Context["session"], "move">> & {
      readonly form: Pick<Plugin.Context["session"]["form"], "list" | "get" | "reply">;
    };
  readonly permission: Pick<Plugin.Context["permission"], "list" | "reply">;
  readonly automationDelete?: Plugin.Context["experimental"]["automation"]["delete"];
  readonly createProject: (input: {
    name: string;
    goal?: string;
    directory?: string;
    instructions?: string;
    pinned?: boolean;
    icon?: string;
    color?: string;
  }) => Promise<{ readonly project: ProjectRecord; readonly threads: ThreadRecord[] }>;
  readonly spawnThread: (input: SpawnThreadParams) => Promise<ThreadRecord | undefined>;
  readonly deliverMessageToThread: (
    threadID: string,
    message: string,
    workingSubtitle: string,
  ) => Promise<ThreadRecord | undefined>;
  readonly cleanupThreads: (
    input: CleanupThreadsParams,
  ) => Promise<{ affected: number; threadIDs: string[] } | undefined>;
  readonly snoozeThread: (input: {
    threadID: string;
    durationMinutes: number;
    note?: string;
  }) => Promise<ThreadRecord | undefined>;
  readonly unsnoozeThread: (threadID: string) => Promise<ThreadRecord | undefined>;
  readonly buildWorkspaceOverview: () => Promise<WorkspaceOverview>;
  readonly listProjectAutomations: (
    project: ProjectRecord,
  ) => Promise<{ automations: ProjectAutomationInfo[]; supported: boolean }>;
  readonly createProjectAutomation: (input: {
    project: ProjectRecord;
    name: string;
    prompt: string;
    schedule: string;
  }) => Promise<ProjectAutomationInfo>;
  readonly refreshProjectPrStatus: (
    projectID: string,
    threadID?: string,
  ) => Promise<{ updated: number; threads: ThreadRecord[] } | undefined>;
  readonly summarizeContextUsage: (
    messages: Awaited<ReturnType<Plugin.Context["session"]["context"]>>,
  ) => TokenCostSummary;
  readonly syncCoordinatorContext: (projectID: string) => Promise<void>;
  readonly syncWorkerContext: (project: ProjectRecord, thread: ThreadRecord) => Promise<void>;
  readonly emitChange: (
    projectID: string,
    reason: string,
    threadID?: string,
    threadPatch?: ThreadRecord | Record<string, unknown>,
  ) => Promise<void>;
  readonly clearCollisionsWithThread: (
    projectID: string,
    finishedThreadIDs: readonly string[],
  ) => Promise<void>;
  readonly drainProjectQueue: (projectID: string) => Promise<ThreadRecord[]>;
  readonly markTurnStarted: (threadID: string, timestamp?: number) => void;
  readonly setStepStartedAt: (threadID: string, timestamp: number) => void;
  readonly getStepStartedAt: (threadID: string) => number | undefined;
  readonly crossProject: CrossProjectService;
  readonly archiveProject: (projectID: string) => Promise<ProjectSnapshot | undefined>;
  readonly unarchiveProject: (projectID: string) => Promise<ProjectSnapshot | undefined>;
  readonly restartCoordinator: (projectID: string) => Promise<ProjectSnapshot | undefined>;
  readonly suggestions: SuggestionRuntime;
}

export type ProjectsRpcMethod = keyof typeof ProjectsRpc.methods;
export type ProjectsRpcContext<K extends ProjectsRpcMethod> = RpcCallContext<
  (typeof ProjectsRpc.methods)[K]
>;

export function toModelSelection(value: string): ModelSelection | undefined {
  const parsed = parseModelRef(value);
  if (!parsed) return undefined;
  return parsed.variant
    ? { providerID: parsed.providerID, modelID: parsed.id, variant: parsed.variant }
    : { providerID: parsed.providerID, modelID: parsed.id };
}

export function mergeProjectModelTiers(
  current: ProjectModelTiers | undefined,
  raw: unknown,
): ProjectModelTiers | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return current;
  const resolveTier = (tier: ModelTier): ModelSelection | undefined => {
    const val = readString(raw, tier);
    const existing = current?.[tier];
    if (val === undefined) return existing;
    if (val.trim() === "") return undefined;
    return toModelSelection(val) ?? existing;
  };
  const fast = resolveTier("fast");
  const standard = resolveTier("standard");
  const heavy = resolveTier("heavy");
  const next: ProjectModelTiers = {
    ...(fast ? { fast } : {}),
    ...(standard ? { standard } : {}),
    ...(heavy ? { heavy } : {}),
  };
  return next.fast || next.standard || next.heavy ? next : undefined;
}

export function parseContextKind(value: string | undefined): ContextItem["kind"] | undefined {
  switch (value?.trim()) {
    case "repo":
    case "folder":
    case "file":
    case "url":
      return value.trim() === "repo"
        ? "repo"
        : value.trim() === "folder"
          ? "folder"
          : value.trim() === "file"
            ? "file"
            : "url";
    default:
      return undefined;
  }
}

export function parsePositiveIntOption(
  raw: number | undefined,
  current: number | undefined,
): number | undefined {
  if (raw === undefined) return current;
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : undefined;
}

export function parsePermissionDecision(
  value: string | undefined,
): "once" | "always" | "reject" | undefined {
  switch (value) {
    case "once":
    case "always":
    case "reject":
      return value;
    default:
      return undefined;
  }
}

export function parseFormAnswer(
  value: unknown,
): Record<string, string | number | boolean | readonly string[]> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const result: Record<string, string | number | boolean | readonly string[]> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
      result[key] = entry;
    } else if (Array.isArray(entry) && entry.every((item): item is string => typeof item === "string")) {
      result[key] = entry;
    } else {
      return undefined;
    }
  }
  return result;
}
