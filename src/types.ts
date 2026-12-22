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
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastReportedSummary?: string;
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
