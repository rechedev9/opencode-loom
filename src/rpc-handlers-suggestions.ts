import {
  parseSetupRecommendations,
  parseSuggestedThreads,
} from "./suggestions.ts";
import {
  type ProjectsRpcContext,
  type ProjectsRpcDeps,
} from "./rpc-handlers-deps.ts";
import { prop, readBool, readString } from "./server-helpers.ts";

function readNumberArray(raw: unknown, key: string): number[] | undefined {
  const value = prop(raw, key);
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is number => typeof item === "number" && Number.isFinite(item));
}

export function createSuggestionRpcHandlers(deps: ProjectsRpcDeps) {
  const { store, suggestions } = deps;

  const snapshotOf = async (projectID: string) => {
    const snapshot = await store.getSnapshot(projectID);
    return snapshot ? { snapshot: { ...snapshot } } : undefined;
  };

  return {
    suggestThreads: async (rawInput: unknown, context: ProjectsRpcContext<"suggestThreads">) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const parsed = parseSuggestedThreads(prop(rawInput, "suggestions"));
      if (!parsed.ok) {
        return context.error("invalid_input", parsed.error, { reason: parsed.error });
      }
      if (parsed.value.length === 0) {
        return context.error("invalid_input", "suggestions must not be empty", { reason: "empty_suggestions" });
      }
      const updated = await suggestions.suggestThreads(
        projectID,
        parsed.value,
        readBool(rawInput, "append") ?? false,
      );
      if (!updated) return context.error("not_found", "Project not found", { projectID });
      return snapshotOf(projectID) ?? context.error("not_found", "Project not found", { projectID });
    },
    dismissSuggestedThread: async (
      rawInput: unknown,
      context: ProjectsRpcContext<"dismissSuggestedThread">,
    ) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const suggestionID = readString(rawInput, "suggestionID")?.trim() || undefined;
      const updated = await suggestions.dismissSuggestedThreads(projectID, suggestionID);
      if (!updated) return context.error("not_found", "Project not found", { projectID });
      return snapshotOf(projectID) ?? context.error("not_found", "Project not found", { projectID });
    },
    startSuggestedThread: async (
      rawInput: unknown,
      context: ProjectsRpcContext<"startSuggestedThread">,
    ) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const suggestionID = readString(rawInput, "suggestionID")?.trim() ?? "";
      if (!projectID || !suggestionID) {
        return context.error("invalid_input", "projectID and suggestionID are required", {
          reason: "missing_required_fields",
        });
      }
      const result = await suggestions.startSuggestedThread(projectID, suggestionID);
      if (!result) return context.error("not_found", "Project not found", { projectID });
      const payload = result.thread
        ? { snapshot: { ...result.snapshot }, thread: { ...result.thread } }
        : { snapshot: { ...result.snapshot } };
      return payload;
    },
    startAllSuggestedThreads: async (
      rawInput: unknown,
      context: ProjectsRpcContext<"startAllSuggestedThreads">,
    ) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const result = await suggestions.startAllSuggestedThreads(projectID);
      if (!result) return context.error("not_found", "Project not found", { projectID });
      return { snapshot: { ...result.snapshot }, startedCount: result.startedCount };
    },
    proposeSetup: async (rawInput: unknown, context: ProjectsRpcContext<"proposeSetup">) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const parsed = parseSetupRecommendations(prop(rawInput, "recommendations"));
      if (!parsed.ok) {
        return context.error("invalid_input", parsed.error, { reason: parsed.error });
      }
      if (parsed.value.length === 0) {
        return context.error("invalid_input", "recommendations must not be empty", {
          reason: "empty_recommendations",
        });
      }
      const updated = await suggestions.proposeSetup(projectID, parsed.value);
      if (!updated) return context.error("not_found", "Project not found", { projectID });
      return snapshotOf(projectID) ?? context.error("not_found", "Project not found", { projectID });
    },
    applySetupRecommendations: async (
      rawInput: unknown,
      context: ProjectsRpcContext<"applySetupRecommendations">,
    ) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const enabledIndices = readNumberArray(rawInput, "enabledIndices");
      const updated = await suggestions.applySetupRecommendations(projectID, enabledIndices);
      if (!updated) return context.error("not_found", "Project not found", { projectID });
      return snapshotOf(projectID) ?? context.error("not_found", "Project not found", { projectID });
    },
    dismissSetupRecommendations: async (
      rawInput: unknown,
      context: ProjectsRpcContext<"dismissSetupRecommendations">,
    ) => {
      const projectID = readString(rawInput, "projectID") ?? "";
      const updated = await suggestions.dismissSetupRecommendations(projectID);
      if (!updated) return context.error("not_found", "Project not found", { projectID });
      return snapshotOf(projectID) ?? context.error("not_found", "Project not found", { projectID });
    },
  };
}
