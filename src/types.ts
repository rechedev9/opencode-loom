export type ThreadStatus =
  | "waiting_on_you"
  | "ready_for_review"
  | "working"
  | "landing"
  | "idle"
  | "resolved";

export interface ModelSelection {
  readonly providerID: string;
  readonly modelID: string;
  readonly variant?: string;
}

export interface ThreadTimelineMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly createdAt: number;
}

export type ThreadTodoStatus = "pending" | "in_progress" | "completed" | "cancelled";

export interface ThreadTodoItem {
  readonly id: string;
  readonly content: string;
  readonly status: ThreadTodoStatus;
}

export interface ActiveStepInfo {
  readonly label: string;
  readonly startedAt?: number;
}

export interface PendingPermissionInfo {
  readonly requestID: string;
  readonly action: string;
  readonly resources: readonly string[];
  readonly message?: string;
}

export interface PendingFormInfo {
  readonly formID: string;
  readonly title: string;
}

export interface MemoryEntry {
  readonly key: string;
  readonly content: string;
  readonly updatedAt: number;
  readonly updatedBySessionID?: string;
}

export interface ContextItem {
  readonly id: string;
  readonly kind: "repo" | "folder" | "file" | "url";
  readonly label: string;
  readonly target: string;
  readonly addedAt: number;
}

export interface ArtifactRecord {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly summary: string;
  readonly threadSessionID?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ThreadRecord {
  readonly id: string;
  readonly projectID: string;
  readonly sessionID: string;
  readonly title: string;
  readonly goal: string;
  readonly status: ThreadStatus;
  readonly subtitle: string;
  readonly waitingReason?: string;
  readonly directory: string;
  readonly worktreeDirectory?: string;
  readonly branch?: string;
  readonly prUrl?: string;
  readonly prNumber?: number;
  readonly model?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastReportedSummary?: string;
  readonly lastNotifiedAt?: number;
}

export interface ProjectRecord {
  readonly id: string;
  readonly name: string;
  readonly goal: string;
  readonly directory: string;
  readonly coordinatorSessionID: string;
  readonly instructions: string;
  readonly pinned: boolean;
  readonly paused: boolean;
  readonly coordinatorModel?: ModelSelection;
  readonly threadModel?: ModelSelection;
  readonly contextItems: readonly ContextItem[];
  readonly memory: readonly MemoryEntry[];
  readonly artifacts: readonly ArtifactRecord[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly goal: string;
  readonly directory: string;
  readonly coordinatorSessionID: string;
  readonly pinned: boolean;
  readonly paused: boolean;
  readonly waitingCount: number;
  readonly workingCount: number;
  readonly reviewCount: number;
  readonly totalThreads: number;
  readonly updatedAt: number;
}

export interface ProjectSnapshot {
  readonly project: ProjectRecord;
  readonly threads: readonly ThreadRecord[];
}
