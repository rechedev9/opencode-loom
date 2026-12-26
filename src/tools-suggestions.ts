import type { Plugin } from "@opencode/plugin";
import { prop, readBool } from "./server-helpers.ts";
import type { ProjectStore } from "./store.ts";
import {
  parseSetupRecommendations,
  parseSuggestedThreads,
  type SetupRecommendationInput,
  type SuggestedThreadInput,
} from "./suggestions.ts";
import type { ProjectRecord } from "./types.ts";

type ToolEditor = Parameters<Parameters<Plugin.Context["tool"]["transform"]>[0]>[0];

export interface SuggestionToolsDeps {
  readonly suggestThreads: (
    projectID: string,
    suggestions: readonly SuggestedThreadInput[],
    append?: boolean,
  ) => Promise<ProjectRecord | undefined>;
  readonly proposeSetup: (
    projectID: string,
    recommendations: readonly SetupRecommendationInput[],
  ) => Promise<ProjectRecord | undefined>;
}

export function registerSuggestionTools(
  editor: ToolEditor,
  store: ProjectStore,
  deps: SuggestionToolsDeps,
  rejectIfWorkerSession: (
    toolName: string,
    sessionID: string,
  ) => Promise<{ content: string } | undefined>,
): void {
  editor.add({
    name: "project_suggest_threads",
    description:
      "Propose parallel worker threads for the user to approve, start, or dismiss from the 'Hilos sugeridos' panel. Use this instead of project_spawn_thread when the project's thread start mode is 'propose', or whenever you want explicit user confirmation before launching. Replaces the current pending suggestions unless append=true.",
    input: {
      type: "object",
      properties: {
        suggestions: {
          type: "array",
          minItems: 1,
          description: "Thread proposals to present to the user for approval.",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Short human-readable thread title" },
              prompt: { type: "string", description: "Complete task brief for the worker thread" },
              reason: { type: "string", description: "Why this thread is useful right now" },
              tier: {
                type: "string",
                enum: ["fast", "standard", "heavy"],
                description: "Optional model tier for the thread",
              },
              isolate: {
                type: "boolean",
                description: "Run in an isolated git worktree and branch",
              },
              model: { type: "string", description: "Optional model reference as providerID/modelID" },
              dependsOn: {
                type: "array",
                items: { type: "string" },
                description: "Optional threadIDs this thread must wait for",
              },
            },
            required: ["title", "prompt"],
            additionalProperties: false,
          },
        },
        append: {
          type: "boolean",
          description: "Append to existing pending suggestions instead of replacing them",
        },
      },
      required: ["suggestions"],
      additionalProperties: false,
    },
    execute: async (rawInput, context) => {
      const denied = await rejectIfWorkerSession("project_suggest_threads", context.sessionID);
      if (denied) return denied;
      const parsed = parseSuggestedThreads(prop(rawInput, "suggestions"));
      if (!parsed.ok) {
        return { content: parsed.error };
      }
      if (parsed.value.length === 0) {
        return { content: "suggestions must not be empty." };
      }
      const project = await store.findProjectBySession(context.sessionID);
      if (!project) {
        return { content: "Current session does not belong to a project." };
      }
      const append = readBool(rawInput, "append") ?? false;
      const updated = await deps.suggestThreads(project.id, parsed.value, append);
      if (!updated) {
        return { content: `Project ${project.id} not found.` };
      }
      const count = updated.suggestedThreads?.length ?? 0;
      return {
        content: JSON.stringify(
          {
            projectID: project.id,
            pendingSuggestions: count,
            message: `Suggested ${count} thread(s) for the user to approve.`,
          },
          null,
          2,
        ),
      };
    },
  });

  editor.add({
    name: "project_propose_setup",
    description:
      "Propose configuration recommendations for the project after exploring the repository. Each recommendation has a kind (verifyCommand, threadStartMode, maxConcurrentThreads, autoFixCi, autoEscalateTier, allowCrossProjectMessaging, instructions), a human-readable label, and a value. The user reviews and applies them from the 'Recomendaciones de configuración' card.",
    input: {
      type: "object",
      properties: {
        recommendations: {
          type: "array",
          minItems: 1,
          description: "Configuration recommendations to present to the user.",
          items: {
            type: "object",
            properties: {
              kind: {
                type: "string",
                enum: [
                  "verifyCommand",
                  "threadStartMode",
                  "maxConcurrentThreads",
                  "autoFixCi",
                  "autoEscalateTier",
                  "allowCrossProjectMessaging",
                  "instructions",
                ],
                description: "Which project setting this recommendation applies to",
              },
              label: { type: "string", description: "Short human-readable label" },
              value: { type: "string", description: "Recommended value for the setting" },
              enabled: {
                type: "boolean",
                description: "Whether it is checked by default (defaults to true)",
              },
            },
            required: ["kind", "label", "value"],
            additionalProperties: false,
          },
        },
      },
      required: ["recommendations"],
      additionalProperties: false,
    },
    execute: async (rawInput, context) => {
      const denied = await rejectIfWorkerSession("project_propose_setup", context.sessionID);
      if (denied) return denied;
      const parsed = parseSetupRecommendations(prop(rawInput, "recommendations"));
      if (!parsed.ok) {
        return { content: parsed.error };
      }
      if (parsed.value.length === 0) {
        return { content: "recommendations must not be empty." };
      }
      const project = await store.findProjectBySession(context.sessionID);
      if (!project) {
        return { content: "Current session does not belong to a project." };
      }
      const updated = await deps.proposeSetup(project.id, parsed.value);
      if (!updated) {
        return { content: `Project ${project.id} not found.` };
      }
      const count = updated.setupRecommendations?.length ?? 0;
      return {
        content: JSON.stringify(
          {
            projectID: project.id,
            recommendations: count,
            message: `Proposed ${count} configuration recommendation(s) for the user to review.`,
          },
          null,
          2,
        ),
      };
    },
  });
}
