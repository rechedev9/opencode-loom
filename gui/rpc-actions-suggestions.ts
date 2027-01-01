import type { RpcBridgeActionContext } from "./rpc-bridge";
import { t } from "./i18n";
import { getNumber, unwrapRpc } from "./parsers-common";
import { clearSetupSelection, selectedSetupIndices } from "./suggested-threads";

export function createSuggestionActions(ctx: RpcBridgeActionContext) {
  const {
    I18n,
    Server,
    Sessions,
    Dialog,
    state,
    maps,
    signals,
    toastError,
    toastOk,
    storeSnapshotFromJson,
    refreshAll,
    reportRpcFailure,
  } = ctx;
  void Sessions;

  const rerouteId = (): string | undefined => Sessions.Routed()?.id;

  function startSuggestedThread(projectID: string, suggestionID: string): void {
    const key = `${projectID}:${suggestionID}`;
    if (state.suggestionBusyKey !== null || state.suggestionsBusyProjectId !== null) return;
    state.suggestionBusyKey = key;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "startSuggestedThread", {
          projectID,
          suggestionID,
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.startThread"));
        } else if (storeSnapshotFromJson(res.json)) {
          toastOk(t(I18n, "actions.threadStartedPlain"));
        } else {
          toastError(t(I18n, "fail.reloadAfterStart"));
        }
      } finally {
        state.suggestionBusyKey = null;
        signals.panel();
        refreshAll(rerouteId());
      }
    });
  }

  function startAllSuggestedThreads(projectID: string): void {
    if (state.suggestionsBusyProjectId !== null || state.suggestionBusyKey !== null) return;
    state.suggestionsBusyProjectId = projectID;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "startAllSuggestedThreads", {
          projectID,
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.startSuggested"));
        } else if (storeSnapshotFromJson(res.json)) {
          const startedCount = getNumber(unwrapRpc(res.json), "startedCount") ?? 0;
          toastOk(startedCount > 0 ? t(I18n, "fail.startedCount", { count: startedCount }) : t(I18n, "fail.noThreadsToStart"));
        } else {
          toastError(t(I18n, "fail.reloadAfterStartThreads"));
        }
      } finally {
        state.suggestionsBusyProjectId = null;
        signals.panel();
        refreshAll(rerouteId());
      }
    });
  }

  function dismissSuggestedThread(projectID: string, suggestionID: string): void {
    const key = `${projectID}:${suggestionID}`;
    if (state.suggestionBusyKey !== null || state.suggestionsBusyProjectId !== null) return;
    state.suggestionBusyKey = key;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "dismissSuggestedThread", {
          projectID,
          suggestionID,
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.dismissSuggestion"));
        } else if (!storeSnapshotFromJson(res.json)) {
          toastError(t(I18n, "fail.reloadAfterDismiss"));
        } else {
          toastOk(t(I18n, "fail.dismissed"));
        }
      } finally {
        state.suggestionBusyKey = null;
        signals.panel();
        refreshAll(rerouteId());
      }
    });
  }

  function dismissAllSuggestedThreads(projectID: string): void {
    if (state.suggestionsBusyProjectId !== null || state.suggestionBusyKey !== null) return;
    task.spawn(async () => {
      const snap = maps.snapshotsByProject.get(projectID);
      const pendingCount = snap?.project.suggestedThreads?.length ?? 0;
      const confirmed = await Dialog.ConfirmAsync({
        title: t(I18n, "fail.dismissAllTitle"),
        body: pendingCount > 0 ? t(I18n, "fail.dismissAllBody", { count: pendingCount }) : t(I18n, "fail.dismissAllBodyPlain"),
        confirmLabel: t(I18n, "fail.dismissAllConfirm"),
        cancelLabel: t(I18n, "common.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      if (state.suggestionsBusyProjectId !== null || state.suggestionBusyKey !== null) return;
      state.suggestionsBusyProjectId = projectID;
      signals.panel();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "dismissSuggestedThread", {
          projectID,
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.dismissAllSuggestions"));
        } else if (!storeSnapshotFromJson(res.json)) {
          toastError(t(I18n, "fail.reloadAfterDismissAll"));
        } else {
          toastOk(t(I18n, "fail.dismissedAll"));
        }
      } finally {
        state.suggestionsBusyProjectId = null;
        signals.panel();
        refreshAll(rerouteId());
      }
    });
  }

  function applySetupRecommendations(projectID: string): void {
    if (state.setupBusyProjectId !== null) return;
    const snap = maps.snapshotsByProject.get(projectID);
    const recommendations = snap?.project.setupRecommendations ?? [];
    const enabledIndices = selectedSetupIndices(projectID, recommendations);
    state.setupBusyProjectId = projectID;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "applySetupRecommendations", {
          projectID,
          enabledIndices,
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.updateConfig"));
        } else if (storeSnapshotFromJson(res.json)) {
          clearSetupSelection(projectID);
          toastOk(t(I18n, "fail.configUpdated"));
        } else {
          toastError(t(I18n, "fail.reloadAfterConfig"));
        }
      } finally {
        state.setupBusyProjectId = null;
        signals.panel();
        refreshAll(rerouteId());
      }
    });
  }

  function dismissSetupRecommendations(projectID: string): void {
    if (state.setupBusyProjectId !== null) return;
    task.spawn(async () => {
      const snap = maps.snapshotsByProject.get(projectID);
      const recommendationCount = snap?.project.setupRecommendations?.length ?? 0;
      const confirmed = await Dialog.ConfirmAsync({
        title: t(I18n, "fail.dismissRecTitle"),
        body: recommendationCount > 0 ? t(I18n, "fail.dismissRecBody", { count: recommendationCount }) : t(I18n, "fail.dismissRecBodyPlain"),
        confirmLabel: t(I18n, "fail.dismissRecConfirm"),
        cancelLabel: t(I18n, "common.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      if (state.setupBusyProjectId !== null) return;
      state.setupBusyProjectId = projectID;
      signals.panel();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "dismissSetupRecommendations", {
          projectID,
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.dismissRec"));
        } else if (storeSnapshotFromJson(res.json)) {
          clearSetupSelection(projectID);
          toastOk(t(I18n, "fail.recDismissed"));
        } else {
          toastError(t(I18n, "fail.reloadAfterDismissRec"));
        }
      } finally {
        state.setupBusyProjectId = null;
        signals.panel();
        refreshAll(rerouteId());
      }
    });
  }

  return {
    startSuggestedThread,
    startAllSuggestedThreads,
    dismissSuggestedThread,
    dismissAllSuggestedThreads,
    applySetupRecommendations,
    dismissSetupRecommendations,
  };
}
