import { parseCrossProjectDecision } from "./cross-project.ts";
import type { ProjectsRpcContext, ProjectsRpcDeps } from "./rpc-handlers-deps.ts";
import { readString } from "./server-helpers.ts";

export function createCrossProjectRpcHandlers(deps: ProjectsRpcDeps) {
  return {
    decideCrossProjectMessage: async (
      rawInput: unknown,
      context: ProjectsRpcContext<"decideCrossProjectMessage">,
    ) => {
      const approvalID = readString(rawInput, "approvalID")?.trim() ?? "";
      const decision = parseCrossProjectDecision(readString(rawInput, "decision"));
      if (!approvalID || !decision) {
        return context.error(
          "invalid_input",
          "approvalID and valid decision (once, always, deny) are required",
          { reason: "invalid_approval_decision" },
        );
      }
      const result = await deps.crossProject.decideApproval(approvalID, decision);
      if (!result.resolved && result.reason === "not_found") {
        return context.error("not_found", "Cross-project approval not found", { approvalID });
      }
      return {
        resolved: result.resolved,
        decision: result.decision,
        ...(result.kind !== undefined ? { kind: result.kind } : {}),
        ...(result.delivered !== undefined ? { delivered: result.delivered } : {}),
        ...(result.reason !== undefined ? { reason: result.reason } : {}),
      };
    },
  };
}

export type CrossProjectRpcHandlers = ReturnType<typeof createCrossProjectRpcHandlers>;
