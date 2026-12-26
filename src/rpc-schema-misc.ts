import { anyObjectSchema, defineSchema, emptyInputSchema } from "./rpc-schema-common.ts";

export const miscMethodSchemas = defineSchema({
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
});
