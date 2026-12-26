import { defineSchema } from "./rpc-schema-common.ts";

export const crossProjectMethodSchemas = defineSchema({
  decideCrossProjectMessage: {
    input: {
      type: "object",
      properties: {
        approvalID: { type: "string" },
        decision: { type: "string", enum: ["once", "always", "deny"] },
      },
      required: ["approvalID", "decision"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        resolved: { type: "boolean" },
        decision: { type: "string", enum: ["once", "always", "deny"] },
        kind: { type: "string" },
        delivered: { type: "boolean" },
        reason: { type: "string" },
      },
      required: ["resolved", "decision"],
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
        properties: { approvalID: { type: "string" } },
        required: ["approvalID"],
        additionalProperties: false,
      },
    },
  },
});
