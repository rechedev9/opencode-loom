export function defineSchema<const T>(value: T): T {
  return value;
}

export const anyObjectSchema = defineSchema({
  type: "object",
  additionalProperties: true,
});

export const emptyInputSchema = defineSchema({
  type: "object",
  additionalProperties: false,
});
