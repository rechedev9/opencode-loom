import type { Plugin } from "@opencode/plugin";
import { stripUndefinedJson } from "./rpc-sanitize.ts";
import { ProjectsRpc } from "./rpc.ts";
import { createCrossProjectRpcHandlers } from "./rpc-handlers-cross.ts";
import { createLifecycleRpcHandlers } from "./rpc-handlers-lifecycle.ts";
import { createProjectRpcHandlers } from "./rpc-handlers-projects.ts";
import { createSuggestionRpcHandlers } from "./rpc-handlers-suggestions.ts";
import { createThreadRpcHandlers } from "./rpc-handlers-threads.ts";
import type { ProjectsRpcDeps } from "./rpc-handlers-deps.ts";

function wrapSanitizedRpcMethod(fn: Function): Function {
  return async function (this: unknown, input: unknown, context: unknown): Promise<unknown> {
    const returnedErrors = new WeakSet<object>();
    let effectiveContext = context;
    if (typeof context === "object" && context !== null) {
      const rawError = Reflect.get(context, "error");
      if (typeof rawError === "function") {
        const wrappedError = new Proxy(rawError, {
          apply(target, thisArg, argArray) {
            const sanitizedArgs =
              argArray.length >= 3 && argArray[2] !== undefined
                ? [argArray[0], argArray[1], stripUndefinedJson(argArray[2]), ...argArray.slice(3)]
                : argArray;
            const err: unknown = Reflect.apply(target, thisArg, sanitizedArgs);
            if (typeof err === "object" && err !== null) {
              returnedErrors.add(err);
            }
            return err;
          },
        });
        effectiveContext = new Proxy(context, {
          get(target, propKey, receiver) {
            if (propKey === "error") return wrappedError;
            return Reflect.get(target, propKey, receiver);
          },
        });
      }
    }
    const result: unknown = await Reflect.apply(fn, this, [input, effectiveContext]);
    if (typeof result === "object" && result !== null && returnedErrors.has(result)) {
      return result;
    }
    return stripUndefinedJson(result);
  };
}

function wrapSanitizedRpcHandlers<THandlers extends object>(handlers: THandlers): THandlers {
  const wrappedCache = new Map<PropertyKey, Function>();
  const getWrapped = (propKey: PropertyKey, value: unknown): unknown => {
    if (typeof value !== "function") return value;
    const cached = wrappedCache.get(propKey);
    if (cached) return cached;
    const wrapped = wrapSanitizedRpcMethod(value);
    wrappedCache.set(propKey, wrapped);
    return wrapped;
  };
  return new Proxy(handlers, {
    get(target, propKey, receiver) {
      return getWrapped(propKey, Reflect.get(target, propKey, receiver));
    },
    getOwnPropertyDescriptor(target, propKey) {
      const desc = Reflect.getOwnPropertyDescriptor(target, propKey);
      if (!desc || !("value" in desc)) return desc;
      return { ...desc, value: getWrapped(propKey, desc.value) };
    },
  });
}

export function registerProjectsRpc(
  rpc: Pick<Plugin.Context["rpc"], "register">,
  deps: ProjectsRpcDeps,
) {
  return rpc.register(
    ProjectsRpc,
    wrapSanitizedRpcHandlers({
      ...createProjectRpcHandlers(deps),
      ...createThreadRpcHandlers(deps),
      ...createCrossProjectRpcHandlers(deps),
      ...createLifecycleRpcHandlers(deps),
      ...createSuggestionRpcHandlers(deps),
    }),
  );
}
