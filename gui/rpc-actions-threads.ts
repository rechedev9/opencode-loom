import type { RpcBridgeActionContext } from "./rpc-bridge";
import { t, type Translator } from "./i18n";
import {
  deriveContextLabel,
  formatShortModelName,
  parseModelTiers,
} from "./format";
import { readModelChoices } from "./model-field";
import { effortLabel, effortOptions, keepEffort, splitModelRef, type CatalogModel } from "./model-options";
import { resolveTargetPath } from "./target-path";
import { formatModelRef, getArray, getBool, getNumber, getProp, getString, unwrapRpc } from "./parsers-common";
import { repliedFalseErrorMessage } from "./rpc-failure";
import {
  collisionBusyKey,
  isolationConfirmedByServer,
  threadActionBusyKey,
  type ThreadQuickAction,
} from "./thread-action-state";
import type { ArtifactRecord, ContextItem, ThreadRecord } from "./types";

/** Threads the server refused to delete because their worktree holds uncommitted work. */
function preservedThreadsSuffix(count: number, translator?: Translator): string {
  if (count === 0) return "";
  if (translator) return t(translator, "actions.preservedSuffix", { count });
  return count === 1
    ? " · 1 conservado por cambios sin guardar en su worktree"
    : ` · ${count} conservados por cambios sin guardar en sus worktrees`;
}

