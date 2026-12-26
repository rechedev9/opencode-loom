import { anyObjectSchema, defineSchema } from "./rpc-schema-common.ts";
import { SETUP_RECOMMENDATION_KINDS } from "./suggestions.ts";

const suggestionItemSchema = {
  type: "object",
  properties: {
    title: { type: "string" },
    prompt: { type: "string" },
    reason: { type: "string" },
    tier: { type: "string", enum: ["fast", "standard", "heavy"] },
    isolate: { type: "boolean" },
    model: { type: "string" },
    dependsOn: { type: "array", items: { type: "string" } },
  },
  required: ["title", "prompt"],
  additionalProperties: false,
} as const;

const setupRecommendationItemSchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: [...SETUP_RECOMMENDATION_KINDS] },
    label: { type: "string" },
    value: { type: "string" },
    enabled: { type: "boolean" },
  },
  required: ["kind", "label", "value"],
  additionalProperties: false,
} as const;

const notFoundErrorSchema = {
  type: "object",
  properties: { projectID: { type: "string" } },
  required: ["projectID"],
  additionalProperties: false,
} as const;

const invalidInputErrorSchema = {
  type: "object",
  properties: { reason: { type: "string" } },
  required: ["reason"],
  additionalProperties: false,
} as const;

export const suggestionMethodSchemas = defineSchema({
  suggestThreads: {
    input: {
      type: "object",
      properties: {
        projectID: { type: "string" },
        append: { type: "boolean" },
        suggestions: { type: "array", items: suggestionItemSchema },
      },
      required: ["projectID", "suggestions"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { snapshot: anyObjectSchema },
      required: ["snapshot"],
      additionalProperties: false,
    },
    errors: { not_found: notFoundErrorSchema, invalid_input: invalidInputErrorSchema },
  },
  dismissSuggestedThread: {
    input: {
      type: "object",
      properties: {
        projectID: { type: "string" },
        suggestionID: { type: "string" },
      },
      required: ["projectID"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { snapshot: anyObjectSchema },
      required: ["snapshot"],
      additionalProperties: false,
    },
    errors: { not_found: notFoundErrorSchema },
  },
  startSuggestedThread: {
    input: {
      type: "object",
      properties: {
        projectID: { type: "string" },
        suggestionID: { type: "string" },
      },
      required: ["projectID", "suggestionID"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        snapshot: anyObjectSchema,
        thread: anyObjectSchema,
      },
      required: ["snapshot"],
      additionalProperties: false,
    },
    errors: { not_found: notFoundErrorSchema, invalid_input: invalidInputErrorSchema },
  },
  startAllSuggestedThreads: {
    input: {
      type: "object",
      properties: { projectID: { type: "string" } },
      required: ["projectID"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        snapshot: anyObjectSchema,
        startedCount: { type: "number" },
      },
      required: ["snapshot", "startedCount"],
      additionalProperties: false,
    },
    errors: { not_found: notFoundErrorSchema },
  },
  proposeSetup: {
    input: {
      type: "object",
      properties: {
        projectID: { type: "string" },
        recommendations: { type: "array", items: setupRecommendationItemSchema },
      },
      required: ["projectID", "recommendations"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { snapshot: anyObjectSchema },
      required: ["snapshot"],
      additionalProperties: false,
    },
    errors: { not_found: notFoundErrorSchema, invalid_input: invalidInputErrorSchema },
  },
  applySetupRecommendations: {
    input: {
      type: "object",
      properties: {
        projectID: { type: "string" },
        enabledIndices: { type: "array", items: { type: "number" } },
      },
      required: ["projectID"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { snapshot: anyObjectSchema },
      required: ["snapshot"],
      additionalProperties: false,
    },
    errors: { not_found: notFoundErrorSchema },
  },
  dismissSetupRecommendations: {
    input: {
      type: "object",
      properties: { projectID: { type: "string" } },
      required: ["projectID"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: { snapshot: anyObjectSchema },
      required: ["snapshot"],
      additionalProperties: false,
    },
    errors: { not_found: notFoundErrorSchema },
  },
});
