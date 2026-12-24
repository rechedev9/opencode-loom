import { Rpc } from "@opencode/plugin";

const anyObjectSchema = {
  type: "object",
  additionalProperties: true,
} as const;

const emptyInputSchema = {
  type: "object",
  additionalProperties: false,
} as const;

export const ProjectsRpc = Rpc.define({
  id: "projects",
  methods: {
    listProjects: {
      input: emptyInputSchema,
      output: {
        type: "object",
        properties: {
          projects: { type: "array", items: anyObjectSchema },
        },
        required: ["projects"],
        additionalProperties: false,
      },
    },
    getProject: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          sessionID: { type: "string" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          snapshot: { anyOf: [anyObjectSchema, { type: "null" }] },
        },
        required: ["snapshot"],
        additionalProperties: false,
      },
    },
    createProject: {
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
          goal: { type: "string" },
          directory: { type: "string" },
          instructions: { type: "string" },
          pinned: { type: "boolean" },
          icon: { type: "string" },
          color: { type: "string" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          snapshot: anyObjectSchema,
        },
        required: ["snapshot"],
        additionalProperties: false,
      },
      errors: {
        invalid_input: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
    updateProject: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          name: { type: "string" },
          goal: { type: "string" },
          instructions: { type: "string" },
          pinned: { type: "boolean" },
          paused: { type: "boolean" },
          icon: { type: "string" },
          color: { type: "string" },
          coordinatorModel: { type: "string" },
          threadModel: { type: "string" },
          modelTiers: {
            type: "object",
            properties: {
              fast: { type: "string" },
              standard: { type: "string" },
              heavy: { type: "string" },
            },
            additionalProperties: false,
          },
          allowCrossProjectMessaging: { type: "boolean" },
          maxConcurrentThreads: { type: "number" },
          verifyCommand: { type: "string" },
          verifyTimeoutMs: { type: "number" },
          autoFixCi: { type: "boolean" },
          autoEscalateTier: { type: "boolean" },
        },
        required: ["projectID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          snapshot: anyObjectSchema,
        },
        required: ["snapshot"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
      },
    },
    deleteProject: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
        },
        required: ["projectID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          deleted: { type: "boolean" },
        },
        required: ["deleted"],
        additionalProperties: false,
      },
    },
    spawnThread: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          title: { type: "string" },
          prompt: { type: "string" },
          isolate: { type: "boolean" },
          branch: { type: "string" },
          model: { type: "string" },
          tier: { type: "string", enum: ["fast", "standard", "heavy"] },
          dependsOn: { type: "array", items: { type: "string" } },
        },
        required: ["projectID", "title", "prompt"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          thread: anyObjectSchema,
        },
        required: ["thread"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
      },
    },
    sendToThread: {
      input: {
        type: "object",
        properties: {
          threadID: { type: "string" },
          message: { type: "string" },
        },
        required: ["threadID", "message"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          thread: anyObjectSchema,
        },
        required: ["thread"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { threadID: { type: "string" } },
          required: ["threadID"],
          additionalProperties: false,
        },
      },
    },
    stopThread: {
      input: {
        type: "object",
        properties: {
          threadID: { type: "string" },
        },
        required: ["threadID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          interrupted: { type: "boolean" },
        },
        required: ["interrupted"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { threadID: { type: "string" } },
          required: ["threadID"],
          additionalProperties: false,
        },
      },
    },
    setThreadStatus: {
      input: {
        type: "object",
        properties: {
          threadID: { type: "string" },
          status: { type: "string" },
          subtitle: { type: "string" },
        },
        required: ["threadID", "status"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          thread: anyObjectSchema,
        },
        required: ["thread"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { threadID: { type: "string" } },
          required: ["threadID"],
          additionalProperties: false,
        },
      },
    },
    setThreadModel: {
      input: {
        type: "object",
        properties: {
          threadID: { type: "string" },
          model: { type: "string" },
        },
        required: ["threadID", "model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          thread: anyObjectSchema,
          model: { anyOf: [{ type: "string" }, { type: "null" }] },
        },
        required: ["thread", "model"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { threadID: { type: "string" } },
          required: ["threadID"],
          additionalProperties: false,
        },
        invalid_input: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
    writeMemory: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          key: { type: "string" },
          content: { type: "string" },
        },
        required: ["projectID", "key", "content"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          snapshot: anyObjectSchema,
        },
        required: ["snapshot"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
      },
    },
    deleteMemory: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          key: { type: "string" },
        },
        required: ["projectID", "key"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          snapshot: anyObjectSchema,
        },
        required: ["snapshot"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
      },
    },
    getThreadTimeline: {
      input: {
        type: "object",
        properties: {
          threadID: { type: "string" },
          limit: { type: "number" },
        },
        required: ["threadID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          thread: anyObjectSchema,
          messages: { type: "array", items: anyObjectSchema },
          todos: { type: "array", items: anyObjectSchema },
          activeStep: { anyOf: [anyObjectSchema, { type: "null" }] },
          pendingPermissions: { type: "array", items: anyObjectSchema },
          pendingForms: { type: "array", items: anyObjectSchema },
          model: { anyOf: [{ type: "string" }, { type: "null" }] },
          sessionMissing: { type: "boolean" },
        },
        required: [
          "thread",
          "messages",
          "todos",
          "activeStep",
          "pendingPermissions",
          "pendingForms",
          "model",
          "sessionMissing",
        ],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { threadID: { type: "string" } },
          required: ["threadID"],
          additionalProperties: false,
        },
      },
    },
    replyPermission: {
      input: {
        type: "object",
        properties: {
          threadID: { type: "string" },
          requestID: { type: "string" },
          decision: { type: "string", enum: ["once", "always", "reject"] },
          message: { type: "string" },
        },
        required: ["threadID", "requestID", "decision"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          replied: { type: "boolean" },
        },
        required: ["replied"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { threadID: { type: "string" } },
          required: ["threadID"],
          additionalProperties: false,
        },
        invalid_input: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
    replyForm: {
      input: {
        type: "object",
        properties: {
          threadID: { type: "string" },
          formID: { type: "string" },
          answer: { anyOf: [anyObjectSchema, { type: "string" }] },
        },
        required: ["threadID", "formID", "answer"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          replied: { type: "boolean" },
        },
        required: ["replied"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { threadID: { type: "string" } },
          required: ["threadID"],
          additionalProperties: false,
        },
        invalid_input: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
    adoptSession: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          name: { type: "string" },
          goal: { type: "string" },
          directory: { type: "string" },
          instructions: { type: "string" },
        },
        required: ["sessionID", "name"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          snapshot: anyObjectSchema,
        },
        required: ["snapshot"],
        additionalProperties: false,
      },
      errors: {
        invalid_input: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
        not_found: {
          type: "object",
          properties: { sessionID: { type: "string" } },
          required: ["sessionID"],
          additionalProperties: false,
        },
      },
    },
    cleanupThreads: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          statuses: { type: "array", items: { type: "string" } },
          mode: { type: "string", enum: ["resolve", "delete"] },
          olderThanHours: { type: "number" },
          removeSessions: { type: "boolean" },
        },
        required: ["projectID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          affected: { type: "number" },
          threadIDs: { type: "array", items: { type: "string" } },
        },
        required: ["affected", "threadIDs"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
      },
    },
    getProjectUsage: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
        },
        required: ["projectID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          totalInputTokens: { type: "number" },
          totalOutputTokens: { type: "number" },
          totalCostUsd: { type: "number" },
          coordinator: {
            type: "object",
            properties: {
              inputTokens: { type: "number" },
              outputTokens: { type: "number" },
              costUsd: { type: "number" },
            },
            required: ["inputTokens", "outputTokens", "costUsd"],
            additionalProperties: false,
          },
          threads: {
            type: "array",
            items: {
              type: "object",
              properties: {
                threadID: { type: "string" },
                title: { type: "string" },
                model: { anyOf: [{ type: "string" }, { type: "null" }] },
                inputTokens: { type: "number" },
                outputTokens: { type: "number" },
                costUsd: { type: "number" },
              },
              required: ["threadID", "title", "model", "inputTokens", "outputTokens", "costUsd"],
              additionalProperties: false,
            },
          },
        },
        required: [
          "projectID",
          "totalInputTokens",
          "totalOutputTokens",
          "totalCostUsd",
          "coordinator",
          "threads",
        ],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
      },
    },
    addContextItem: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          kind: { type: "string", enum: ["repo", "folder", "file", "url"] },
          label: { type: "string" },
          target: { type: "string" },
        },
        required: ["projectID", "kind", "label", "target"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          snapshot: anyObjectSchema,
        },
        required: ["snapshot"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
        invalid_input: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
    removeContextItem: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          itemID: { type: "string" },
        },
        required: ["projectID", "itemID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          snapshot: anyObjectSchema,
        },
        required: ["snapshot"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
      },
    },
    listAutomations: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
        },
        required: ["projectID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          automations: { type: "array", items: anyObjectSchema },
          supported: { type: "boolean" },
        },
        required: ["automations", "supported"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
      },
    },
    createAutomation: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          name: { type: "string" },
          prompt: { type: "string" },
          schedule: { type: "string" },
        },
        required: ["projectID", "name", "prompt", "schedule"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          automation: anyObjectSchema,
        },
        required: ["automation"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
        invalid_input: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
        unavailable: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
    deleteAutomation: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          automationID: { type: "string" },
        },
        required: ["projectID", "automationID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          deleted: { type: "boolean" },
        },
        required: ["deleted"],
        additionalProperties: false,
      },
    },
    refreshPrStatus: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          threadID: { type: "string" },
        },
        required: ["projectID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          updated: { type: "number" },
          threads: { type: "array", items: anyObjectSchema },
        },
        required: ["updated", "threads"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
      },
    },
    moveSessionToProject: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          sessionID: { type: "string" },
          title: { type: "string" },
        },
        required: ["projectID", "sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          thread: anyObjectSchema,
        },
        required: ["thread"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: {
            projectID: { type: "string" },
            sessionID: { type: "string" },
          },
          additionalProperties: false,
        },
        invalid_input: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
    getWorkspaceOverview: {
      input: emptyInputSchema,
      output: {
        type: "object",
        properties: {
          totalProjects: { type: "number" },
          totalWorking: { type: "number" },
          totalWaiting: { type: "number" },
          totalReview: { type: "number" },
          totalQueued: { type: "number" },
          totalSnoozed: { type: "number" },
          projects: { type: "array", items: anyObjectSchema },
          attentionThreads: { type: "array", items: anyObjectSchema },
        },
        required: [
          "totalProjects",
          "totalWorking",
          "totalWaiting",
          "totalReview",
          "totalQueued",
          "totalSnoozed",
          "projects",
          "attentionThreads",
        ],
        additionalProperties: false,
      },
    },
    snoozeThread: {
      input: {
        type: "object",
        properties: {
          threadID: { type: "string" },
          durationMinutes: { type: "number" },
          note: { type: "string" },
        },
        required: ["threadID", "durationMinutes"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          thread: anyObjectSchema,
        },
        required: ["thread"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { threadID: { type: "string" } },
          required: ["threadID"],
          additionalProperties: false,
        },
        invalid_input: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
    unsnoozeThread: {
      input: {
        type: "object",
        properties: {
          threadID: { type: "string" },
        },
        required: ["threadID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          thread: anyObjectSchema,
        },
        required: ["thread"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { threadID: { type: "string" } },
          required: ["threadID"],
          additionalProperties: false,
        },
      },
    },
    readArtifactContent: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          artifactID: { type: "string" },
        },
        required: ["projectID", "artifactID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          artifact: anyObjectSchema,
          content: { type: "string" },
          truncated: { type: "boolean" },
          missing: { type: "boolean" },
        },
        required: ["artifact", "content", "truncated", "missing"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: {
            projectID: { type: "string" },
            artifactID: { type: "string" },
          },
          additionalProperties: false,
        },
      },
    },
    exportProjectHandoff: {
      input: {
        type: "object",
        properties: {
          projectID: { type: "string" },
        },
        required: ["projectID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          markdown: { type: "string" },
          suggestedFilename: { type: "string" },
        },
        required: ["markdown", "suggestedFilename"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { projectID: { type: "string" } },
          required: ["projectID"],
          additionalProperties: false,
        },
      },
    },
    resolveCollision: {
      input: {
        type: "object",
        properties: {
          threadID: { type: "string" },
          action: { type: "string", enum: ["wait", "isolate", "dismiss"] },
          otherThreadID: { type: "string" },
        },
        required: ["threadID", "action"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          thread: anyObjectSchema,
        },
        required: ["thread"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { threadID: { type: "string" } },
          required: ["threadID"],
          additionalProperties: false,
        },
        invalid_input: {
          type: "object",
          properties: { reason: { type: "string" } },
          required: ["reason"],
          additionalProperties: false,
        },
      },
    },
  },
  events: {
    updated: {
      schema: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          threadID: { type: "string" },
          reason: { type: "string" },
          thread: anyObjectSchema,
        },
        required: ["projectID", "reason"],
        additionalProperties: false,
      },
    },
  },
});
