const IDENTIFIER_KEY_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function formatPropertyPath(basePath: string, key: string): string {
  if (IDENTIFIER_KEY_PATTERN.test(key)) {
    return `${basePath}.${key}`;
  }
  return `${basePath}[${JSON.stringify(key)}]`;
}

function sanitizeNode(value: unknown, ancestors: Set<object>): unknown {
  if (value === null) return null;

  const valueType = typeof value;
  if (valueType === "boolean" || valueType === "string") {
    return value;
  }
  if (valueType === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return 0;
    }
    return value === 0 ? 0 : value;
  }
  if (valueType === "bigint") {
    return String(value);
  }
  if (valueType === "undefined" || valueType === "function" || valueType === "symbol") {
    return null;
  }

  if (typeof value !== "object") {
    return null;
  }

  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }

  if (ancestors.has(value)) {
    throw new TypeError("Cannot sanitize circular reference into strict JSON");
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const length = value.length;
      const cloned: unknown[] = new Array(length);
      for (let index = 0; index < length; index += 1) {
        if (!(index in value)) {
          cloned[index] = null;
          continue;
        }
        const element = value[index];
        if (
          element === undefined ||
          typeof element === "function" ||
          typeof element === "symbol"
        ) {
          cloned[index] = null;
        } else {
          cloned[index] = sanitizeNode(element, ancestors);
        }
      }
      return cloned;
    }

    const cloned: Record<string, unknown> = {};
    const keys = Object.keys(value);
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      const prop = Reflect.get(value, key);
      if (prop === undefined || typeof prop === "function" || typeof prop === "symbol") {
        continue;
      }
      const sanitizedProp = sanitizeNode(prop, ancestors);
      if (key === "__proto__") {
        Object.defineProperty(cloned, key, {
          value: sanitizedProp,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        cloned[key] = sanitizedProp;
      }
    }
    return cloned;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Recursively clones a value while removing own object properties whose value is
 * `undefined` (or non-JSON function/symbol values) and normalizing non-finite numbers
 * (`NaN`, `Infinity`, `-Infinity`) and `-0` to `0`.
 */
export function stripUndefinedJson<T>(value: T): T;
export function stripUndefinedJson(value: unknown): unknown {
  if (value === undefined) return undefined;
  return sanitizeNode(value, new Set<object>());
}

function validateStrictJsonNode(
  value: unknown,
  currentPath: string,
  ancestors: Set<object>,
): void {
  if (value === null) return;

  const valueType = typeof value;
  if (valueType === "boolean" || valueType === "string") {
    return;
  }
  if (valueType === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`Invalid strict JSON number (${String(value)}) at ${currentPath}`);
    }
    return;
  }
  if (
    valueType === "undefined" ||
    valueType === "bigint" ||
    valueType === "function" ||
    valueType === "symbol"
  ) {
    throw new Error(`Expected strict JSON value, got ${valueType} at ${currentPath}`);
  }

  if (typeof value !== "object") {
    throw new Error(`Expected strict JSON value, got ${valueType} at ${currentPath}`);
  }

  if (ancestors.has(value)) {
    throw new Error(`Circular reference detected in JSON value at ${currentPath}`);
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        const itemPath = `${currentPath}[${index}]`;
        if (!(index in value)) {
          throw new Error(`Expected strict JSON value, got sparse array hole at ${itemPath}`);
        }
        validateStrictJsonNode(value[index], itemPath, ancestors);
      }
      return;
    }

    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      const ctor = Reflect.get(value, "constructor");
      const typeName =
        typeof ctor === "function" && typeof ctor.name === "string" && ctor.name.length > 0
          ? ctor.name
          : "non-plain object";
      throw new Error(`Expected plain JSON object, got ${typeName} at ${currentPath}`);
    }

    const symbols = Object.getOwnPropertySymbols(value);
    for (let index = 0; index < symbols.length; index += 1) {
      const sym = symbols[index];
      if (Object.prototype.propertyIsEnumerable.call(value, sym)) {
        throw new Error(
          `Expected strict JSON object without symbol keys, got ${String(sym)} at ${currentPath}[${String(sym)}]`,
        );
      }
    }

    const keys = Object.keys(value);
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      const prop = Reflect.get(value, key);
      validateStrictJsonNode(prop, formatPropertyPath(currentPath, key), ancestors);
    }
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Recursively asserts that `value` is 100% strict JSON (no `undefined`, `NaN`,
 * `Infinity`, `bigint`, `function`, `symbol`, non-plain objects, or cycles).
 */
export function assertStrictJsonValue(value: unknown, path = "$"): void {
  validateStrictJsonNode(value, path, new Set<object>());
}
