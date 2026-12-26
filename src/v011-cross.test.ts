import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "@opencode/plugin";
import {
  buildCrossProjectReadSummary,
  findProjectByReference,
  isCrossProjectPairAllowed,
  parseCrossProjectDecision,
  parseCrossProjectManageAction,
} from "./cross-project.ts";
import { setupProjectsPlugin, type ProjectsPluginContext } from "./index.ts";
import { ProjectsRpc } from "./rpc.ts";
import { prop, readString } from "./server-helpers.ts";
import { ProjectStore } from "./store.ts";
import type { ProjectRecord, ThreadRecord } from "./types.ts";

type SessionInfo = Awaited<ReturnType<Plugin.Context["session"]["get"]>>;

type RpcHandlerMap = Record<
  string,
  (
    input: unknown,
    context: {
      signal: AbortSignal;
      error: (
        type: string,
        message: string,
        data?: unknown,
      ) => { __rpcError: true; type: string; message: string; data?: unknown };
    },
  ) => Promise<unknown>
>;

interface SyntheticRecord {
  readonly sessionID: string;
  readonly description?: string | null;
  readonly text: string;
  readonly metadata?: Record<string, unknown>;
  readonly delivery?: string | null;
  readonly resume?: boolean | null;
}

function makeSessionInfo(id: string, directory: string): SessionInfo {
  return {
    id,
    projectID: "proj_sys",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1000, updated: 1000 },
    location: { directory },
  };
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "proj_1",
    name: "Alpha",
    goal: "Objetivo base",
    directory: "C:\\Repos\\Alpha",
    coordinatorSessionID: "ses_coord_1",
    instructions: "Instrucciones base",
    pinned: true,
    paused: false,
    contextItems: [],
    memory: [],
    artifacts: [],
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeThread(overrides: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: "thr_1",
    projectID: "proj_1",
    sessionID: "ses_worker_1",
    title: "Worker",
    goal: "Trabajo",
    status: "working",
    subtitle: "En curso",
    directory: "C:\\Repos\\Alpha",
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function createV011Harness(directory: string) {
  const sessions = new Map<string, SessionInfo>();
  const synthetics: SyntheticRecord[] = [];
  const interrupts: Array<{ sessionID: string; resume?: boolean | null }> = [];
  const rpcEvents: Array<{ name: string; payload: unknown }> = [];
  const handlers: RpcHandlerMap = {};
  const toolHandlers = new Map<
    string,
    (input: unknown, context: Record<string, unknown>) => Promise<unknown>
  >();
  const failSyntheticSessions = new Set<string>();

  let closed = false;
  let waitingResolve: (() => void) | undefined;
  let nextSessionSeq = 1;

  const rpcRegister: ProjectsPluginContext["rpc"]["register"] = async (
    definition,
    registeredHandlers,
  ) => {
    if (definition.id === ProjectsRpc.id) {
      for (const [name, fn] of Object.entries(registeredHandlers)) {
        if (typeof fn === "function") {
          handlers[name] = (input, context) =>
            Promise.resolve(Reflect.apply(fn, undefined, [input, context]));
        }
      }
    }
    return {
      dispose: async () => undefined,
      events: {
        emit: async (...args) => {
          const [name, payload] = args;
          rpcEvents.push({ name: String(name), payload });
        },
      },
    };
  };

  const subscribeEvents: ProjectsPluginContext["event"]["subscribe"] = (subOptions) => {
    const signal = subOptions?.signal;
    return {
      async *[Symbol.asyncIterator]() {
        while (!signal?.aborted && !closed) {
          await new Promise<void>((resolve) => {
            waitingResolve = resolve;
            signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      },
    };
  };

  const ctx: ProjectsPluginContext = {
    location: { directory },
    session: {
      create: async (input) => {
        const targetDir = input?.location?.directory ?? directory;
        const id = `ses_created_${nextSessionSeq}`;
        nextSessionSeq += 1;
        const info = makeSessionInfo(id, targetDir);
        sessions.set(id, info);
        return info;
      },
      get: async (input) => {
        const existing = sessions.get(input.sessionID);
        if (!existing) throw new Error(`SessionNotFoundError: ${input.sessionID}`);
        return existing;
      },
      remove: async (input) => {
        sessions.delete(input.sessionID);
      },
      switchAgent: async () => undefined,
      switchModel: async () => undefined,
      prompt: async (input) => ({
        id: "msg_user_1",
        sessionID: input.sessionID,
        time: { created: 1000 },
        type: "user",
        payload: { text: input.text },
        delivery: "queue",
      }),
      synthetic: async (input) => {
        if (failSyntheticSessions.has(input.sessionID)) {
          throw new Error("synthetic boom");
        }
        synthetics.push({
          sessionID: input.sessionID,
          description: input.description,
          text: input.text,
          metadata: input.metadata,
          delivery: input.delivery,
          resume: input.resume,
        });
        return {
          id: "msg_syn_1",
          sessionID: input.sessionID,
          time: { created: 1000 },
          type: "synthetic",
          payload: { text: input.text },
          delivery: "queue",
        };
      },
      interrupt: async (input) => {
        interrupts.push({ sessionID: input.sessionID, resume: input.resume });
        return { interrupted: true };
      },
      update: async () => undefined,
      context: async () => [],
      form: {
        list: async () => [],
        get: async () => {
          throw new Error("FormNotFoundError");
        },
        reply: async () => undefined,
      },
      instructions: {
        entry: {
          put: async () => undefined,
        },
      },
    },
    permission: {
      list: async () => [],
      reply: async () => undefined,
    },
    agent: {
      transform: async () => ({ dispose: async () => undefined }),
    },
    tool: {
      transform: async (transform) => {
        await transform({
          list: () => [],
          get: () => undefined,
          namespace: () => undefined,
          add: (toolDef) => {
            toolHandlers.set(toolDef.name, (input, context) =>
              Promise.resolve(Reflect.apply(toolDef.execute, undefined, [input, context])),
            );
          },
          update: () => undefined,
          remove: () => undefined,
        });
        return { dispose: async () => undefined };
      },
      hook: async () => ({ dispose: async () => undefined }),
    },
    rpc: {
      register: rpcRegister,
    },
    event: {
      subscribe: subscribeEvents,
    },
  };

  const callRpc = async (method: string, input: unknown): Promise<unknown> => {
    const handler = handlers[method];
    assert.ok(handler, `RPC handler "${method}" must be registered`);
    const controller = new AbortController();
    return handler(input, {
      signal: controller.signal,
      error: (type, message, data) => ({ __rpcError: true, type, message, data }),
    });
  };

  const callTool = async (
    name: string,
    input: unknown,
    toolCtx: { sessionID: string },
  ): Promise<unknown> => {
    const fn = toolHandlers.get(name);
    assert.ok(fn, `Tool "${name}" must be registered`);
    const controller = new AbortController();
    return fn(input, {
      sessionID: toolCtx.sessionID,
      agent: "project-coordinator",
      messageID: "msg_default_1",
      id: "call_default_1",
      signal: controller.signal,
      progress: async () => undefined,
      tool: {
        call: async () => {
          throw new Error("Nested tool call not mocked");
        },
      },
    });
  };

  const closeEvents = (): void => {
    closed = true;
    if (waitingResolve) {
      const resolve = waitingResolve;
      waitingResolve = undefined;
      resolve();
    }
  };

  return {
    ctx,
    synthetics,
    interrupts,
    rpcEvents,
    failSyntheticSessions,
    callRpc,
    callTool,
    closeEvents,
  };
}

function readToolContent(result: unknown): string {
  const content = prop(result, "content");
  assert.equal(typeof content, "string");
  return String(content);
}

function hasEvent(
  harness: { rpcEvents: Array<{ name: string; payload: unknown }> },
  projectID: string,
  reason: string,
): boolean {
  return harness.rpcEvents.some(
    (evt) =>
      evt.name === "updated" &&
      Reflect.get(Object(evt.payload), "projectID") === projectID &&
      Reflect.get(Object(evt.payload), "reason") === reason,
  );
}

async function withTempDir(prefix: string, run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test("v0.11 cross: aprobación de mensajes por par, denegación, allowlist y apagado", async () => {
  await withTempDir("opencode-projects-v011-msg-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(
      makeProject({
        id: "proj_a",
        name: "Alpha",
        coordinatorSessionID: "ses_coord_a",
        directory: "C:\\Repos\\Alpha",
      }),
    );
    await store.saveProject(
      makeProject({
        id: "proj_b",
        name: "Beta",
        coordinatorSessionID: "ses_coord_b",
        directory: "C:\\Repos\\Beta",
      }),
    );
    await store.saveProject(
      makeProject({
        id: "proj_c",
        name: "Gamma",
        coordinatorSessionID: "ses_coord_c",
        directory: "C:\\Repos\\Gamma",
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_a_worker",
        projectID: "proj_a",
        sessionID: "ses_worker_a",
        title: "Worker Alpha",
      }),
    );

    let clock = 1_000_000;
    const harness = createV011Harness("C:\\Repos\\Alpha");
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      now: () => clock,
      prWatcherIntervalMs: 3_600_000,
      autoResolveIntervalMs: 3_600_000,
      snoozeCheckIntervalMs: 3_600_000,
    });
    try {
      const secretMessage =
        "Necesitamos el endpoint API_KEY=supersecret123 con ghp_abcdef123456 y revisa C:\\Users\\alice\\repo";

      // Worker sessions cannot call Coordinator-only cross-project tools.
      const workerDenied = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_b", message: "No permitido" },
        { sessionID: "ses_worker_a" },
      );
      assert.match(readToolContent(workerDenied), /restricted to the Project Coordinator/);

      // Input validation.
      const missingInput = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_b" },
        { sessionID: "ses_coord_a" },
      );
      assert.match(readToolContent(missingInput), /targetProjectNameOrID and message are required/);
      const noProject = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_b", message: "Hola" },
        { sessionID: "ses_unknown" },
      );
      assert.match(readToolContent(noProject), /does not belong to a project/);
      const selfMessage = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_a", message: "Hola" },
        { sessionID: "ses_coord_a" },
      );
      assert.match(readToolContent(selfMessage), /different project/);
      const unknownTarget = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "NoExiste", message: "Hola" },
        { sessionID: "ses_coord_a" },
      );
      assert.match(readToolContent(unknownTarget), /not found/);

      // First message for pair A-B stays pending; secrets are redacted in storage.
      const pending1 = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "beta", message: secretMessage },
        { sessionID: "ses_coord_a" },
      );
      const pendingText1 = readToolContent(pending1);
      assert.match(pendingText1, /await|pendiente|aprobaci/i);
      assert.match(pendingText1, /xreq_/);
      assert.equal(harness.synthetics.length, 0);
      assert.equal(hasEvent(harness, "proj_a", "cross_project_approval_requested"), true);

      const projAAfterRequest = await store.getProject("proj_a");
      const pendingApprovals1 = projAAfterRequest?.pendingCrossProjectApprovals ?? [];
      assert.equal(pendingApprovals1.length, 1);
      const firstApproval = pendingApprovals1[0];
      assert.ok(firstApproval);
      assert.equal(firstApproval.kind, "message");
      assert.equal(firstApproval.sourceProjectID, "proj_a");
      assert.equal(firstApproval.targetProjectID, "proj_b");
      assert.equal(firstApproval.targetProjectName, "Beta");
      assert.match(firstApproval.message ?? "", /API_KEY=\[REDACTED\]/);
      assert.match(firstApproval.message ?? "", /<home>/);
      assert.equal((firstApproval.message ?? "").includes("supersecret123"), false);
      assert.equal((firstApproval.message ?? "").includes("ghp_abcdef123456"), false);
      assert.equal((firstApproval.message ?? "").includes("C:\\Users\\alice"), false);

      // Identical pending request is deduplicated (same approval id, still one entry).
      const duplicatePending = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_b", message: secretMessage },
        { sessionID: "ses_coord_a" },
      );
      assert.equal(readToolContent(duplicatePending), pendingText1);
      const projAAfterDuplicate = await store.getProject("proj_a");
      assert.equal((projAAfterDuplicate?.pendingCrossProjectApprovals ?? []).length, 1);

      // RPC validation errors.
      const badDecision = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: firstApproval.id,
        decision: "maybe",
      });
      assert.equal(prop(badDecision, "type"), "invalid_input");
      const blankApproval = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: "   ",
        decision: "once",
      });
      assert.equal(prop(blankApproval, "type"), "invalid_input");
      const unknownApproval = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: "xreq_missing",
        decision: "once",
      });
      assert.equal(prop(unknownApproval, "type"), "not_found");

      // "Permitir una vez" delivers the redacted synthetic message exactly once.
      const decidedOnce = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: firstApproval.id,
        decision: "once",
      });
      assert.equal(prop(decidedOnce, "resolved"), true);
      assert.equal(prop(decidedOnce, "delivered"), true);
      assert.equal(prop(decidedOnce, "decision"), "once");
      assert.equal(prop(decidedOnce, "kind"), "message");
      assert.equal(harness.synthetics.length, 1);
      const delivered = harness.synthetics[0];
      assert.ok(delivered);
      assert.equal(delivered.sessionID, "ses_coord_b");
      assert.equal(delivered.description, "⇄ Mensaje desde Alpha");
      assert.match(delivered.text ?? "", /\[REDACTED\]/);
      assert.match(delivered.text ?? "", /<home>/);
      assert.equal((delivered.text ?? "").includes("supersecret123"), false);
      assert.equal((delivered.text ?? "").includes("ghp_abcdef123456"), false);
      assert.equal((delivered.text ?? "").includes("C:\\Users\\alice"), false);
      assert.equal(delivered.delivery, "queue");
      assert.equal(delivered.resume, true);
      assert.deepEqual(delivered.metadata, {
        source: "opencode-projects",
        kind: "cross_project_message",
        fromProjectID: "proj_a",
        fromProjectName: "Alpha",
        toProjectID: "proj_b",
        fromSessionID: "ses_coord_a",
      });
      assert.equal(hasEvent(harness, "proj_b", "cross_project_message"), true);
      assert.equal(hasEvent(harness, "proj_a", "cross_project_approval_resolved"), true);
      const projAAfterOnce = await store.getProject("proj_a");
      assert.equal((projAAfterOnce?.pendingCrossProjectApprovals ?? []).length, 0);
      assert.equal((projAAfterOnce?.crossProjectAllowList ?? []).length, 0);

      // Second message still requires approval; "Denegar" drops it and only notifies the source Coordinator.
      const pending2 = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_b", message: "Segundo mensaje" },
        { sessionID: "ses_coord_a" },
      );
      assert.match(readToolContent(pending2), /pendiente|await/i);
      const projAPending2 = await store.getProject("proj_a");
      const approval2 = projAPending2?.pendingCrossProjectApprovals?.[0];
      assert.ok(approval2);
      const syntheticsBeforeDeny = harness.synthetics.length;
      const decidedDeny = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: approval2.id,
        decision: "deny",
      });
      assert.equal(prop(decidedDeny, "resolved"), true);
      assert.equal(prop(decidedDeny, "delivered"), false);
      assert.equal(prop(decidedDeny, "reason"), "denied");
      assert.equal(harness.synthetics.length, syntheticsBeforeDeny + 1);
      const denialNotice = harness.synthetics[harness.synthetics.length - 1];
      assert.ok(denialNotice);
      assert.equal(denialNotice.sessionID, "ses_coord_a");
      assert.equal(denialNotice.metadata?.kind, "cross_project_approval_denied");
      assert.equal(
        harness.synthetics.some(
          (item) => item.sessionID === "ses_coord_b" && item.text.includes("Segundo mensaje"),
        ),
        false,
      );
      const projAAfterDeny = await store.getProject("proj_a");
      assert.equal((projAAfterDeny?.pendingCrossProjectApprovals ?? []).length, 0);

      // "Permitir siempre" adds the pair to both projects and sends immediately afterwards.
      const pending3 = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_b", message: "Tercer mensaje" },
        { sessionID: "ses_coord_a" },
      );
      assert.match(readToolContent(pending3), /pendiente|await/i);
      const projAPending3 = await store.getProject("proj_a");
      const approval3 = projAPending3?.pendingCrossProjectApprovals?.[0];
      assert.ok(approval3);
      const decidedAlways = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: approval3.id,
        decision: "always",
      });
      assert.equal(prop(decidedAlways, "delivered"), true);
      const projAAllow = await store.getProject("proj_a");
      const projBAllow = await store.getProject("proj_b");
      assert.deepEqual(projAAllow?.crossProjectAllowList, ["proj_b"]);
      assert.deepEqual(projBAllow?.crossProjectAllowList, ["proj_a"]);
      assert.equal((projAAllow?.pendingCrossProjectApprovals ?? []).length, 0);

      // Fourth message sends directly without creating a pending request.
      const syntheticsBeforeDirect = harness.synthetics.length;
      const directSend = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_b", message: "Cuarto mensaje" },
        { sessionID: "ses_coord_a" },
      );
      assert.match(readToolContent(directSend), /Sent cross-project message/);
      assert.equal(harness.synthetics.length, syntheticsBeforeDirect + 1);
      assert.equal(harness.synthetics[harness.synthetics.length - 1]?.sessionID, "ses_coord_b");
      const projADirect = await store.getProject("proj_a");
      assert.equal((projADirect?.pendingCrossProjectApprovals ?? []).length, 0);

      // Immediate bounce B -> A is blocked by the loop guard (no synthetic delivered).
      const syntheticsBeforeBounce = harness.synthetics.length;
      const bounced = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_a", message: "Pong inmediato" },
        { sessionID: "ses_coord_b" },
      );
      assert.match(readToolContent(bounced), /blocked|cycle/i);
      assert.equal(harness.synthetics.length, syntheticsBeforeBounce);

      // Replies from the other Coordinator arrive as synthetic once the window permits.
      clock += 6 * 60_000;
      const reply = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_a", message: "Pong tras ventana" },
        { sessionID: "ses_coord_b" },
      );
      assert.match(readToolContent(reply), /Sent cross-project message/);
      assert.equal(harness.synthetics.length, syntheticsBeforeBounce + 1);
      const replySynthetic = harness.synthetics[harness.synthetics.length - 1];
      assert.ok(replySynthetic);
      assert.equal(replySynthetic.sessionID, "ses_coord_a");
      assert.match(replySynthetic.text ?? "", /Pong tras ventana/);
      assert.equal(replySynthetic.metadata?.kind, "cross_project_message");
      assert.equal(replySynthetic.metadata?.fromProjectID, "proj_b");

      // Turning off allowCrossProjectMessaging clears that project's allowlist.
      await harness.callRpc("updateProject", {
        projectID: "proj_a",
        allowCrossProjectMessaging: false,
      });
      const projAOff = await store.getProject("proj_a");
      assert.equal(projAOff?.allowCrossProjectMessaging, false);
      assert.equal((projAOff?.crossProjectAllowList ?? []).length, 0);
      const projBStillAllows = await store.getProject("proj_b");
      assert.deepEqual(projBStillAllows?.crossProjectAllowList, ["proj_a"]);

      const sourceDisabled = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_b", message: "No sale" },
        { sessionID: "ses_coord_a" },
      );
      assert.match(readToolContent(sourceDisabled), /cross-project messaging disabled/i);
      const targetDisabled = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_a", message: "No entra" },
        { sessionID: "ses_coord_b" },
      );
      assert.match(readToolContent(targetDisabled), /cross-project messaging disabled/i);

      // Disabling messaging while a request is pending makes approval deliver nothing and notify the source.
      await harness.callRpc("updateProject", {
        projectID: "proj_a",
        allowCrossProjectMessaging: true,
      });
      const pendingAC = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_c", message: "Hacia Gamma" },
        { sessionID: "ses_coord_a" },
      );
      assert.match(readToolContent(pendingAC), /pendiente|await/i);
      const projAPendingC = await store.getProject("proj_a");
      const approvalAC = projAPendingC?.pendingCrossProjectApprovals?.[0];
      assert.ok(approvalAC);
      await harness.callRpc("updateProject", {
        projectID: "proj_c",
        allowCrossProjectMessaging: false,
      });
      const syntheticsBeforeDisabledDecision = harness.synthetics.length;
      const decidedDisabled = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: approvalAC.id,
        decision: "once",
      });
      assert.equal(prop(decidedDisabled, "resolved"), true);
      assert.equal(prop(decidedDisabled, "delivered"), false);
      assert.equal(prop(decidedDisabled, "reason"), "messaging_disabled");
      assert.equal(harness.synthetics.length, syntheticsBeforeDisabledDecision + 1);
      const disabledNotice = harness.synthetics[harness.synthetics.length - 1];
      assert.equal(disabledNotice?.sessionID, "ses_coord_a");
      assert.equal(disabledNotice?.metadata?.kind, "cross_project_message_blocked");
      const projAAfterDisabled = await store.getProject("proj_a");
      assert.equal((projAAfterDisabled?.pendingCrossProjectApprovals ?? []).length, 0);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("v0.11 cross: lectura de otro proyecto con allowExternalAccess, aprobación y redacción", async () => {
  await withTempDir("opencode-projects-v011-read-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(
      makeProject({
        id: "proj_r_src",
        name: "Origen",
        coordinatorSessionID: "ses_coord_rs",
        directory: "C:\\Repos\\Origen",
      }),
    );
    await store.saveProject(
      makeProject({
        id: "proj_r_dst",
        name: "Destino API",
        coordinatorSessionID: "ses_coord_rd",
        directory: "C:\\Repos\\Destino",
        goal: "Exponer API_KEY=goal-secret-value",
        instructions: "Trabaja en C:\\Users\\bob\\proyecto con token ghp_goal123456",
        memory: [
          { key: "deploy", content: "PASSWORD=mem-secret y /home/bob/.ssh/id_rsa", updatedAt: 10 },
        ],
        artifacts: [
          {
            id: "art_1",
            title: "Informe",
            path: "C:\\Users\\bob\\informe.md",
            summary: "Incluye sk-ant-abcdef123456",
            createdAt: 10,
            updatedAt: 10,
          },
        ],
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_r1",
        projectID: "proj_r_dst",
        sessionID: "ses_worker_r1",
        title: "Hilo con ghp_thread123456",
        goal: "Objetivo",
        status: "working",
        subtitle: "Editando C:\\Users\\bob\\archivo.ts",
        directory: "C:\\Repos\\Destino",
        prUrl: "https://github.com/org/repo/pull/7",
        prNumber: 7,
        branch: "feat/api",
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_rs_worker",
        projectID: "proj_r_src",
        sessionID: "ses_worker_rs",
        title: "Worker Origen",
      }),
    );

    const harness = createV011Harness("C:\\Repos\\Origen");
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      prWatcherIntervalMs: 3_600_000,
      autoResolveIntervalMs: 3_600_000,
      snoozeCheckIntervalMs: 3_600_000,
    });
    try {
      // Worker sessions are rejected by role guard.
      const workerDenied = await harness.callTool(
        "project_read_project",
        { projectID: "proj_r_dst" },
        { sessionID: "ses_worker_rs" },
      );
      assert.match(readToolContent(workerDenied), /restricted to the Project Coordinator/);

      // Validation & not found & self-target.
      const noRef = await harness.callTool("project_read_project", {}, { sessionID: "ses_coord_rs" });
      assert.match(readToolContent(noRef), /projectID or projectName is required/);
      const noSource = await harness.callTool(
        "project_read_project",
        { projectID: "proj_r_dst" },
        { sessionID: "ses_unknown" },
      );
      assert.match(readToolContent(noSource), /does not belong to a project/);
      const missingTarget = await harness.callTool(
        "project_read_project",
        { projectName: "Fantasma" },
        { sessionID: "ses_coord_rs" },
      );
      assert.match(readToolContent(missingTarget), /not found/);
      const selfRead = await harness.callTool(
        "project_read_project",
        { projectID: "proj_r_src" },
        { sessionID: "ses_coord_rs" },
      );
      assert.match(readToolContent(selfRead), /different project/);

      // Default allowExternalAccess is false -> pending request.
      const pendingRead = await harness.callTool(
        "project_read_project",
        { projectName: "destino api" },
        { sessionID: "ses_coord_rs" },
      );
      assert.match(readToolContent(pendingRead), /pendiente|await/i);
      assert.equal(harness.synthetics.length, 0);
      const srcPendingRead = await store.getProject("proj_r_src");
      const readApproval = srcPendingRead?.pendingCrossProjectApprovals?.[0];
      assert.ok(readApproval);
      assert.equal(readApproval.kind, "read");
      assert.equal(readApproval.targetProjectID, "proj_r_dst");

      // "Permitir una vez" delivers a redacted JSON summary to the source Coordinator without enabling access.
      const decidedReadOnce = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: readApproval.id,
        decision: "once",
      });
      assert.equal(prop(decidedReadOnce, "resolved"), true);
      assert.equal(prop(decidedReadOnce, "delivered"), true);
      assert.equal(prop(decidedReadOnce, "kind"), "read");
      assert.equal(harness.synthetics.length, 1);
      const readSynthetic = harness.synthetics[0];
      assert.ok(readSynthetic);
      assert.equal(readSynthetic.sessionID, "ses_coord_rs");
      assert.equal(readSynthetic.metadata?.kind, "cross_project_read_result");
      assert.equal(readSynthetic.resume, true);
      assert.match(readSynthetic.text, /"projectID": "proj_r_dst"/);
      assert.match(readSynthetic.text, /"goal": "Exponer API_KEY=\[REDACTED\]"/);
      assert.match(readSynthetic.text, /<home>/);
      assert.match(readSynthetic.text, /"prNumber": 7/);
      assert.match(readSynthetic.text, /"prUrl": "https:\/\/github.com\/org\/repo\/pull\/7"/);
      assert.match(readSynthetic.text, /"branch": "feat\/api"/);
      assert.match(readSynthetic.text, /"status": "working"/);
      assert.equal(readSynthetic.text.includes("goal-secret-value"), false);
      assert.equal(readSynthetic.text.includes("ghp_goal123456"), false);
      assert.equal(readSynthetic.text.includes("ghp_thread123456"), false);
      assert.equal(readSynthetic.text.includes("mem-secret"), false);
      assert.equal(readSynthetic.text.includes("sk-ant-abcdef123456"), false);
      assert.equal(readSynthetic.text.includes("C:\\Users\\bob"), false);
      assert.equal(readSynthetic.text.includes("/home/bob"), false);
      const dstAfterOnce = await store.getProject("proj_r_dst");
      assert.notEqual(dstAfterOnce?.allowExternalAccess, true);
      assert.equal(hasEvent(harness, "proj_r_dst", "cross_project_external_access"), true);

      // Second read still asks for approval; "Permitir siempre" enables allowExternalAccess on the target.
      const pendingRead2 = await harness.callTool(
        "project_read_project",
        { projectID: "proj_r_dst" },
        { sessionID: "ses_coord_rs" },
      );
      assert.match(readToolContent(pendingRead2), /pendiente|await/i);
      const srcPendingRead2 = await store.getProject("proj_r_src");
      const readApproval2 = srcPendingRead2?.pendingCrossProjectApprovals?.[0];
      assert.ok(readApproval2);
      const decidedReadAlways = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: readApproval2.id,
        decision: "always",
      });
      assert.equal(prop(decidedReadAlways, "delivered"), true);
      const dstAfterAlways = await store.getProject("proj_r_dst");
      assert.equal(dstAfterAlways?.allowExternalAccess, true);

      // With allowExternalAccess enabled the next read returns the summary directly (no pending, no synthetic).
      const syntheticsBeforeDirect = harness.synthetics.length;
      const directRead = await harness.callTool(
        "project_read_project",
        { projectID: "proj_r_dst" },
        { sessionID: "ses_coord_rs" },
      );
      const directText = readToolContent(directRead);
      assert.match(directText, /"projectID": "proj_r_dst"/);
      assert.match(directText, /<home>/);
      assert.equal(directText.includes("goal-secret-value"), false);
      assert.equal(harness.synthetics.length, syntheticsBeforeDirect);
      const srcAfterDirect = await store.getProject("proj_r_src");
      assert.equal((srcAfterDirect?.pendingCrossProjectApprovals ?? []).length, 0);

      // Turning allowExternalAccess off via updateProject requires approval again.
      const updateOff = await harness.callRpc("updateProject", {
        projectID: "proj_r_dst",
        allowExternalAccess: false,
      });
      assert.equal(
        prop(prop(prop(updateOff, "snapshot"), "project"), "allowExternalAccess"),
        false,
      );
      const pendingRead3 = await harness.callTool(
        "project_read_project",
        { projectID: "proj_r_dst" },
        { sessionID: "ses_coord_rs" },
      );
      assert.match(readToolContent(pendingRead3), /pendiente|await/i);
      const srcPendingRead3 = await store.getProject("proj_r_src");
      const readApproval3 = srcPendingRead3?.pendingCrossProjectApprovals?.[0];
      assert.ok(readApproval3);
      const decidedReadDeny = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: readApproval3.id,
        decision: "deny",
      });
      assert.equal(prop(decidedReadDeny, "delivered"), false);
      assert.equal(prop(decidedReadDeny, "reason"), "denied");

      // Turning allowExternalAccess on via updateProject allows direct reads without a pair allowlist.
      await harness.callRpc("updateProject", {
        projectID: "proj_r_dst",
        allowExternalAccess: true,
      });
      const directAgain = await harness.callTool(
        "project_read_project",
        { projectName: "Destino API" },
        { sessionID: "ses_coord_rs" },
      );
      assert.match(readToolContent(directAgain), /"projectID": "proj_r_dst"/);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("v0.11 cross: gestión externa de hilos (stop/rename/resolve/reopen) con aprobación y redacción", async () => {
  await withTempDir("opencode-projects-v011-manage-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(
      makeProject({
        id: "proj_m_src",
        name: "Mando",
        coordinatorSessionID: "ses_coord_ms",
        directory: "C:\\Repos\\Mando",
      }),
    );
    await store.saveProject(
      makeProject({
        id: "proj_m_dst",
        name: "Operado",
        coordinatorSessionID: "ses_coord_md",
        directory: "C:\\Repos\\Operado",
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_m1",
        projectID: "proj_m_dst",
        sessionID: "ses_worker_m",
        title: "Hilo original",
        status: "working",
        subtitle: "En curso",
        directory: "C:\\Repos\\Operado",
      }),
    );
    await store.saveThread(
      makeThread({
        id: "thr_ms_worker",
        projectID: "proj_m_src",
        sessionID: "ses_worker_ms",
        title: "Worker Mando",
      }),
    );

    const harness = createV011Harness("C:\\Repos\\Mando");
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      prWatcherIntervalMs: 3_600_000,
      autoResolveIntervalMs: 3_600_000,
      snoozeCheckIntervalMs: 3_600_000,
    });
    try {
      // Worker sessions and invalid inputs are rejected.
      const workerDenied = await harness.callTool(
        "project_manage_external_thread",
        { projectID: "proj_m_dst", threadID: "thr_m1", action: "resolve" },
        { sessionID: "ses_worker_ms" },
      );
      assert.match(readToolContent(workerDenied), /restricted to the Project Coordinator/);
      const missingFields = await harness.callTool(
        "project_manage_external_thread",
        { projectID: "proj_m_dst" },
        { sessionID: "ses_coord_ms" },
      );
      assert.match(readToolContent(missingFields), /projectID, threadID and action are required/);
      const badAction = await harness.callTool(
        "project_manage_external_thread",
        { projectID: "proj_m_dst", threadID: "thr_m1", action: "explode" },
        { sessionID: "ses_coord_ms" },
      );
      assert.match(readToolContent(badAction), /Invalid action "explode"/);
      const noSource = await harness.callTool(
        "project_manage_external_thread",
        { projectID: "proj_m_dst", threadID: "thr_m1", action: "resolve" },
        { sessionID: "ses_unknown" },
      );
      assert.match(readToolContent(noSource), /does not belong to a project/);
      const missingProject = await harness.callTool(
        "project_manage_external_thread",
        { projectID: "proj_missing", threadID: "thr_m1", action: "resolve" },
        { sessionID: "ses_coord_ms" },
      );
      assert.match(readToolContent(missingProject), /not found/);
      const selfManage = await harness.callTool(
        "project_manage_external_thread",
        { projectID: "proj_m_src", threadID: "thr_ms_worker", action: "resolve" },
        { sessionID: "ses_coord_ms" },
      );
      assert.match(readToolContent(selfManage), /different project/);
      const renameNoTitle = await harness.callTool(
        "project_manage_external_thread",
        { projectID: "proj_m_dst", threadID: "thr_m1", action: "rename" },
        { sessionID: "ses_coord_ms" },
      );
      assert.match(readToolContent(renameNoTitle), /title is required for rename action/);
      const missingThread = await harness.callTool(
        "project_manage_external_thread",
        { projectID: "proj_m_dst", threadID: "thr_missing", action: "resolve" },
        { sessionID: "ses_coord_ms" },
      );
      assert.match(readToolContent(missingThread), /not found/);

      // Rename asks for approval and stores the redacted new title.
      const pendingRename = await harness.callTool(
        "project_manage_external_thread",
        {
          projectID: "proj_m_dst",
          threadID: "thr_m1",
          action: "rename",
          title: "Nuevo título API_KEY=titulo-secreto",
        },
        { sessionID: "ses_coord_ms" },
      );
      assert.match(readToolContent(pendingRename), /pendiente|await/i);
      assert.equal(harness.synthetics.length, 0);
      const srcPending = await store.getProject("proj_m_src");
      const renameApproval = srcPending?.pendingCrossProjectApprovals?.[0];
      assert.ok(renameApproval);
      assert.equal(renameApproval.kind, "manage");
      assert.equal(renameApproval.action, "rename");
      assert.equal(renameApproval.threadID, "thr_m1");
      assert.equal(renameApproval.threadTitle, "Hilo original");
      assert.match(renameApproval.newTitle ?? "", /Nuevo título API_KEY=\[REDACTED\]/);
      assert.equal((renameApproval.newTitle ?? "").includes("titulo-secreto"), false);

      // Deny leaves the thread untouched and notifies the source Coordinator.
      const deniedRename = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: renameApproval.id,
        decision: "deny",
      });
      assert.equal(prop(deniedRename, "delivered"), false);
      assert.equal(prop(deniedRename, "reason"), "denied");
      assert.equal(harness.synthetics.length, 1);
      assert.equal(harness.synthetics[0]?.metadata?.kind, "cross_project_approval_denied");
      const threadAfterDeny = await store.getThread("thr_m1");
      assert.equal(threadAfterDeny?.title, "Hilo original");

      // Approve once applies the rename without enabling allowExternalAccess on the target.
      const pendingRename2 = await harness.callTool(
        "project_manage_external_thread",
        {
          projectID: "proj_m_dst",
          threadID: "thr_m1",
          action: "rename",
          title: "Nuevo título API_KEY=titulo-secreto",
        },
        { sessionID: "ses_coord_ms" },
      );
      assert.match(readToolContent(pendingRename2), /pendiente|await/i);
      const srcPending2 = await store.getProject("proj_m_src");
      const renameApproval2 = srcPending2?.pendingCrossProjectApprovals?.[0];
      assert.ok(renameApproval2);
      const approvedRename = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: renameApproval2.id,
        decision: "once",
      });
      assert.equal(prop(approvedRename, "delivered"), true);
      const threadAfterRename = await store.getThread("thr_m1");
      assert.equal(threadAfterRename?.title, "Nuevo título API_KEY=[REDACTED]");
      const dstAfterOnce = await store.getProject("proj_m_dst");
      assert.notEqual(dstAfterOnce?.allowExternalAccess, true);
      const renameSynthetic = harness.synthetics[harness.synthetics.length - 1];
      assert.ok(renameSynthetic);
      assert.equal(renameSynthetic.sessionID, "ses_coord_ms");
      assert.equal(renameSynthetic.metadata?.kind, "cross_project_manage_result");
      assert.match(renameSynthetic.text, /"action": "rename"/);
      assert.match(renameSynthetic.text, /"title": "Nuevo título API_KEY=\[REDACTED\]"/);
      assert.equal(renameSynthetic.text.includes("titulo-secreto"), false);
      assert.equal(hasEvent(harness, "proj_m_dst", "thread_renamed"), true);

      // Resolve asks for approval; "Permitir siempre" enables allowExternalAccess on the target.
      const pendingResolve = await harness.callTool(
        "project_manage_external_thread",
        { projectID: "proj_m_dst", threadID: "thr_m1", action: "resolve" },
        { sessionID: "ses_coord_ms" },
      );
      assert.match(readToolContent(pendingResolve), /pendiente|await/i);
      const srcPendingResolve = await store.getProject("proj_m_src");
      const resolveApproval = srcPendingResolve?.pendingCrossProjectApprovals?.[0];
      assert.ok(resolveApproval);
      const approvedResolve = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: resolveApproval.id,
        decision: "always",
      });
      assert.equal(prop(approvedResolve, "delivered"), true);
      const dstAfterAlways = await store.getProject("proj_m_dst");
      assert.equal(dstAfterAlways?.allowExternalAccess, true);
      const threadAfterResolve = await store.getThread("thr_m1");
      assert.equal(threadAfterResolve?.status, "resolved");
      assert.equal(threadAfterResolve?.subtitle, "Resuelto");
      assert.equal(hasEvent(harness, "proj_m_dst", "thread_status_changed"), true);
      const resolveSynthetic = harness.synthetics[harness.synthetics.length - 1];
      assert.equal(resolveSynthetic?.metadata?.kind, "cross_project_manage_result");

      // With allowExternalAccess enabled, actions run directly.
      const reopenResult = await harness.callTool(
        "project_manage_external_thread",
        { projectID: "proj_m_dst", threadID: "thr_m1", action: "reopen" },
        { sessionID: "ses_coord_ms" },
      );
      assert.match(readToolContent(reopenResult), /"status": "idle"/);
      assert.match(readToolContent(reopenResult), /"subtitle": "Reabierto"/);
      const threadReopened = await store.getThread("thr_m1");
      assert.equal(threadReopened?.status, "idle");
      const srcAfterDirect = await store.getProject("proj_m_src");
      assert.equal((srcAfterDirect?.pendingCrossProjectApprovals ?? []).length, 0);

      // Stop interrupts the worker session and marks the thread idle.
      await store.mutateThread("thr_m1", (current) => ({
        ...current,
        status: "working",
        subtitle: "Trabajando de nuevo",
        updatedAt: 3000,
      }));
      const stopResult = await harness.callTool(
        "project_manage_external_thread",
        { projectID: "proj_m_dst", threadID: "thr_m1", action: "stop" },
        { sessionID: "ses_coord_ms" },
      );
      const stopText = readToolContent(stopResult);
      assert.match(stopText, /"action": "stop"/);
      assert.match(stopText, /"interrupted": true/);
      assert.equal(
        harness.interrupts.some(
          (item) => item.sessionID === "ses_worker_m" && item.resume === false,
        ),
        true,
      );
      const threadStopped = await store.getThread("thr_m1");
      assert.equal(threadStopped?.status, "idle");
      assert.equal(threadStopped?.subtitle, "Detenido");
      assert.equal(hasEvent(harness, "proj_m_dst", "thread_stopped"), true);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });
});

