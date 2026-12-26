import { anyObjectSchema, defineSchema } from "./rpc-schema-common.ts";

export const threadMethodSchemas = defineSchema({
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
});
