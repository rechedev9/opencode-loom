import type { RpcBridgeActionContext } from "./rpc-bridge";
import {
  deriveContextLabel,
  formatShortModelName,
  parseModelTiers,
  resolveTargetPath,
} from "./format";
import { formatModelRef, getArray, getBool, getNumber, getProp, getString, unwrapRpc } from "./parsers-common";
import type { ArtifactRecord, ContextItem, ThreadRecord } from "./types";

export function createThreadActions(ctx: RpcBridgeActionContext) {
  const {
    Server,
    Sessions,
    Dialog,
    Toast,
    Menu,
    Links,
    Models,
    Workspace,
    System,
    editors,
    state,
    maps,
    signals,
    callbacks,
    toastError,
    toastOk,
    storeSnapshotFromJson,
    applyThreadFromJson,
    loadThreadTimeline,
    refreshAll,
  } = ctx;
  void Toast;
  void Workspace;
  const pendingFormBusy = new Set<string>();

  function handleCreateManualThread(): void {
    if (state.spawningThread || !state.newThreadProjectId) return;
    const title = editors.newThreadTitleEditor.Text().trim();
    const prompt = editors.newThreadPromptEditor.Text().trim();
    if (!title || !prompt) return;
    const projectID = state.newThreadProjectId;
    const tier = state.newThreadTier;
    const isolate = state.newThreadIsolate;

    state.spawningThread = true;
    signals.changed();
    task.spawn(async () => {
      try {
        let res = await Server.RpcAsync<unknown>("projects", "spawnThread", {
          projectID,
          title,
          prompt,
          tier,
          isolate,
        });
        if (!res.ok && res.status === 400) {
          const snap = maps.snapshotsByProject.get(projectID);
          const tiers = snap ? parseModelTiers(snap.project.modelTiers) : {};
          const fallbackModel = tier === "fast" ? tiers.fast : tier === "heavy" ? tiers.heavy : tiers.standard;
          res = await Server.RpcAsync<unknown>("projects", "spawnThread", {
            projectID,
            title,
            prompt,
            isolate,
            ...(fallbackModel ? { model: fallbackModel } : {}),
          });
        }
        if (!res.ok) {
          toastError(res.error ?? "No se pudo lanzar el hilo");
          return;
        }
        const createdThreadId = getString(getProp(unwrapRpc(res.json), "thread"), "id");
        Dialog.Close();
        toastOk(`Hilo "${title}" iniciado`);
        if (createdThreadId) {
          maps.selectedThreadByProject.set(projectID, createdThreadId);
          state.selectedThreadId = createdThreadId;
          state.activeTab = "threads";
          state.threadSubTab = "chat";
        }
        refreshAll(maps.snapshotsByProject.get(projectID)?.project.coordinatorSessionID ?? Sessions.Routed()?.id);
      } finally {
        state.spawningThread = false;
        signals.changed();
      }
    });
  }

  function handleAddContextItem(): void {
    if (state.addingContextItem || !state.contextProjectId) return;
    const target = editors.contextTargetEditor.Text().trim();
    if (!target) return;
    const label = editors.contextLabelEditor.Text().trim() || deriveContextLabel(target);
    const projectID = state.contextProjectId;
    const kind = state.contextKind;
    state.addingContextItem = true;
    signals.changed();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "addContextItem", { projectID, kind, target, label });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo añadir el elemento de contexto");
          return;
        }
        storeSnapshotFromJson(res.json);
        Dialog.Close();
        toastOk("Contexto actualizado");
        refreshAll(Sessions.Routed()?.id);
      } finally {
        state.addingContextItem = false;
        signals.changed();
      }
    });
  }

  function handleRemoveContextItem(projectID: string, itemId: string, sessionId: string): void {
    if (state.removingContextId === itemId) return;
    state.removingContextId = itemId;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "removeContextItem", { projectID, itemID: itemId });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo quitar el elemento de contexto");
          return;
        }
        storeSnapshotFromJson(res.json);
        toastOk("Elemento eliminado del contexto");
        refreshAll(sessionId);
      } finally {
        state.removingContextId = null;
        signals.panel();
      }
    });
  }

  function handleOpenContextTarget(target: string, kind: ContextItem["kind"], baseDir: string, sessionId: string): void {
    const trimmed = target.trim();
    if (!trimmed) return;
    if (kind === "url" || trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      Links.Open({ href: trimmed, base: baseDir, sessionId });
      return;
    }
    const absPath = resolveTargetPath(trimmed, baseDir);
    if (kind === "folder" || kind === "repo") {
      if (!System.OpenPath(absPath)) System.Reveal(absPath);
      return;
    }
    const rel = baseDir ? Workspace.Relative(absPath, baseDir) : null;
    if (rel !== null) {
      Workspace.OpenFile(sessionId, rel, { preview: true });
      return;
    }
    if (!System.OpenPath(absPath)) Links.Open({ href: trimmed, base: baseDir, sessionId });
  }

  function handleDeleteThread(thread: ThreadRecord, sessionId: string): void {
    if (state.deletingThreadId === thread.id) return;
    task.spawn(async () => {
      const snap = maps.snapshotsByProject.get(thread.projectID);
      const otherResolvedCount = snap
        ? snap.threads.filter((item) => item.id !== thread.id && item.status === "resolved").length
        : 0;
      const canDeleteIndividually = otherResolvedCount === 0;
      const confirmed = await Dialog.ConfirmAsync(
        canDeleteIndividually
          ? {
              title: "Borrar hilo",
              body: `Se eliminará "${thread.title}" y su sesión asociada. Esta acción no se puede deshacer.`,
              confirmLabel: "Borrar hilo",
              cancelLabel: "Cancelar",
              destructive: true,
            }
          : {
              title: "Archivar hilo como resuelto",
              body: `Hay otros ${otherResolvedCount} hilos resueltos en el proyecto. "${thread.title}" se marcará como resuelto para no borrar los demás; luego podrás eliminar todos los resueltos juntos desde la lista de hilos.`,
              confirmLabel: "Marcar como resuelto",
              cancelLabel: "Cancelar",
            },
      );
      if (!confirmed) return;
      state.deletingThreadId = thread.id;
      signals.panel();
      try {
        if (thread.status === "working") {
          await Server.RpcAsync<unknown>("projects", "stopThread", { threadID: thread.id });
        }
        const resolveRes = await Server.RpcAsync<unknown>("projects", "setThreadStatus", {
          threadID: thread.id,
          status: "resolved",
          subtitle: canDeleteIndividually ? "Eliminado" : "Resuelto",
        });
        if (!resolveRes.ok) {
          toastError(resolveRes.error ?? "No se pudo actualizar el estado del hilo");
          return;
        }
        if (maps.selectedThreadByProject.get(thread.projectID) === thread.id) {
          maps.selectedThreadByProject.delete(thread.projectID);
        }
        if (state.selectedThreadId === thread.id) state.selectedThreadId = null;
        if (!canDeleteIndividually) {
          toastOk("Hilo marcado como resuelto");
          refreshAll(sessionId);
          return;
        }
        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID: thread.projectID,
          statuses: ["resolved"],
          mode: "delete",
          removeSessions: true,
        });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo borrar el hilo");
          return;
        }
        maps.timelinesByThread.delete(thread.id);
        maps.lastKnownThreadStatuses.delete(thread.id);
        callbacks.releaseThreadDiff(thread.sessionID);
        toastOk("Hilo eliminado");
        refreshAll(sessionId);
      } finally {
        state.deletingThreadId = null;
        callbacks.ensureLiveElapsedTicker();
        signals.all();
      }
    });
  }

  function handleSetThreadModel(thread: ThreadRecord, model: string, sessionId: string): void {
    if (state.settingModelThreadId === thread.id) return;
    state.settingModelThreadId = thread.id;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "setThreadModel", { threadID: thread.id, model });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo cambiar el modelo del hilo");
          return;
        }
        const cached = maps.timelinesByThread.get(thread.id);
        if (cached) {
          maps.timelinesByThread.set(thread.id, { ...cached, model });
          state.timelineRevision += 1;
        }
        applyThreadFromJson(thread.id, res.json);
        toastOk(
          model
            ? `Modelo actualizado: ${formatShortModelName(model, Models.List())}`
            : "Modelo restablecido al predeterminado",
        );
        refreshAll(sessionId);
        loadThreadTimeline(thread.id, true);
      } finally {
        state.settingModelThreadId = null;
        signals.panel();
        signals.timeline();
      }
    });
  }

  function openThreadModelPicker(
    thread: ThreadRecord,
    currentModelRef: string,
    projectDefaultModel: string,
    anchorKey: string,
    sessionId: string,
  ): void {
    task.spawn(async () => {
      const catalog = Models.List();
      const normalizedCurrent = currentModelRef.includes("#")
        ? currentModelRef.slice(0, currentModelRef.indexOf("#"))
        : currentModelRef;
      const byProvider = new Map<string, { label: string; entries: ModelEntry[] }>();
      for (const entry of catalog) {
        const existing = byProvider.get(entry.providerId);
        if (existing) existing.entries.push(entry);
        else byProvider.set(entry.providerId, { label: entry.providerName || entry.providerId, entries: [entry] });
      }
      const providerGroups = Array.from(byProvider.entries()).sort((a, b) => {
        const aSel = normalizedCurrent.startsWith(`${a[0]}/`) ? 0 : 1;
        const bSel = normalizedCurrent.startsWith(`${b[0]}/`) ? 0 : 1;
        return aSel !== bSel ? aSel - bSel : a[1].label.localeCompare(b[1].label);
      });
      const items: MenuEntry[] = [
        {
          id: "__default__",
          title: "Predeterminado del proyecto",
          detail: projectDefaultModel ? formatShortModelName(projectDefaultModel, catalog) : undefined,
          checked: !formatModelRef(thread.model) && !currentModelRef,
        },
      ];
      if (providerGroups.length > 0) {
        items.push({ kind: "separator" });
        const useSubmenus = catalog.length > 18 && providerGroups.length > 1;
        for (const [, group] of providerGroups) {
          const sorted = [...group.entries].sort((a, b) => (a.name || a.modelId).localeCompare(b.name || b.modelId));
          const mapEntry = (entry: ModelEntry): MenuEntry => {
            const ref = `${entry.providerId}/${entry.modelId}`;
            return { id: ref, title: entry.name || entry.modelId, detail: entry.free ? "gratis" : undefined, checked: normalizedCurrent === ref };
          };
          if (useSubmenus) {
            items.push({
              id: `provider:${group.label}`,
              title: group.label,
              detail: String(sorted.length),
              checked: sorted.some((e) => `${e.providerId}/${e.modelId}` === normalizedCurrent),
              children: sorted.map(mapEntry),
            });
          } else {
            items.push({ kind: "group", title: group.label });
            for (const entry of sorted) items.push(mapEntry(entry));
          }
        }
      }
      items.push({ kind: "separator" }, { id: "__custom__", title: "Escribir modelo manualmente...", icon: "edit" });

      const picked = await Menu.OpenAsync({
        anchorKey,
        side: "top",
        align: "end",
        minWidth: 240,
        label: "Modelo del hilo",
        items,
      });
      if (!picked || picked.startsWith("provider:")) return;
      if (picked === "__default__") {
        handleSetThreadModel(thread, "", sessionId);
        return;
      }
      if (picked === "__custom__") {
        const entered = await Dialog.PromptAsync({
          title: "Modelo del hilo",
          body: "Introduce la referencia del modelo (ej. provider/model o provider/model#high).",
          initial: currentModelRef,
          placeholder: "google-ai-plan/gemini-4-neon#high",
          confirmLabel: "Aplicar",
          cancelLabel: "Cancelar",
        });
        const trimmed = entered?.trim();
        if (trimmed) handleSetThreadModel(thread, trimmed, sessionId);
        return;
      }
      handleSetThreadModel(thread, picked, sessionId);
    });
  }

  function handleReplyPermission(
    threadID: string,
    requestID: string,
    decision: "once" | "reject",
    sessionId?: string,
  ): void {
    if (maps.pendingPermissionBusy.has(requestID)) return;
    maps.pendingPermissionBusy.add(requestID);
    signals.panel();
    signals.timeline();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "replyPermission", { threadID, requestID, decision });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo responder al permiso");
          return;
        }
        const cached = maps.timelinesByThread.get(threadID);
        if (cached) {
          maps.timelinesByThread.set(threadID, {
            ...cached,
            pendingPermissions: cached.pendingPermissions.filter((item) => item.requestID !== requestID),
          });
          state.timelineRevision += 1;
        }
        toastOk(decision === "once" ? "Permiso aprobado" : "Permiso denegado");
        refreshAll(sessionId);
        if (state.selectedThreadId === threadID) loadThreadTimeline(threadID, true);
      } finally {
        maps.pendingPermissionBusy.delete(requestID);
        signals.panel();
        signals.timeline();
      }
    });
  }

  function handleReplyForm(
    threadID: string,
    formID: string,
    answer: Record<string, unknown>,
    sessionId?: string,
  ): void {
    if (pendingFormBusy.has(formID)) return;
    pendingFormBusy.add(formID);
    signals.panel();
    signals.timeline();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "replyForm", {
          threadID,
          formID,
          answer,
        });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo enviar la respuesta al formulario");
          return;
        }
        const cached = maps.timelinesByThread.get(threadID);
        if (cached && cached.pendingForms) {
          maps.timelinesByThread.set(threadID, {
            ...cached,
            pendingForms: cached.pendingForms.filter((item) => item.formID !== formID),
          });
          state.timelineRevision += 1;
        }
        toastOk("Respuesta enviada");
        refreshAll(sessionId);
        if (state.selectedThreadId === threadID) loadThreadTimeline(threadID, true);
      } finally {
        pendingFormBusy.delete(formID);
        signals.panel();
        signals.timeline();
      }
    });
  }

  function handleCleanupIdle(projectID: string, sessionId?: string): void {
    if (state.cleaningMode !== null) return;
    state.cleaningMode = "idle";
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID,
          statuses: ["idle"],
          mode: "resolve",
        });
        if (!res.ok) {
          toastError(res.error ?? "No se pudieron archivar los hilos inactivos");
          return;
        }
        const affected = getNumber(unwrapRpc(res.json), "affected");
        toastOk(
          affected !== undefined
            ? `${affected} ${affected === 1 ? "hilo inactivo archivado" : "hilos inactivos archivados"}`
            : "Hilos inactivos archivados",
        );
        refreshAll(sessionId);
      } finally {
        state.cleaningMode = null;
        signals.all();
      }
    });
  }

  function handleDeleteResolved(projectID: string, resolvedCount: number, sessionId?: string): void {
    if (state.cleaningMode !== null) return;
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: "Borrar hilos resueltos",
        body:
          resolvedCount === 1
            ? "Se eliminará 1 hilo resuelto y su sesión asociada. Esta acción no se puede deshacer."
            : `Se eliminarán ${resolvedCount} hilos resueltos y sus sesiones asociadas. Esta acción no se puede deshacer.`,
        confirmLabel: "Borrar resueltos",
        cancelLabel: "Cancelar",
        destructive: true,
      });
      if (!confirmed) return;
      state.cleaningMode = "resolved";
      signals.panel();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID,
          statuses: ["resolved"],
          mode: "delete",
          removeSessions: true,
        });
        if (!res.ok) {
          toastError(res.error ?? "No se pudieron borrar los hilos resueltos");
          return;
        }
        const affected = getNumber(unwrapRpc(res.json), "affected");
        toastOk(
          affected !== undefined
            ? `${affected} ${affected === 1 ? "hilo resuelto eliminado" : "hilos resueltos eliminados"}`
            : "Hilos resueltos eliminados",
        );
        refreshAll(sessionId);
      } finally {
        state.cleaningMode = null;
        signals.all();
      }
    });
  }

  function submitThreadReply(thread: ThreadRecord, sessionId: string): void {
    const message = editors.replyEditor.Text().trim();
    if (!message || state.sendingReply) return;
    state.sendingReply = true;
    signals.panel();
    signals.timeline();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "sendToThread", { threadID: thread.id, message });
        if (!res.ok) {
          toastError(res.error ?? "No se pudo enviar el mensaje al hilo");
          return;
        }
        editors.replyEditor.SetText("");
        applyThreadFromJson(thread.id, res.json);
        const cached = maps.timelinesByThread.get(thread.id);
        if (cached && (cached.sessionMissing || cached.error)) {
          maps.timelinesByThread.set(thread.id, { ...cached, sessionMissing: false, error: null });
          state.timelineRevision += 1;
        }
        refreshAll(sessionId);
        loadThreadTimeline(thread.id, true);
      } finally {
        state.sendingReply = false;
        signals.panel();
        signals.timeline();
      }
    });
  }

  function handleRefreshPrStatus(projectID: string, threadID: string, sessionId: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "refreshPrStatus", { projectID, threadID });
      if (!res.ok) {
        toastError(res.error ?? "No se pudo actualizar el estado del PR");
        return;
      }
      const payload = unwrapRpc(res.json);
      const rawThreads = getArray(payload, "threads") ?? [];
      let matchedThread: unknown = getProp(payload, "thread");
      for (const item of rawThreads) {
        const itemId = getString(item, "id");
        if (itemId) callbacks.applyThreadSnapshotUpdate(itemId, item);
        if (itemId === threadID) matchedThread = item;
      }
      if (matchedThread && !getArray(payload, "threads")) {
        callbacks.applyThreadSnapshotUpdate(threadID, matchedThread);
      }
      const prInfo = getProp(matchedThread, "prInfo");
      const prState = getString(prInfo, "state") ?? getString(payload, "prStatus");
      const checkStatus = getString(prInfo, "checkStatus");
      const prNumber = getNumber(matchedThread, "prNumber") ?? getNumber(payload, "prNumber");
      const updatedCount = getNumber(payload, "updated") ?? 0;
      const statusLabel = prState
        ? `PR${prNumber ? ` #${prNumber}` : ""}: ${prState}${checkStatus ? ` · ${checkStatus}` : ""}`
        : prNumber
          ? `PR #${prNumber} comprobado`
          : updatedCount > 0
            ? `${updatedCount} ${updatedCount === 1 ? "PR actualizado" : "PRs actualizados"}`
            : "Estado del PR actualizado";
      toastOk(statusLabel);
      signals.all();
      refreshAll(sessionId || Sessions.Routed()?.id);
    });
  }

  function openArtifactPreview(artifact: ArtifactRecord, projectID: string, sessionId: string): void {
    state.artifactPreviewProjectId = projectID;
    state.artifactPreviewSessionId = sessionId;
    state.artifactPreview = { artifact, content: "", truncated: false, missing: false, loading: true, error: null };
    state.artifactPreviewRevision += 1;
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "readArtifactContent", {
          projectID,
          artifactID: artifact.id,
        });
        if (!state.artifactPreview || state.artifactPreview.artifact.id !== artifact.id) return;
        if (!res.ok) {
          state.artifactPreview = {
            artifact,
            content: "",
            truncated: false,
            missing: res.status === 404,
            loading: false,
            error: res.status === 404 ? null : (res.error ?? `Error ${res.status}`),
          };
        } else {
          const payload = unwrapRpc(res.json);
          state.artifactPreview = {
            artifact,
            content: getString(payload, "content") ?? "",
            truncated: getBool(payload, "truncated") ?? false,
            missing: getBool(payload, "missing") ?? false,
            loading: false,
            error: null,
          };
        }
      } catch (err) {
        if (!state.artifactPreview || state.artifactPreview.artifact.id !== artifact.id) return;
        state.artifactPreview = { artifact, content: "", truncated: false, missing: false, loading: false, error: String(err) };
      } finally {
        state.artifactPreviewRevision += 1;
        signals.panel();
      }
    });
  }

  function handleExportHandoff(projectID: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "exportProjectHandoff", { projectID });
      if (!res.ok) {
        toastError(res.error ?? "No se pudo exportar HANDOFF.md");
        return;
      }
      const payload = unwrapRpc(res.json);
      const markdown = getString(payload, "markdown") ?? "";
      const suggestedFilename = getString(payload, "suggestedFilename") ?? "HANDOFF.md";
      System.CopyText(markdown);
      toastOk(`${suggestedFilename} copiado al portapapeles`);
      state.artifactPreviewProjectId = projectID;
      state.artifactPreviewSessionId = Sessions.Routed()?.id ?? null;
      state.artifactPreview = {
        artifact: {
          id: `handoff-${projectID}`,
          title: suggestedFilename,
          path: "",
          summary: "Resumen de relevo exportado del proyecto",
          createdAt: Date.now(),
        },
        content: markdown,
        truncated: false,
        missing: false,
        loading: false,
        error: null,
      };
      state.artifactPreviewRevision += 1;
      signals.panel();
    });
  }

  function handleSnoozeThread(threadID: string, durationMinutes: number, sessionId?: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "snoozeThread", { threadID, durationMinutes });
      if (!res.ok) {
        toastError(res.error ?? "No se pudo posponer el hilo");
        return;
      }
      applyThreadFromJson(threadID, res.json);
      toastOk(
        durationMinutes >= 60
          ? `Hilo pospuesto ${Math.round(durationMinutes / 60)}h`
          : `Hilo pospuesto ${durationMinutes} min`,
      );
      refreshAll(sessionId ?? Sessions.Routed()?.id);
    });
  }

  function handleUnsnoozeThread(threadID: string, sessionId?: string): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "unsnoozeThread", { threadID });
      if (!res.ok) {
        toastError(res.error ?? "No se pudo despertar el hilo");
        return;
      }
      applyThreadFromJson(threadID, res.json);
      toastOk("Hilo reactivado");
      refreshAll(sessionId ?? Sessions.Routed()?.id);
    });
  }

  function handleResolveCollision(
    threadID: string,
    action: "wait" | "isolate" | "dismiss",
    otherThreadID?: string,
  ): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "resolveCollision", {
        threadID,
        action,
        ...(otherThreadID ? { otherThreadID } : {}),
      });
      if (!res.ok) {
        toastError(res.error ?? "No se pudo resolver la colisión");
        return;
      }
      toastOk(
        action === "wait"
          ? "Hilo en cola esperando al hermano"
          : action === "isolate"
            ? "Colisión marcada para aislar en worktree"
            : "Aviso de colisión ignorado",
      );
      refreshAll(Sessions.Routed()?.id);
    });
  }

  return {
    handleCreateManualThread,
    handleAddContextItem,
    handleRemoveContextItem,
    handleOpenContextTarget,
    handleDeleteThread,
    handleSetThreadModel,
    openThreadModelPicker,
    handleReplyPermission,
    handleReplyForm,
    handleCleanupIdle,
    handleDeleteResolved,
    submitThreadReply,
    handleRefreshPrStatus,
    openArtifactPreview,
    handleExportHandoff,
    handleSnoozeThread,
    handleUnsnoozeThread,
    handleResolveCollision,
  };
}
