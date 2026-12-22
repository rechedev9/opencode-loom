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
  },
  events: {
    updated: {
      schema: {
        type: "object",
        properties: {
          projectID: { type: "string" },
          threadID: { type: "string" },
          reason: { type: "string" },
        },
        required: ["projectID", "reason"],
        additionalProperties: false,
      },
    },
  },
});