export function createThreadActions(ctx: RpcBridgeActionContext) {
  const {
    I18n,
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
    reportRpcFailure,
  } = ctx;
  void Toast;
  void Workspace;
  const pendingFormBusy = new Set<string>();

  function runThreadQuickAction(
    threadID: string,
    action: ThreadQuickAction,
    sessionId: string | undefined,
    run: () => Promise<boolean>,
  ): void {
    const key = threadActionBusyKey(threadID, action);
    if (maps.pendingPermissionBusy.has(key)) return;
    maps.pendingPermissionBusy.add(key);
    signals.panel();
    signals.timeline();
    task.spawn(async () => {
      try {
        if (await run()) refreshAll(sessionId ?? Sessions.Routed()?.id);
      } finally {
        maps.pendingPermissionBusy.delete(key);
        signals.panel();
        signals.timeline();
      }
    });
  }

  function handleStopThread(threadID: string, sessionId?: string): void {
    runThreadQuickAction(threadID, "stop", sessionId, async () => {
      const res = await Server.RpcAsync<unknown>("projects", "stopThread", { threadID });
      if (!res.ok) {
        reportRpcFailure(res, t(I18n, "fail.stopThread"));
        return false;
      }
      toastOk(t(I18n, "actions.threadStopped"));
      return true;
    });
  }

  function handleResolveThread(threadID: string, sessionId?: string): void {
    runThreadQuickAction(threadID, "resolve", sessionId, async () => {
      const res = await Server.RpcAsync<unknown>("projects", "setThreadStatus", {
        threadID,
        status: "resolved",
        subtitle: "Resuelto",
      });
      if (!res.ok) {
        reportRpcFailure(res, t(I18n, "fail.resolveThread"));
        return false;
      }
      applyThreadFromJson(threadID, res.json);
      toastOk(t(I18n, "actions.threadResolved"));
      return true;
    });
  }

  function handleReopenThread(threadID: string, sessionId?: string): void {
    runThreadQuickAction(threadID, "reopen", sessionId, async () => {
      const res = await Server.RpcAsync<unknown>("projects", "setThreadStatus", {
        threadID,
        status: "idle",
        subtitle: "Reabierto",
      });
      if (!res.ok) {
        reportRpcFailure(res, t(I18n, "fail.reopenThread"));
        return false;
      }
      applyThreadFromJson(threadID, res.json);
      toastOk(t(I18n, "actions.threadReopened"));
      return true;
    });
  }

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
          reportRpcFailure(res, t(I18n, "fail.spawnThread"));
          return;
        }
        const createdThreadId = getString(getProp(unwrapRpc(res.json), "thread"), "id");
        Dialog.Close();
        toastOk(t(I18n, "actions.threadStarted", { title }));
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
    const label = editors.contextLabelEditor.Text().trim() || deriveContextLabel(target, I18n);
    const projectID = state.contextProjectId;
    const kind = state.contextKind;
    state.addingContextItem = true;
    signals.changed();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "addContextItem", { projectID, kind, target, label });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.addContext"));
          return;
        }
        storeSnapshotFromJson(res.json);
        Dialog.Close();
        toastOk(t(I18n, "actions.contextUpdated"));
        refreshAll(Sessions.Routed()?.id);
      } finally {
        state.addingContextItem = false;
        signals.changed();
      }
    });
  }

  function handleRemoveContextItem(projectID: string, itemId: string, sessionId: string): void {
    if (state.removingContextId === itemId) return;
    task.spawn(async () => {
      const snap = maps.snapshotsByProject.get(projectID);
      const item = snap?.project.contextItems.find((entry) => entry.id === itemId);
      const label = item?.label ?? t(I18n, "actions.thisItem");
      const confirmed = await Dialog.ConfirmAsync({
        title: t(I18n, "actions.removeFromContext"),
        body: t(I18n, "actions.removeFromContextBody", { label }),
        confirmLabel: t(I18n, "actions.remove"),
        cancelLabel: t(I18n, "common.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      if (state.removingContextId === itemId) return;
      state.removingContextId = itemId;
      signals.panel();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "removeContextItem", { projectID, itemID: itemId });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.removeContext"));
          return;
        }
        storeSnapshotFromJson(res.json);
        toastOk(t(I18n, "actions.contextItemRemoved"));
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
      if (state.deletingThreadId === thread.id) return;
      const confirmed = await Dialog.ConfirmAsync({
        title: t(I18n, "actions.deleteThread"),
        body: t(I18n, "actions.deleteThreadBody", { title: thread.title }),
        confirmLabel: t(I18n, "actions.deleteThread"),
        cancelLabel: t(I18n, "common.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      if (state.deletingThreadId === thread.id) return;
      state.deletingThreadId = thread.id;
      signals.panel();
      try {
        if (thread.status === "working") {
          await Server.RpcAsync<unknown>("projects", "stopThread", { threadID: thread.id });
        }
        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID: thread.projectID,
          threadIDs: [thread.id],
          mode: "delete",
          removeSessions: true,
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.deleteThread"));
          return;
        }
        const payload = unwrapRpc(res.json);
        const returnedThreadIDs = getArray(payload, "threadIDs") ?? [];
        if (!returnedThreadIDs.includes(thread.id)) {
          const preserved = getArray(payload, "preservedThreadIDs")?.includes(thread.id) === true;
          toastError(
            preserved
              ? t(I18n, "actions.threadPreserved")
              : t(I18n, "actions.deleteUnconfirmed"),
          );
          refreshAll(sessionId);
          return;
        }
        if (maps.selectedThreadByProject.get(thread.projectID) === thread.id) {
          maps.selectedThreadByProject.delete(thread.projectID);
        }
        if (state.selectedThreadId === thread.id) state.selectedThreadId = null;
        maps.timelinesByThread.delete(thread.id);
        maps.lastKnownThreadStatuses.delete(thread.id);
        callbacks.releaseThreadDiff(thread.sessionID);
        toastOk(t(I18n, "actions.threadDeleted"));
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
          reportRpcFailure(res, t(I18n, "fail.setThreadModel"));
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
            ? t(I18n, "actions.modelUpdated", { model: formatShortModelName(model, Models.List(), I18n) })
            : t(I18n, "actions.modelResetDefault"),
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
      const { catalog, efforts } = readModelChoices(Server, Models, state.modelsCatalogVersion);
      const currentEffort = splitModelRef(currentModelRef).effort;
      const normalizedCurrent = currentModelRef.includes("#")
        ? currentModelRef.slice(0, currentModelRef.indexOf("#"))
        : currentModelRef;
      const byProvider = new Map<string, { label: string; entries: CatalogModel[] }>();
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
          title: t(I18n, "actions.projectDefault"),
          detail: projectDefaultModel ? formatShortModelName(projectDefaultModel, catalog, I18n) : undefined,
          checked: !formatModelRef(thread.model) && !currentModelRef,
        },
      ];
      const currentEfforts = efforts.get(normalizedCurrent) ?? [];
      if (currentEfforts.length > 0) {
        items.push({
          id: "provider:effort",
          title: t(I18n, "actions.effort"),
          detail: currentEffort ? effortLabel(currentEffort, I18n) : t(I18n, "model.default"),
          children: effortOptions(currentEfforts, currentEffort, I18n).map((option) => ({
            id: option.value ? `${normalizedCurrent}#${option.value}` : `effort-default:${normalizedCurrent}`,
            title: option.label,
            checked: option.value === currentEffort,
          })),
        });
      }
      if (providerGroups.length > 0) {
        items.push({ kind: "separator" });
        const useSubmenus = catalog.length > 18 && providerGroups.length > 1;
        for (const [, group] of providerGroups) {
          const sorted = [...group.entries].sort((a, b) => (a.name || a.modelId).localeCompare(b.name || b.modelId));
          const mapEntry = (entry: CatalogModel): MenuEntry => {
            const ref = `${entry.providerId}/${entry.modelId}`;
            return { id: ref, title: entry.name || entry.modelId, detail: entry.free ? t(I18n, "actions.free") : undefined, checked: normalizedCurrent === ref };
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
      items.push({ kind: "separator" }, { id: "__custom__", title: t(I18n, "actions.writeModelManually"), icon: "edit" });

      const picked = await Menu.OpenAsync({
        anchorKey,
        side: "top",
        align: "end",
        minWidth: 240,
        label: t(I18n, "actions.threadModel"),
        items,
      });
      if (!picked || picked.startsWith("provider:")) return;
      if (picked === "__default__") {
        handleSetThreadModel(thread, "", sessionId);
        return;
      }
      if (picked === "__custom__") {
        const entered = await Dialog.PromptAsync({
          title: t(I18n, "actions.threadModel"),
          body: t(I18n, "actions.threadModelPrompt"),
          initial: currentModelRef,
          placeholder: "google-ai-plan/gemini-4-neon#high",
          confirmLabel: t(I18n, "common.apply"),
          cancelLabel: t(I18n, "common.cancel"),
        });
        const trimmed = entered?.trim();
        if (trimmed) handleSetThreadModel(thread, trimmed, sessionId);
        return;
      }
      if (picked.startsWith("effort-default:")) {
        handleSetThreadModel(thread, normalizedCurrent, sessionId);
        return;
      }
      const effort = picked.includes("#") ? "" : keepEffort(currentEffort, efforts.get(picked));
      handleSetThreadModel(thread, effort ? `${picked}#${effort}` : picked, sessionId);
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
          reportRpcFailure(res, t(I18n, "fail.replyPermission"));
          return;
        }
        const repliedFailure = repliedFalseErrorMessage(unwrapRpc(res.json), I18n);
        if (repliedFailure) {
          toastError(repliedFailure);
          refreshAll(sessionId);
          if (state.selectedThreadId === threadID) loadThreadTimeline(threadID, true);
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
        toastOk(t(I18n, decision === "once" ? "actions.permissionApproved" : "actions.permissionDenied"));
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
          reportRpcFailure(res, t(I18n, "fail.replyForm"));
          return;
        }
        const repliedFailure = repliedFalseErrorMessage(unwrapRpc(res.json), I18n);
        if (repliedFailure) {
          toastError(repliedFailure);
          refreshAll(sessionId);
          if (state.selectedThreadId === threadID) loadThreadTimeline(threadID, true);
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
        toastOk(t(I18n, "actions.replySent"));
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
    task.spawn(async () => {
      const snap = maps.snapshotsByProject.get(projectID);
      const idleCount = snap ? snap.threads.filter((thread) => thread.status === "idle").length : 0;
      if (idleCount === 0) {
        toastOk(t(I18n, "actions.noIdleToClean"));
        return;
      }
      const confirmed = await Dialog.ConfirmAsync({
        title: t(I18n, "actions.cleanupIdle"),
        body: t(I18n, "actions.cleanupIdleBody", { count: idleCount }),
        confirmLabel: t(I18n, "actions.cleanupIdle"),
        cancelLabel: t(I18n, "common.cancel"),
      });
      if (!confirmed) return;
      if (state.cleaningMode !== null) return;
      state.cleaningMode = "idle";
      signals.panel();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "cleanupThreads", {
          projectID,
          statuses: ["idle"],
          mode: "resolve",
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.cleanupIdle"));
          return;
        }
        const affected = getNumber(unwrapRpc(res.json), "affected");
        toastOk(
          affected !== undefined
            ? t(I18n, "actions.cleanupIdleDone", { count: affected })
            : t(I18n, "actions.cleanupIdleDonePlain"),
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
      if (state.cleaningMode !== null) return;
      const confirmed = await Dialog.ConfirmAsync({
        title: t(I18n, "actions.deleteResolvedTitle"),
        body: t(I18n, "actions.deleteResolvedBody", { count: resolvedCount }),
        confirmLabel: t(I18n, "panels.deleteResolvedPlain"),
        cancelLabel: t(I18n, "common.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      const freshSnap = maps.snapshotsByProject.get(projectID);
      const freshResolved = freshSnap
        ? freshSnap.threads.filter((thread) => thread.status === "resolved").length
        : resolvedCount;
      if (freshResolved === 0) {
        toastOk(t(I18n, "actions.noResolvedToDelete"));
        return;
      }
      if (state.cleaningMode !== null) return;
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
          reportRpcFailure(res, t(I18n, "fail.deleteResolved"));
          return;
        }
        const payload = unwrapRpc(res.json);
        const affected = getNumber(payload, "affected");
        toastOk(
          (affected !== undefined
            ? t(I18n, "actions.deleteResolvedDone", { count: affected })
            : t(I18n, "actions.deleteResolvedDonePlain")) +
            preservedThreadsSuffix(getArray(payload, "preservedThreadIDs")?.length ?? 0, I18n),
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
          reportRpcFailure(res, t(I18n, "fail.sendMessage"));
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
        reportRpcFailure(res, t(I18n, "fail.refreshPr"));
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
          ? t(I18n, "actions.prChecked", { number: prNumber })
          : updatedCount > 0
            ? t(I18n, "actions.prUpdated", { count: updatedCount })
            : t(I18n, "actions.prStatusUpdated");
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
        reportRpcFailure(res, t(I18n, "fail.exportHandoff"));
        return;
      }
      const payload = unwrapRpc(res.json);
      const markdown = getString(payload, "markdown") ?? "";
      const suggestedFilename = getString(payload, "suggestedFilename") ?? "HANDOFF.md";
      System.CopyText(markdown);
      toastOk(t(I18n, "actions.copiedClipboard", { name: suggestedFilename }));
      state.artifactPreviewProjectId = projectID;
      state.artifactPreviewSessionId = Sessions.Routed()?.id ?? null;
      state.artifactPreview = {
        artifact: {
          id: `handoff-${projectID}`,
          title: suggestedFilename,
          path: "",
          summary: t(I18n, "actions.handoffSummary"),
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
    runThreadQuickAction(threadID, "snooze", sessionId, async () => {
      const res = await Server.RpcAsync<unknown>("projects", "snoozeThread", { threadID, durationMinutes });
      if (!res.ok) {
        reportRpcFailure(res, t(I18n, "fail.snoozeThread"));
        return false;
      }
      applyThreadFromJson(threadID, res.json);
      toastOk(
        durationMinutes >= 60
          ? t(I18n, "actions.snoozedHours", { hours: Math.round(durationMinutes / 60) })
          : t(I18n, "actions.snoozedMinutes", { minutes: durationMinutes }),
      );
      return true;
    });
  }

  function handleUnsnoozeThread(threadID: string, sessionId?: string): void {
    runThreadQuickAction(threadID, "unsnooze", sessionId, async () => {
      const res = await Server.RpcAsync<unknown>("projects", "unsnoozeThread", { threadID });
      if (!res.ok) {
        reportRpcFailure(res, t(I18n, "fail.unsnoozeThread"));
        return false;
      }
      applyThreadFromJson(threadID, res.json);
      toastOk(t(I18n, "actions.threadReactivated"));
      return true;
    });
  }

  function handleResolveCollision(
    threadID: string,
    action: "wait" | "isolate" | "dismiss",
    otherThreadID?: string,
  ): void {
    const busyKey = collisionBusyKey(threadID, action);
    if (maps.pendingPermissionBusy.has(busyKey)) return;
    maps.pendingPermissionBusy.add(busyKey);
    signals.panel();
    signals.timeline();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "resolveCollision", {
          threadID,
          action,
          ...(otherThreadID ? { otherThreadID } : {}),
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.resolveCollision"));
          return;
        }
        const rawThread = getProp(unwrapRpc(res.json), "thread");
        if (rawThread) applyThreadFromJson(threadID, res.json);
        if (action === "wait") {
          toastOk(t(I18n, "actions.collisionQueued"));
        } else if (action === "isolate") {
          if (isolationConfirmedByServer(rawThread)) {
            toastOk(t(I18n, "actions.threadIsolated"));
          } else {
            toastError(t(I18n, "actions.isolationUnconfirmed"));
          }
        } else {
          toastOk(t(I18n, "actions.collisionIgnored"));
        }
        refreshAll(Sessions.Routed()?.id);
      } finally {
        maps.pendingPermissionBusy.delete(busyKey);
        signals.panel();
        signals.timeline();
      }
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
    handleStopThread,
    handleResolveThread,
    handleReopenThread,
  };
}
