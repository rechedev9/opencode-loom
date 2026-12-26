import { anyObjectSchema, defineSchema, emptyInputSchema } from "./rpc-schema-common.ts";

export const projectMethodSchemas = defineSchema({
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
        allowExternalAccess: { type: "boolean" },
        maxConcurrentThreads: { type: "number" },
        verifyCommand: { type: "string" },
        verifyTimeoutMs: { type: "number" },
        autoFixCi: { type: "boolean" },
        autoEscalateTier: { type: "boolean" },
        autoContinueAfterLimit: { type: "boolean" },
        notifications: { type: "string", enum: ["all", "important", "off"] },
        threadStartMode: { type: "string", enum: ["auto", "propose"] },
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
});