test("v0.11 cross: fallos sintéticos, proyecto eliminado y helpers puros", async () => {
  await withTempDir("opencode-projects-v011-fail-", async (dir) => {
    const store = new ProjectStore(path.join(dir, "state.json"));
    await store.saveProject(
      makeProject({
        id: "proj_x",
        name: "Equis",
        coordinatorSessionID: "ses_coord_x",
        directory: "C:\\Repos\\X",
      }),
    );
    await store.saveProject(
      makeProject({
        id: "proj_y",
        name: "Ye",
        coordinatorSessionID: "ses_coord_y",
        directory: "C:\\Repos\\Y",
      }),
    );
    const harness = createV011Harness("C:\\Repos\\X");
    const dispose = await setupProjectsPlugin(harness.ctx, store, {
      prWatcherIntervalMs: 3_600_000,
      autoResolveIntervalMs: 3_600_000,
      snoozeCheckIntervalMs: 3_600_000,
    });
    try {
      // Synthetic failure on the target surfaces as delivered=false and sends a blocked notice to the source.
      const pendingMsg = await harness.callTool(
        "project_message_project",
        { targetProjectNameOrID: "proj_y", message: "Mensaje que falla" },
        { sessionID: "ses_coord_x" },
      );
      assert.match(readToolContent(pendingMsg), /pendiente|await/i);
      const srcPending = await store.getProject("proj_x");
      const msgApproval = srcPending?.pendingCrossProjectApprovals?.[0];
      assert.ok(msgApproval);
      harness.failSyntheticSessions.add("ses_coord_y");
      const failedDelivery = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: msgApproval.id,
        decision: "once",
      });
      assert.equal(prop(failedDelivery, "resolved"), true);
      assert.equal(prop(failedDelivery, "delivered"), false);
      assert.match(String(prop(failedDelivery, "reason")), /synthetic boom/);
      assert.equal(harness.synthetics.length, 1);
      assert.equal(harness.synthetics[0]?.sessionID, "ses_coord_x");
      assert.equal(harness.synthetics[0]?.metadata?.kind, "cross_project_message_blocked");
      harness.failSyntheticSessions.delete("ses_coord_y");

      // Synthetic failure on the source during read approval is tolerated and still enables access with "always".
      const pendingRead = await harness.callTool(
        "project_read_project",
        { projectID: "proj_y" },
        { sessionID: "ses_coord_x" },
      );
      assert.match(readToolContent(pendingRead), /pendiente|await/i);
      const srcPendingRead = await store.getProject("proj_x");
      const readApproval = srcPendingRead?.pendingCrossProjectApprovals?.[0];
      assert.ok(readApproval);
      harness.failSyntheticSessions.add("ses_coord_x");
      const failedRead = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: readApproval.id,
        decision: "always",
      });
      assert.equal(prop(failedRead, "resolved"), true);
      assert.equal(prop(failedRead, "delivered"), false);
      harness.failSyntheticSessions.delete("ses_coord_x");
      const targetY = await store.getProject("proj_y");
      assert.equal(targetY?.allowExternalAccess, true);

      // Deleting the target while a request is pending resolves gracefully as missing_project.
      await harness.callRpc("updateProject", { projectID: "proj_y", allowExternalAccess: false });
      const pendingAfterReset = await harness.callTool(
        "project_read_project",
        { projectID: "proj_y" },
        { sessionID: "ses_coord_x" },
      );
      assert.match(readToolContent(pendingAfterReset), /pendiente|await/i);
      const srcPendingMissing = await store.getProject("proj_x");
      const missingApproval = srcPendingMissing?.pendingCrossProjectApprovals?.[0];
      assert.ok(missingApproval);
      await store.deleteProject("proj_y");
      const decidedMissing = await harness.callRpc("decideCrossProjectMessage", {
        approvalID: missingApproval.id,
        decision: "once",
      });
      assert.equal(prop(decidedMissing, "resolved"), false);
      assert.equal(prop(decidedMissing, "reason"), "missing_project");
      const srcAfterMissing = await store.getProject("proj_x");
      assert.equal((srcAfterMissing?.pendingCrossProjectApprovals ?? []).length, 0);
    } finally {
      harness.closeEvents();
      await dispose();
    }
  });

  // Pure helpers.
  assert.equal(parseCrossProjectDecision(" once "), "once");
  assert.equal(parseCrossProjectDecision("always"), "always");
  assert.equal(parseCrossProjectDecision("deny"), "deny");
  assert.equal(parseCrossProjectDecision(""), undefined);
  assert.equal(parseCrossProjectDecision(undefined), undefined);
  assert.equal(parseCrossProjectDecision("maybe"), undefined);
  assert.equal(parseCrossProjectManageAction(" stop "), "stop");
  assert.equal(parseCrossProjectManageAction("rename"), "rename");
  assert.equal(parseCrossProjectManageAction("resolve"), "resolve");
  assert.equal(parseCrossProjectManageAction("reopen"), "reopen");
  assert.equal(parseCrossProjectManageAction(""), undefined);
  assert.equal(parseCrossProjectManageAction(undefined), undefined);
  assert.equal(parseCrossProjectManageAction("explode"), undefined);

  const alpha = makeProject({ id: "proj_a", name: "Alpha" });
  const beta = makeProject({ id: "proj_b", name: "Beta" });
  assert.equal(alpha.allowExternalAccess, undefined);
  assert.equal(isCrossProjectPairAllowed(alpha, beta), false);
  assert.equal(isCrossProjectPairAllowed({ ...alpha, crossProjectAllowList: ["proj_b"] }, beta), true);
  assert.equal(isCrossProjectPairAllowed(alpha, { ...beta, crossProjectAllowList: ["proj_a"] }), true);
  assert.equal(findProjectByReference([alpha, beta], " proj_b ")?.id, "proj_b");
  assert.equal(findProjectByReference([alpha, beta], " beta ")?.id, "proj_b");
  assert.equal(findProjectByReference([alpha, beta], "gamma"), undefined);
  assert.equal(findProjectByReference([alpha, beta], "   "), undefined);

  const summary = buildCrossProjectReadSummary(
    makeProject({
      id: "proj_secret",
      name: "Secreto API_KEY=name-secret",
      goal: "Goal API_KEY=topsecret",
      instructions: "Repo en C:\\Users\\ann\\repo",
      memory: [{ key: "token", content: "PASSWORD=abc y /home/ann/.netrc", updatedAt: 1 }],
      artifacts: [
        {
          id: "art_1",
          title: "Título sk-ant-abcdef123456",
          path: "C:\\Users\\ann\\informe.md",
          summary: "Incluye ghp_abcdef123456",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    }),
    [
      makeThread({
        id: "thr_secret",
        title: "Hilo con ghp_1234567890",
        subtitle: "Sub en C:\\Users\\ann\\x",
        prUrl: "https://example.com/pr/1",
        prNumber: 1,
        branch: "feature/x",
      }),
    ],
  );
  const serializedSummary = JSON.stringify(summary);
  assert.equal(serializedSummary.includes("name-secret"), false);
  assert.equal(serializedSummary.includes("topsecret"), false);
  assert.equal(serializedSummary.includes("C:\\Users\\ann"), false);
  assert.equal(serializedSummary.includes("/home/ann"), false);
  assert.equal(serializedSummary.includes("sk-ant-abcdef123456"), false);
  assert.equal(serializedSummary.includes("ghp_abcdef123456"), false);
  assert.equal(serializedSummary.includes("ghp_1234567890"), false);
  assert.equal(serializedSummary.includes("PASSWORD=abc"), false);
  assert.match(serializedSummary, /<home>/);
  assert.match(serializedSummary, /\[REDACTED\]/);
  assert.equal(readString(summary, "projectID"), "proj_secret");
});
