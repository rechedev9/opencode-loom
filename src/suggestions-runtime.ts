import { makeId } from "./server-helpers.ts";
import {
  applySetupRecommendationsToProject,
  buildSuggestedThreadRecords,
  type SetupRecommendationInput,
  type SuggestedThreadInput,
} from "./suggestions.ts";
import type { ProjectStore } from "./store.ts";
import type {
  ModelTier,
  ProjectRecord,
  ProjectSnapshot,
  SetupRecommendation,
  ThreadRecord,
} from "./types.ts";

export interface SuggestionRuntimeDeps {
  readonly store: ProjectStore;
  readonly nowMs: () => number;
  readonly spawnThread: (input: {
    readonly projectID: string;
    readonly title: string;
    readonly prompt: string;
    readonly isolate?: boolean;
    readonly branch?: string;
    readonly model?: string;
    readonly tier?: ModelTier;
    readonly dependsOn?: readonly string[];
    readonly launchedByMessageID?: string;
  }) => Promise<ThreadRecord | undefined>;
  readonly syncCoordinatorContext: (projectID: string) => Promise<void>;
  readonly emitChange: (
    projectID: string,
    reason: string,
    threadID?: string,
    threadPatch?: ThreadRecord | Record<string, unknown>,
  ) => Promise<void>;
}

export interface StartSuggestedThreadResult {
  readonly snapshot: ProjectSnapshot;
  readonly thread?: ThreadRecord;
}

export interface StartAllSuggestedThreadsResult {
  readonly snapshot: ProjectSnapshot;
  readonly startedCount: number;
}

export function createSuggestionRuntime(deps: SuggestionRuntimeDeps) {
  const { store, nowMs, spawnThread, syncCoordinatorContext, emitChange } = deps;

  const snapshot = async (projectID: string): Promise<ProjectSnapshot | undefined> =>
    store.getSnapshot(projectID);

  const persistProject = async (
    projectID: string,
    reason: string,
    mutator: (project: ProjectRecord) => ProjectRecord,
  ): Promise<ProjectRecord | undefined> => {
    const updated = await store.mutateProject(projectID, mutator);
    if (!updated) return undefined;
    await syncCoordinatorContext(projectID);
    await emitChange(projectID, reason);
    return updated;
  };

  const suggestThreads = async (
    projectID: string,
    suggestions: readonly SuggestedThreadInput[],
    append = false,
  ): Promise<ProjectRecord | undefined> => {
    const now = nowMs();
    const entries = buildSuggestedThreadRecords(suggestions, () => makeId("sug"), now);
    if (entries.length === 0) return store.getProject(projectID);
    return persistProject(projectID, "threads_suggested", (project) => ({
      ...project,
      suggestedThreads: append
        ? [...(project.suggestedThreads ?? []), ...entries]
        : entries,
      updatedAt: now,
    }));
  };

  const dismissSuggestedThreads = async (
    projectID: string,
    suggestionID?: string,
  ): Promise<ProjectRecord | undefined> => {
    const now = nowMs();
    return persistProject(projectID, "suggestion_dismissed", (project) => {
      const current = project.suggestedThreads ?? [];
      if (current.length === 0) return project;
      const next =
        suggestionID === undefined
          ? []
          : current.filter((suggestion) => suggestion.id !== suggestionID);
      if (next.length === current.length) return project;
      return { ...project, suggestedThreads: next, updatedAt: now };
    });
  };

  const starting = new Set<string>();

  const startSuggestedThread = async (
    projectID: string,
    suggestionID: string,
  ): Promise<StartSuggestedThreadResult | undefined> => {
    const key = `${projectID}:${suggestionID}`;
    if (starting.has(key)) {
      const existing = await snapshot(projectID);
      return existing ? { snapshot: existing } : undefined;
    }
    const project = await store.getProject(projectID);
    if (!project) return undefined;
    const suggestion = (project.suggestedThreads ?? []).find((entry) => entry.id === suggestionID);
    if (!suggestion) {
      const existing = await snapshot(projectID);
      return existing ? { snapshot: existing } : undefined;
    }

    starting.add(key);
    try {
      const thread = await spawnThread({
        projectID,
        title: suggestion.title,
        prompt: suggestion.prompt,
        ...(suggestion.tier ? { tier: suggestion.tier } : {}),
        ...(suggestion.model ? { model: suggestion.model } : {}),
        ...(suggestion.isolate ? { isolate: true } : {}),
        ...(suggestion.dependsOn && suggestion.dependsOn.length > 0
          ? { dependsOn: suggestion.dependsOn }
          : {}),
      });
      if (!thread) {
        const existing = await snapshot(projectID);
        return existing ? { snapshot: existing } : undefined;
      }
      const now = nowMs();
      await store.mutateProject(projectID, (current) => {
        const currentSuggestions = current.suggestedThreads ?? [];
        const next = currentSuggestions.filter((entry) => entry.id !== suggestionID);
        if (next.length === currentSuggestions.length) return current;
        return { ...current, suggestedThreads: next, updatedAt: now };
      });
      await syncCoordinatorContext(projectID);
      await emitChange(projectID, "suggestion_started", thread.id, thread);
      const updated = await snapshot(projectID);
      return updated ? { snapshot: updated, thread: { ...thread } } : undefined;
    } finally {
      starting.delete(key);
    }
  };

  const startAllSuggestedThreads = async (
    projectID: string,
  ): Promise<StartAllSuggestedThreadsResult | undefined> => {
    const project = await store.getProject(projectID);
    if (!project) return undefined;
    const suggestions = [...(project.suggestedThreads ?? [])];
    let startedCount = 0;
    for (const suggestion of suggestions) {
      const result = await startSuggestedThread(projectID, suggestion.id);
      if (result?.thread) startedCount += 1;
    }
    const updated = await snapshot(projectID);
    return updated ? { snapshot: updated, startedCount } : undefined;
  };

  const proposeSetup = async (
    projectID: string,
    recommendations: readonly SetupRecommendationInput[],
  ): Promise<ProjectRecord | undefined> => {
    const now = nowMs();
    const entries: SetupRecommendation[] = recommendations.map((rec) => ({
      kind: rec.kind,
      label: rec.label.trim(),
      value: rec.value.trim(),
      ...(rec.enabled !== undefined ? { enabled: rec.enabled } : {}),
    }));
    return persistProject(projectID, "setup_proposed", (project) => ({
      ...project,
      setupRecommendations: entries,
      updatedAt: now,
    }));
  };

  const applySetupRecommendations = async (
    projectID: string,
    enabledIndices?: readonly number[],
  ): Promise<ProjectRecord | undefined> => {
    const now = nowMs();
    return persistProject(projectID, "setup_applied", (project) => {
      const recommendations = project.setupRecommendations ?? [];
      if (recommendations.length === 0) return project;
      return {
        ...applySetupRecommendationsToProject(project, recommendations, enabledIndices),
        updatedAt: now,
      };
    });
  };

  const dismissSetupRecommendations = async (
    projectID: string,
  ): Promise<ProjectRecord | undefined> => {
    const now = nowMs();
    return persistProject(projectID, "setup_dismissed", (project) => {
      if (!project.setupRecommendations || project.setupRecommendations.length === 0) {
        return project;
      }
      return { ...project, setupRecommendations: undefined, updatedAt: now };
    });
  };

  return {
    suggestThreads,
    dismissSuggestedThreads,
    startSuggestedThread,
    startAllSuggestedThreads,
    proposeSetup,
    applySetupRecommendations,
    dismissSetupRecommendations,
  };
}

export type SuggestionRuntime = ReturnType<typeof createSuggestionRuntime>;
