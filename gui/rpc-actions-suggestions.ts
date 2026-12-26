import type { RpcBridgeActionContext } from "./rpc-bridge";
import { getNumber, unwrapRpc } from "./parsers-common";
import { clearSetupSelection, selectedSetupIndices } from "./suggested-threads";

export function createSuggestionActions(ctx: RpcBridgeActionContext) {
  const {
    Server,
    Sessions,
    state,
    maps,
    signals,
    toastError,
    toastOk,
    storeSnapshotFromJson,
    refreshAll,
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
        if (res.ok && storeSnapshotFromJson(res.json)) {
          toastOk("Hilo iniciado");
        } else {
          toastError(res.error ?? "No se pudo iniciar el hilo");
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
        if (res.ok && storeSnapshotFromJson(res.json)) {
          const startedCount = getNumber(unwrapRpc(res.json), "startedCount") ?? 0;
          toastOk(startedCount > 0 ? `${startedCount} hilos iniciados` : "Sin hilos por iniciar");
        } else {
          toastError(res.error ?? "No se pudieron iniciar los hilos sugeridos");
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
        if (!res.ok || !storeSnapshotFromJson(res.json)) {
          toastError(res.error ?? "No se pudo descartar la sugerencia");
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
    state.suggestionsBusyProjectId = projectID;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "dismissSuggestedThread", {
          projectID,
        });
        if (!res.ok || !storeSnapshotFromJson(res.json)) {
          toastError(res.error ?? "No se pudieron descartar las sugerencias");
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
        if (res.ok && storeSnapshotFromJson(res.json)) {
          clearSetupSelection(projectID);
          toastOk("Configuración actualizada");
        } else {
          toastError(res.error ?? "No se pudo actualizar la configuración");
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
    state.setupBusyProjectId = projectID;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "dismissSetupRecommendations", {
          projectID,
        });
        if (res.ok && storeSnapshotFromJson(res.json)) {
          clearSetupSelection(projectID);
        } else {
          toastError(res.error ?? "No se pudieron descartar las recomendaciones");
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
