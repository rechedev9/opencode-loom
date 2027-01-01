import type { RpcBridgeActionContext } from "./rpc-bridge";
import { t } from "./i18n";
import { emptyAutomationsState } from "./format";
import { instructionsLimitError } from "./input-limits";
import { normalizeNotificationSetting } from "./notifications";
import { getBool, unwrapRpc } from "./parsers-common";
import {
  buildVerifyCommandDialogBody,
  readSavedVerifyCommand,
} from "./settings-verify-state";
import { parseAutomationsPayload, parseWorkspaceOverview } from "./parsers-projects";
import type {
  CrossProjectApprovalDecision,
  ProjectRecord,
  ProjectSettingFieldPatch,
  ProjectSnapshot,
  ProjectSummary,
} from "./types";

export function createSettingsActions(ctx: RpcBridgeActionContext) {
  const {
    I18n,
    Server,
    Sessions,
    Tabs,
    Layout,
    Dialog,
    Toast,
    editors,
    state,
    maps,
    signals,
    callbacks,
    toastError,
    toastOk,
    storeSnapshotFromJson,
    refreshAll,
    reportRpcFailure,
  } = ctx;
  void Toast;
  void callbacks;
  const pendingSettingFields = new Set<string>();
  let restartingCoordinator = false;

  function syncSettingsFieldsFromProject(project: ProjectRecord): void {
    state.settingsPinned = project.pinned;
    state.settingsPaused = project.paused;
    state.settingsCrossProject = Boolean(project.allowCrossProjectMessaging);
    state.settingsExternalAccess = Boolean(project.allowExternalAccess);
    state.settingsAutoFixCi = Boolean(project.autoFixCi);
    state.settingsAutoEscalateTier = Boolean(project.autoEscalateTier);
    state.settingsAutoContinueAfterLimit = project.autoContinueAfterLimit !== false;
    state.settingsNotifications = normalizeNotificationSetting(project.notifications);
    state.settingsIcon = project.icon ?? "folder";
    state.settingsColor = project.color ?? "";
  }

  function applySettingsFieldsToState(patch: ProjectSettingFieldPatch): void {
    if (patch.pinned !== undefined) state.settingsPinned = patch.pinned;
    if (patch.paused !== undefined) state.settingsPaused = patch.paused;
    if (patch.allowCrossProjectMessaging !== undefined) state.settingsCrossProject = patch.allowCrossProjectMessaging;
    if (patch.allowExternalAccess !== undefined) state.settingsExternalAccess = patch.allowExternalAccess;
    if (patch.autoFixCi !== undefined) state.settingsAutoFixCi = patch.autoFixCi;
    if (patch.autoEscalateTier !== undefined) state.settingsAutoEscalateTier = patch.autoEscalateTier;
    if (patch.autoContinueAfterLimit !== undefined) state.settingsAutoContinueAfterLimit = patch.autoContinueAfterLimit;
    if (patch.notifications !== undefined) state.settingsNotifications = patch.notifications;
    if (patch.icon !== undefined) state.settingsIcon = patch.icon.trim() || "folder";
    if (patch.color !== undefined) state.settingsColor = patch.color.trim();
  }

  function describeSettingsPatch(patch: ProjectSettingFieldPatch): string {
    if (patch.pinned !== undefined) return t(I18n, patch.pinned ? "settings.patchPinned" : "settings.patchUnpinned");
    if (patch.paused !== undefined) return t(I18n, patch.paused ? "settings.patchPaused" : "settings.patchResumed");
    if (patch.allowCrossProjectMessaging !== undefined) return t(I18n, patch.allowCrossProjectMessaging ? "settings.patchCrossOn" : "settings.patchCrossOff");
    if (patch.allowExternalAccess !== undefined) return t(I18n, patch.allowExternalAccess ? "settings.patchExternalOn" : "settings.patchExternalOff");
    if (patch.autoFixCi !== undefined) return t(I18n, patch.autoFixCi ? "settings.patchAutoFixOn" : "settings.patchAutoFixOff");
    if (patch.autoEscalateTier !== undefined) return t(I18n, patch.autoEscalateTier ? "settings.patchEscalateOn" : "settings.patchEscalateOff");
    if (patch.autoContinueAfterLimit !== undefined) return t(I18n, patch.autoContinueAfterLimit ? "settings.patchContinueOn" : "settings.patchContinueOff");
    if (patch.notifications !== undefined) return t(I18n, "settings.patchNotifications");
    if (patch.icon !== undefined) return t(I18n, "settings.patchIcon");
    if (patch.color !== undefined) return t(I18n, patch.color.trim() ? "settings.patchColor" : "settings.patchColorReset");
    return t(I18n, "settings.patchUpdated");
  }

  function applyProjectSettingPatch(projectID: string, patch: ProjectSettingFieldPatch): void {
    const fields = Object.keys(patch);
    if (fields.length === 0) return;
    const busyKey = fields.sort().join(",");
    if (pendingSettingFields.has(busyKey)) return;
    pendingSettingFields.add(busyKey);
    applySettingsFieldsToState(patch);
    signals.changed();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "updateProject", { projectID, ...patch });
        if (!res.ok) {
          const current = maps.snapshotsByProject.get(projectID);
          if (current) syncSettingsFieldsFromProject(current.project);
          reportRpcFailure(res, t(I18n, "fail.saveSetting"));
          return;
        }
        const nextSnap = storeSnapshotFromJson(res.json);
        if (nextSnap) syncSettingsFieldsFromProject(nextSnap.project);
        toastOk(describeSettingsPatch(patch));
        refreshAll();
      } finally {
        pendingSettingFields.delete(busyKey);
        signals.all();
      }
    });
  }

  function loadAutomations(projectID: string, force = false): void {
    const current = maps.automationsByProject.get(projectID) ?? emptyAutomationsState();
    if (current.loading || (current.loaded && !force)) return;
    maps.automationsByProject.set(projectID, { ...current, loading: true, error: null });
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "listAutomations", { projectID });
        if (!res.ok) {
          const errText = (res.error ?? res.text ?? "").toLowerCase();
          const looksDisabled =
            res.status === 404 || res.status === 403 || res.status === 501 ||
            errText.includes("disabled") || errText.includes("desactivad");
          maps.automationsByProject.set(projectID, {
            loading: false,
            loaded: true,
            disabled: looksDisabled,
            disabledReason: looksDisabled
              ? res.error || t(I18n, "actions.automationsDisabledServer")
              : null,
            error: looksDisabled ? null : res.error ?? `Error ${res.status}`,
            items: [],
          });
          return;
        }
        const parsed = parseAutomationsPayload(unwrapRpc(res.json), I18n);
        maps.automationsByProject.set(projectID, {
          loading: false,
          loaded: true,
          disabled: parsed.disabled,
          disabledReason: parsed.disabledReason,
          error: null,
          items: parsed.items,
        });
      } catch (err) {
        maps.automationsByProject.set(projectID, {
          loading: false,
          loaded: true,
          disabled: false,
          disabledReason: null,
          error: String(err),
          items: [],
        });
      } finally {
        signals.panel();
      }
    });
  }

  function handleCreateAutomation(): void {
    if (state.creatingAutomation || !state.automationProjectId) return;
    const name = editors.automationNameEditor.Text().trim();
    const rawSchedule = editors.automationScheduleEditor.Text().trim();
    const prompt = editors.automationPromptEditor.Text().trim();
    if (!name || !rawSchedule || !prompt) return;
    const projectID = state.automationProjectId;
    const kind = state.automationTriggerKind;
    const schedule =
      kind === "every" && !/^every\s+/i.test(rawSchedule)
        ? `every ${rawSchedule}`
        : kind === "at" && !/^at\s+/i.test(rawSchedule)
          ? `at ${rawSchedule}`
          : rawSchedule;

    state.creatingAutomation = true;
    signals.changed();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "createAutomation", { projectID, name, prompt, schedule });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.createAutomation"));
          return;
        }
        Dialog.Close();
        toastOk(t(I18n, "settings.automationScheduled", { name }));
        loadAutomations(projectID, true);
      } finally {
        state.creatingAutomation = false;
        signals.changed();
      }
    });
  }

  function handleDeleteAutomation(projectID: string, automationId: string): void {
    if (state.deletingAutomationId === automationId) return;
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: t(I18n, "settings.deleteAutomationTitle"),
        body: t(I18n, "settings.deleteAutomationBody"),
        confirmLabel: t(I18n, "common.delete"),
        cancelLabel: t(I18n, "common.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      state.deletingAutomationId = automationId;
      signals.panel();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "deleteAutomation", {
          projectID,
          automationID: automationId,
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.deleteAutomation"));
          return;
        }
        const deleted = getBool(unwrapRpc(res.json), "deleted") === true;
        if (!deleted) {
          toastError(t(I18n, "fail.deleteAutomation"));
          loadAutomations(projectID, true);
          return;
        }
        toastOk(t(I18n, "settings.automationDeleted"));
        loadAutomations(projectID, true);
      } finally {
        state.deletingAutomationId = null;
        signals.panel();
      }
    });
  }

  function handleToggleProjectPause(project: ProjectSummary): void {
    const nextPaused = !project.paused;
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "updateProject", {
        projectID: project.id,
        paused: nextPaused,
      });
      if (!res.ok) {
        reportRpcFailure(res, t(I18n, "fail.projectState"));
        return;
      }
      storeSnapshotFromJson(res.json);
      toastOk(t(I18n, nextPaused ? "settings.projectPaused" : "settings.projectResumed"));
      refreshAll();
    });
  }

  function handleArchiveProject(project: ProjectSummary): void {
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: t(I18n, "settings.archiveTitle", { name: project.name }),
        body: t(I18n, "settings.archiveBody"),
        confirmLabel: t(I18n, "common.archive"),
        cancelLabel: t(I18n, "common.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      const res = await Server.RpcAsync<unknown>("projects", "archiveProject", { projectID: project.id });
      if (!res.ok) {
        reportRpcFailure(res, t(I18n, "fail.archiveProject"));
        return;
      }
      storeSnapshotFromJson(res.json);
      toastOk(t(I18n, "settings.projectArchived", { name: project.name }));
      refreshAll();
    });
  }

  function handleUnarchiveProject(project: ProjectSummary): void {
    task.spawn(async () => {
      const res = await Server.RpcAsync<unknown>("projects", "unarchiveProject", { projectID: project.id });
      if (!res.ok) {
        reportRpcFailure(res, t(I18n, "fail.unarchiveProject"));
        return;
      }
      storeSnapshotFromJson(res.json);
      toastOk(t(I18n, "settings.projectUnarchived", { name: project.name }));
      refreshAll();
    });
  }

  function handleProjectNotifications(project: ProjectSummary): void {
    task.spawn(async () => {
      const current = project.notifications ?? "important";
      const picked = await Dialog.SelectAsync({
        title: t(I18n, "settings.notificationsTitle", { name: project.name }),
        body: t(I18n, "settings.notificationsBody"),
        options: [
          {
            value: "all",
            label: t(I18n, "settings.notificationsAll"),
            description: t(I18n, "settings.notificationsAllDesc"),
          },
          {
            value: "important",
            label: t(I18n, "settings.notificationsImportant"),
            description: t(I18n, "settings.notificationsImportantDesc"),
          },
          {
            value: "off",
            label: t(I18n, "settings.notificationsOff"),
            description: t(I18n, "settings.notificationsOffDesc"),
          },
        ],
      });
      if (!picked || picked === current) return;
      const res = await Server.RpcAsync<unknown>("projects", "updateProject", {
        projectID: project.id,
        notifications: picked,
      });
      if (!res.ok) {
        reportRpcFailure(res, t(I18n, "fail.saveNotifications"));
        return;
      }
      storeSnapshotFromJson(res.json);
      toastOk(t(I18n, "settings.patchNotifications"));
      refreshAll();
    });
  }

  function handleRestartCoordinator(snap: ProjectSnapshot): void {
    if (restartingCoordinator) return;
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: t(I18n, "settings.restartCoordinatorTitle", { name: snap.project.name }),
        body: t(I18n, "settings.restartCoordinatorBody"),
        confirmLabel: t(I18n, "settings.restartCoordinatorTitleShort"),
        cancelLabel: t(I18n, "common.cancel"),
      });
      if (!confirmed || restartingCoordinator) return;
      restartingCoordinator = true;
      try {
        const previousCoordinatorSessionID = snap.project.coordinatorSessionID;
        const res = await Server.RpcAsync<unknown>("projects", "restartCoordinator", {
          projectID: snap.project.id,
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.restartCoordinator"));
          return;
        }
        const nextSnap = storeSnapshotFromJson(res.json);
        if (!nextSnap) {
          toastError(t(I18n, "fail.reloadAfterRestart"));
          return;
        }
        if (previousCoordinatorSessionID !== nextSnap.project.coordinatorSessionID) {
          maps.snapshotsBySession.delete(previousCoordinatorSessionID);
        }
        maps.snapshotsByProject.set(nextSnap.project.id, nextSnap);
        Dialog.Close();
        Tabs.Open({ sessionId: nextSnap.project.coordinatorSessionID, focus: true });
        Layout.OpenPanel("overview");
        toastOk(t(I18n, "settings.coordinatorRestarted"));
        refreshAll(nextSnap.project.coordinatorSessionID);
      } finally {
        restartingCoordinator = false;
        signals.all();
      }
    });
  }

  function handleDeleteProject(project: ProjectSummary): void {
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: t(I18n, "settings.deleteProjectTitle", { name: project.name }),
        body: t(I18n, "settings.deleteProjectBody"),
        confirmLabel: t(I18n, "settings.deleteProjectConfirm"),
        cancelLabel: t(I18n, "common.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      const res = await Server.RpcAsync<unknown>("projects", "deleteProject", { projectID: project.id });
      if (!res.ok) {
        reportRpcFailure(res, t(I18n, "fail.deleteProject"));
        return;
      }
      const deletedSnap = maps.snapshotsByProject.get(project.id);
      if (deletedSnap) {
        maps.snapshotsBySession.delete(deletedSnap.project.coordinatorSessionID);
        for (const t of deletedSnap.threads) {
          maps.snapshotsBySession.delete(t.sessionID);
          maps.timelinesByThread.delete(t.id);
          maps.lastKnownThreadStatuses.delete(t.id);
          callbacks.releaseThreadDiff(t.sessionID);
          if (state.selectedThreadId === t.id) state.selectedThreadId = null;
        }
      }
      maps.initializedProjects.delete(project.id);
      maps.snapshotsByProject.delete(project.id);
      maps.selectedThreadByProject.delete(project.id);
      maps.automationsByProject.delete(project.id);
      maps.usageByProject.delete(project.id);
      state.projects = state.projects.filter((item) => item.id !== project.id);
      callbacks.updateAppBadge();
      callbacks.ensureLiveElapsedTicker();
      signals.all();
      toastOk(t(I18n, "settings.projectDeleted", { name: project.name }));
      refreshAll();
    });
  }

  function handleSaveProjectSettings(snap: ProjectSnapshot): void {
    const name = editors.settingsNameEditor.Text().trim();
    if (!name) {
      toastError(t(I18n, "settings.nameEmpty"));
      return;
    }
    if (state.savingSettings) return;
    const rawMax = editors.settingsMaxConcurrentEditor.Text().trim();
    const parsedMax = rawMax === "" ? 0 : Number(rawMax);
    if (!Number.isFinite(parsedMax) || parsedMax < 0) {
      toastError(t(I18n, "settings.maxConcurrentInvalid"));
      return;
    }

    const projectID = snap.project.id;
    const goal = editors.settingsGoalEditor.Text().trim();
    const instructions = editors.settingsInstructionsEditor.Text().trim();
    const instructionsError = instructionsLimitError(instructions, I18n);
    if (instructionsError) {
      toastError(instructionsError);
      return;
    }
    const pinned = state.settingsPinned;
    const paused = state.settingsPaused;
    const coordinatorModel = editors.settingsCoordinatorModelEditor.Text().trim();
    const threadModel = editors.settingsThreadModelEditor.Text().trim();
    const modelTiers = {
      fast: editors.settingsTierFastEditor.Text().trim(),
      standard: editors.settingsTierStandardEditor.Text().trim(),
      heavy: editors.settingsTierHeavyEditor.Text().trim(),
    };
    const allowCrossProjectMessaging = state.settingsCrossProject;
    const allowExternalAccess = state.settingsExternalAccess;
    const allowExternalAccessChanged = allowExternalAccess !== Boolean(snap.project.allowExternalAccess);
    const previousVerifyCommand = readSavedVerifyCommand(snap.project);
    const threadStartMode = state.settingsThreadStartMode;
    const maxConcurrentThreads = Math.floor(parsedMax);
    const verifyCommand = editors.settingsVerifyCommandEditor.Text().trim();
    const autoFixCi = state.settingsAutoFixCi;
    const autoEscalateTier = state.settingsAutoEscalateTier;
    const autoContinueAfterLimit = state.settingsAutoContinueAfterLimit;
    const notifications = state.settingsNotifications;
    const icon = state.settingsIcon.trim();
    const color = state.settingsColor.trim();

    state.savingSettings = true;
    signals.changed();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "updateProject", {
          projectID, name, goal, instructions, pinned, paused, coordinatorModel, threadModel,
          modelTiers, allowCrossProjectMessaging, maxConcurrentThreads, verifyCommand, autoFixCi, autoEscalateTier,
          autoContinueAfterLimit, notifications, threadStartMode, icon, color,
          ...(allowExternalAccessChanged ? { allowExternalAccess } : {}),
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.saveSettings"));
          return;
        }
        const savedSnap = storeSnapshotFromJson(res.json);
        if (!savedSnap) {
          toastError(t(I18n, "fail.reloadAfterSave"));
          return;
        }
        syncSettingsFieldsFromProject(savedSnap.project);
        toastOk(t(I18n, "settings.saved"));
        const savedVerifyCommand = readSavedVerifyCommand(savedSnap.project);
        if (savedVerifyCommand.length > 0 && savedVerifyCommand !== previousVerifyCommand) {
          Dialog.Close();
          const confirmed = await Dialog.ConfirmAsync({
            title: t(I18n, "settings.verifyConfirmTitle"),
            body: buildVerifyCommandDialogBody(savedVerifyCommand, I18n),
            confirmLabel: t(I18n, "settings.verifyConfirmConfirm"),
            cancelLabel: t(I18n, "settings.verifyPendingLeave"),
          });
          if (confirmed) {
            const confirmRes = await Server.RpcAsync<unknown>("projects", "confirmVerifyCommand", {
              projectID,
              verifyCommand: savedVerifyCommand,
            });
            if (!confirmRes.ok) {
              reportRpcFailure(confirmRes, t(I18n, "fail.confirmVerify"));
            } else if (!storeSnapshotFromJson(confirmRes.json)) {
              toastError(t(I18n, "fail.reloadAfterConfirm"));
            } else {
              toastOk(t(I18n, "settings.verifyConfirmed"));
            }
          } else {
            Toast.Info(
              t(I18n, "settings.verifyPendingTitle"),
              t(I18n, "settings.verifyPendingBody"),
            );
          }
        }
        Dialog.Close();
        refreshAll(Sessions.Routed()?.id);
      } finally {
        state.savingSettings = false;
        signals.all();
      }
    });
  }

  function handleWriteMemory(projectID: string): void {
    const key = editors.memoryKeyEditor.Text().trim();
    const content = editors.memoryContentEditor.Text().trim();
    if (!key || !content || state.addingMemory) return;
    state.addingMemory = true;
    signals.changed();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "writeMemory", { projectID, key, content });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.saveMemory"));
          return;
        }
        if (!storeSnapshotFromJson(res.json)) {
          toastError(t(I18n, "fail.reloadAfterMemory"));
          return;
        }
        editors.memoryKeyEditor.SetText("");
        editors.memoryContentEditor.SetText("");
        toastOk(t(I18n, "settings.memorySaved", { key }));
      } finally {
        state.addingMemory = false;
        signals.all();
      }
    });
  }

  function handleDeleteMemory(projectID: string, key: string): void {
    if (state.memoryBusyKey === key) return;
    task.spawn(async () => {
      const confirmed = await Dialog.ConfirmAsync({
        title: t(I18n, "settings.deleteMemoryTitle"),
        body: t(I18n, "settings.deleteMemoryBody", { key }),
        confirmLabel: t(I18n, "common.delete"),
        cancelLabel: t(I18n, "common.cancel"),
        destructive: true,
      });
      if (!confirmed) return;
      if (state.memoryBusyKey === key) return;
      state.memoryBusyKey = key;
      signals.changed();
      signals.panel();
      try {
        const res = await Server.RpcAsync<unknown>("projects", "deleteMemory", { projectID, key });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.deleteMemory"));
          return;
        }
        if (!storeSnapshotFromJson(res.json)) {
          toastError(t(I18n, "fail.reloadAfterDeleteMemory"));
          return;
        }
        toastOk(t(I18n, "settings.memoryDeleted", { key }));
      } finally {
        state.memoryBusyKey = null;
        signals.all();
      }
    });
  }

  function loadWorkspaceOverview(silent = false, suppressInitialSignal = false): void {
    if (state.missionControlLoading) {
      state.missionControlPendingRefresh = true;
      if (!silent) state.missionControlPendingSilent = false;
      return;
    }
    state.missionControlLoading = true;
    state.missionControlPendingRefresh = false;
    state.missionControlPendingSilent = true;
    if (!silent) state.missionControlError = null;
    state.missionControlRevision += 1;
    if (!suppressInitialSignal) signals.missionControl();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "getWorkspaceOverview", {});
        if (!res.ok) {
          state.missionControlError = res.error ?? t(I18n, "settings.missionControlError", { status: res.status });
        } else {
          state.missionControlOverview = parseWorkspaceOverview(unwrapRpc(res.json));
          state.missionControlError = null;
        }
      } catch (err) {
        state.missionControlError = String(err);
      } finally {
        state.missionControlLoading = false;
        state.missionControlRevision += 1;
        signals.missionControl();
        if (state.missionControlPendingRefresh) {
          const nextSilent = state.missionControlPendingSilent;
          state.missionControlPendingRefresh = false;
          state.missionControlPendingSilent = true;
          loadWorkspaceOverview(nextSilent);
        }
      }
    });
  }

  function handleDecideCrossProjectApproval(
    approvalID: string,
    decision: CrossProjectApprovalDecision,
    sessionId?: string,
  ): void {
    if (!approvalID || maps.pendingPermissionBusy.has(approvalID)) return;
    maps.pendingPermissionBusy.add(approvalID);
    signals.panel();
    task.spawn(async () => {
      try {
        const res = await Server.RpcAsync<unknown>("projects", "decideCrossProjectMessage", {
          approvalID,
          decision,
        });
        if (!res.ok) {
          reportRpcFailure(res, t(I18n, "fail.answerRequest"));
          return;
        }
        const label =
          decision === "deny"
            ? t(I18n, "settings.approvalDenied")
            : decision === "always"
              ? t(I18n, "settings.approvalAlways")
              : t(I18n, "settings.approvalOnce");
        toastOk(label);
        refreshAll(sessionId);
      } finally {
        maps.pendingPermissionBusy.delete(approvalID);
        signals.panel();
      }
    });
  }

  return {
    loadAutomations,
    handleCreateAutomation,
    handleDeleteAutomation,
    handleToggleProjectPause,
    handleArchiveProject,
    handleUnarchiveProject,
    handleProjectNotifications,
    handleRestartCoordinator,
    handleDeleteProject,
    handleSaveProjectSettings,
    handleWriteMemory,
    handleDeleteMemory,
    handleDecideCrossProjectApproval,
    loadWorkspaceOverview,
    applyProjectSettingPatch,
  };
}
