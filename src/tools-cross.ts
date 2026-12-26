import type { Plugin } from "@opencode/plugin";
import {
  findProjectByReference,
  parseCrossProjectManageAction,
  type CrossProjectService,
} from "./cross-project.ts";
import { redactSensitiveText } from "./security.ts";
import { readString } from "./server-helpers.ts";
import type { ProjectStore } from "./store.ts";

type ToolTransform = Pick<Plugin.Context["tool"], "transform">["transform"];

export type CrossProjectToolEditor = Parameters<Parameters<ToolTransform>[0]>[0];

export interface CrossProjectToolRuntime {
  readonly store: ProjectStore;
  readonly crossProject: CrossProjectService;
  readonly rejectIfWorkerSession: (
    toolName: string,
    sessionID: string,
  ) => Promise<{ content: string } | undefined>;
}

export function registerCrossProjectTools(
  editor: CrossProjectToolEditor,
  runtime: CrossProjectToolRuntime,
): void {
  const { store, crossProject, rejectIfWorkerSession } = runtime;

  editor.add({
    name: "project_message_project",
    description:
      "Send a synthetic coordination message to another project's Coordinator when cross-project messaging is allowed on both projects. The first message for a project pair stays pending until the user explicitly approves it once or always.",
    input: {
      type: "object",
      properties: {
        targetProjectNameOrID: {
          type: "string",
          description: "Target project ID or exact project name",
        },
        message: {
          type: "string",
          description: "Message content to deliver to the target project's Coordinator",
        },
      },
      required: ["targetProjectNameOrID", "message"],
      additionalProperties: false,
    },
    execute: async (rawInput, context) => {
      const denied = await rejectIfWorkerSession("project_message_project", context.sessionID);
      if (denied) return denied;
      const targetRef = readString(rawInput, "targetProjectNameOrID")?.trim();
      const message = readString(rawInput, "message")?.trim();
      if (!targetRef || !message) {
        return { content: "targetProjectNameOrID and message are required." };
      }
      const sourceProject = await store.findProjectBySession(context.sessionID);
      if (!sourceProject) {
        return { content: "Current session does not belong to a project." };
      }
      if (sourceProject.allowCrossProjectMessaging === false) {
        return {
          content: `Project "${redactSensitiveText(sourceProject.name)}" has cross-project messaging disabled.`,
        };
      }
      const allProjects = await store.listProjects();
      const targetProject = findProjectByReference(allProjects, targetRef);
      if (!targetProject) {
        return { content: `Target project "${targetRef}" not found.` };
      }
      if (targetProject.id === sourceProject.id) {
        return { content: "Target project must be a different project." };
      }
      if (targetProject.allowCrossProjectMessaging === false) {
        return {
          content: `Target project "${redactSensitiveText(targetProject.name)}" has cross-project messaging disabled.`,
        };
      }
      const outcome = await crossProject.requestMessage({
        source: sourceProject,
        target: targetProject,
        message,
        fromSessionID: context.sessionID,
      });
      return { content: outcome.content };
    },
  });

  editor.add({
    name: "project_read_project",
    description:
      "Read a redacted summary (goal, instructions, memory, threads and artifacts) of another project. Requires the target project to allow external access or explicit user approval.",
    input: {
      type: "object",
      properties: {
        projectID: {
          type: "string",
          description: "Target project ID",
        },
        projectName: {
          type: "string",
          description: "Target project exact name (case-insensitive)",
        },
      },
      additionalProperties: false,
    },
    execute: async (rawInput, context) => {
      const denied = await rejectIfWorkerSession("project_read_project", context.sessionID);
      if (denied) return denied;
      const projectID = readString(rawInput, "projectID")?.trim() ?? "";
      const projectName = readString(rawInput, "projectName")?.trim() ?? "";
      if (!projectID && !projectName) {
        return { content: "projectID or projectName is required." };
      }
      const sourceProject = await store.findProjectBySession(context.sessionID);
      if (!sourceProject) {
        return { content: "Current session does not belong to a project." };
      }
      const allProjects = await store.listProjects();
      const targetProject =
        (projectID ? allProjects.find((item) => item.id === projectID) : undefined) ??
        (projectName ? findProjectByReference(allProjects, projectName) : undefined);
      const reference = projectID || projectName;
      if (!targetProject) {
        return { content: `Target project "${reference}" not found.` };
      }
      if (targetProject.id === sourceProject.id) {
        return { content: "Target project must be a different project." };
      }
      const outcome = await crossProject.requestRead({
        source: sourceProject,
        target: targetProject,
      });
      return { content: outcome.content };
    },
  });

  editor.add({
    name: "project_manage_external_thread",
    description:
      "Stop, rename, resolve or reopen a thread in another project. Requires the target project to allow external access or explicit user approval.",
    input: {
      type: "object",
      properties: {
        projectID: { type: "string", description: "Target project ID" },
        threadID: { type: "string", description: "Target thread ID inside the project" },
        action: {
          type: "string",
          enum: ["stop", "rename", "resolve", "reopen"],
          description: "Manage action to apply to the external thread",
        },
        title: {
          type: "string",
          description: "New thread title; required when action is rename",
        },
      },
      required: ["projectID", "threadID", "action"],
      additionalProperties: false,
    },
    execute: async (rawInput, context) => {
      const denied = await rejectIfWorkerSession(
        "project_manage_external_thread",
        context.sessionID,
      );
      if (denied) return denied;
      const projectID = readString(rawInput, "projectID")?.trim() ?? "";
      const threadID = readString(rawInput, "threadID")?.trim() ?? "";
      const rawAction = readString(rawInput, "action");
      const title = readString(rawInput, "title");
      if (!projectID || !threadID || !rawAction) {
        return { content: "projectID, threadID and action are required." };
      }
      const action = parseCrossProjectManageAction(rawAction);
      if (!action) {
        return {
          content: `Invalid action "${rawAction}". Expected stop, rename, resolve, or reopen.`,
        };
      }
      const sourceProject = await store.findProjectBySession(context.sessionID);
      if (!sourceProject) {
        return { content: "Current session does not belong to a project." };
      }
      const targetProject = await store.getProject(projectID);
      if (!targetProject) {
        return { content: `Target project "${projectID}" not found.` };
      }
      if (targetProject.id === sourceProject.id) {
        return { content: "Target project must be a different project." };
      }
      if (action === "rename" && !(title ?? "").trim()) {
        return { content: "title is required for rename action." };
      }
      const outcome = await crossProject.requestManage({
        source: sourceProject,
        target: targetProject,
        threadID,
        action,
        ...(title !== undefined ? { title } : {}),
      });
      return { content: outcome.content };
    },
  });
}
