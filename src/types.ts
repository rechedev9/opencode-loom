export type ThreadStatus =
  | "waiting_on_you"
  | "ready_for_review"
  | "working"
  | "landing"
  | "queued"
  | "idle"
  | "snoozed"
  | "resolved";

export interface FileCollisionWarning {
  readonly filePath: string;
  readonly otherThreadID: string;
  readonly otherThreadTitle: string;
  readonly detectedAt: number;
}

export type PrCheckStatus = "passing" | "failing" | "pending" | "unknown";

export interface ThreadPrInfo {
  readonly state: "OPEN" | "MERGED" | "CLOSED";
  readonly checkStatus: PrCheckStatus;
  readonly reviewDecision?: string;
  readonly mergeQueue?: boolean;
  readonly title?: string;
  readonly headSha?: string;
  readonly failingChecks?: readonly string[];
  readonly checkedAt: number;
}

export type ModelTier = "fast" | "standard" | "heavy";

export type ProjectNotificationSetting = "all" | "important" | "off";

export interface SuspendedAutomation {
  readonly name: string;
  readonly schedule: string;
  readonly prompt: string;
}

export type ThreadStartMode = "auto" | "propose";

export interface SuggestedThread {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly reason?: string;
  readonly tier?: ModelTier;
  readonly isolate?: boolean;
  readonly model?: string;
  readonly dependsOn?: readonly string[];
  readonly createdAt: number;
}

export type SetupRecommendationKind =
  | "verifyCommand"
  | "threadStartMode"
  | "maxConcurrentThreads"
  | "autoFixCi"
  | "autoEscalateTier"
  | "allowCrossProjectMessaging"
  | "instructions";

export interface SetupRecommendation {
  readonly kind: SetupRecommendationKind;
  readonly label: string;
  readonly value: string;
  readonly enabled?: boolean;
}

export interface ModelSelection {
  readonly providerID: string;
  readonly modelID: string;
  readonly variant?: string;
}

export interface ProjectModelTiers {
  readonly fast?: ModelSelection;
  readonly standard?: ModelSelection;
  readonly heavy?: ModelSelection;
}

export interface TokenCostSummary {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
}

export interface ProjectAutomationInfo {
  readonly id: string;
  readonly name: string;
  readonly schedule: string;
  readonly prompt: string;
  readonly enabled: boolean;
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
  readonly question?: string;
  readonly options?: readonly string[];
  readonly fieldKey?: string;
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
  readonly prInfo?: ThreadPrInfo;
  readonly model?: string;
  readonly tier?: ModelTier;
  readonly isolate?: boolean;
  readonly dependsOn?: readonly string[];
  readonly snoozedUntil?: number;
  readonly snoozeNote?: string;
  readonly touchedFiles?: readonly string[];
  readonly collisions?: readonly FileCollisionWarning[];
  readonly rateLimitedUntil?: number;
  readonly verifyAttempts?: number;
  readonly ciAutoFixAttempts?: number;
  readonly lastCiAutoFixSha?: string;
  readonly escalationCount?: number;
  readonly launchedByMessageID?: string;
  readonly usage?: TokenCostSummary;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastReportedSummary?: string;
  readonly lastNotifiedAt?: number;
}

export type CrossProjectApprovalKind = "message" | "read" | "manage";

export type CrossProjectManageAction = "stop" | "rename" | "resolve" | "reopen";

export interface CrossProjectApproval {
  readonly id: string;
  readonly kind: CrossProjectApprovalKind;
  readonly sourceProjectID: string;
  readonly sourceProjectName: string;
  readonly targetProjectID: string;
  readonly targetProjectName: string;
  readonly message?: string;
  readonly action?: CrossProjectManageAction;
  readonly threadID?: string;
  readonly threadTitle?: string;
  readonly newTitle?: string;
  readonly sourceSessionID?: string;
  readonly createdAt: number;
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
  readonly icon?: string;
  readonly color?: string;
  readonly maxConcurrentThreads?: number;
  readonly coordinatorModel?: ModelSelection;
  readonly threadModel?: ModelSelection;
  readonly modelTiers?: ProjectModelTiers;
  readonly allowCrossProjectMessaging?: boolean;
  readonly verifyCommand?: string;
  readonly verifyTimeoutMs?: number;
  readonly autoFixCi?: boolean;
  readonly autoEscalateTier?: boolean;
  readonly contextItems: readonly ContextItem[];
  readonly memory: readonly MemoryEntry[];
  readonly artifacts: readonly ArtifactRecord[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly allowExternalAccess?: boolean;
  readonly crossProjectAllowList?: readonly string[];
  readonly pendingCrossProjectApprovals?: readonly CrossProjectApproval[];
  readonly archived?: boolean;
  readonly archivedAt?: number;
  readonly autoContinueAfterLimit?: boolean;
  readonly notifications?: ProjectNotificationSetting;
  readonly suspendedAutomations?: readonly SuspendedAutomation[];
  readonly threadStartMode?: ThreadStartMode;
  readonly suggestedThreads?: readonly SuggestedThread[];
  readonly setupRecommendations?: readonly SetupRecommendation[];
}

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly goal: string;
  readonly directory: string;
  readonly coordinatorSessionID: string;
  readonly pinned: boolean;
  readonly paused: boolean;
  readonly icon?: string;
  readonly color?: string;
  readonly waitingCount: number;
  readonly workingCount: number;
  readonly reviewCount: number;
  readonly totalThreads: number;
  readonly updatedAt: number;
  readonly archived?: boolean;
  readonly archivedAt?: number;
  readonly autoContinueAfterLimit?: boolean;
  readonly notifications?: ProjectNotificationSetting;
}

export interface AttentionThreadItem {
  readonly projectID: string;
  readonly projectName: string;
  readonly thread: ThreadRecord;
}

export interface WorkspaceOverview {
  readonly totalProjects: number;
  readonly totalWorking: number;
  readonly totalWaiting: number;
  readonly totalReview: number;
  readonly totalQueued: number;
  readonly totalSnoozed: number;
  readonly projects: readonly ProjectSummary[];
  readonly attentionThreads: readonly AttentionThreadItem[];
}

export interface ProjectSnapshot {
  readonly project: ProjectRecord;
  readonly threads: readonly ThreadRecord[];
}
