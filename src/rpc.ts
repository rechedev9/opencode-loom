import { Rpc } from "@opencode/plugin";
import { anyObjectSchema } from "./rpc-schema-common.ts";
import { crossProjectMethodSchemas } from "./rpc-schema-cross.ts";
import { lifecycleMethodSchemas } from "./rpc-schema-lifecycle.ts";
import { miscMethodSchemas } from "./rpc-schema-misc.ts";
import { projectMethodSchemas } from "./rpc-schema-projects.ts";
import { suggestionMethodSchemas } from "./rpc-schema-suggestions.ts";
import { threadMethodSchemas } from "./rpc-schema-threads.ts";

export const ProjectsRpc = Rpc.define({
  id: "projects",
  methods: {
    ...projectMethodSchemas,
    ...threadMethodSchemas,
    ...suggestionMethodSchemas,
    ...miscMethodSchemas,
    ...crossProjectMethodSchemas,
    ...lifecycleMethodSchemas,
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
