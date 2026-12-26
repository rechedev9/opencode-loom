import type { GuiMutableState } from "./rpc-bridge";
import type { ProjectNotificationSetting, ThreadStartMode } from "./types";

export function createSettingsAppAccessors(state: GuiMutableState, fire: () => void) {
  return {
    getSettingsProjectId: () => state.settingsProjectId,
    getSettingsPinned: () => state.settingsPinned,
    setSettingsPinned: (value: boolean) => { state.settingsPinned = value; fire(); },
    getSettingsPaused: () => state.settingsPaused,
    setSettingsPaused: (value: boolean) => { state.settingsPaused = value; fire(); },
    getSettingsCrossProject: () => state.settingsCrossProject,
    setSettingsCrossProject: (value: boolean) => { state.settingsCrossProject = value; fire(); },
    getSettingsExternalAccess: () => state.settingsExternalAccess,
    setSettingsExternalAccess: (value: boolean) => { state.settingsExternalAccess = value; fire(); },
    getSettingsAutoContinueAfterLimit: () => state.settingsAutoContinueAfterLimit,
    setSettingsAutoContinueAfterLimit: (value: boolean) => { state.settingsAutoContinueAfterLimit = value; fire(); },
    getSettingsNotifications: () => state.settingsNotifications,
    setSettingsNotifications: (value: ProjectNotificationSetting) => { state.settingsNotifications = value; fire(); },
    getSettingsThreadStartMode: () => state.settingsThreadStartMode,
    setSettingsThreadStartMode: (value: ThreadStartMode) => { state.settingsThreadStartMode = value; fire(); },
  };
}

export function createSettingsDialogAccessors(state: GuiMutableState, fire: () => void) {
  return {
    getAutoFixCi: () => state.settingsAutoFixCi,
    setAutoFixCi: (value: boolean) => { state.settingsAutoFixCi = value; fire(); },
    getAutoEscalateTier: () => state.settingsAutoEscalateTier,
    setAutoEscalateTier: (value: boolean) => { state.settingsAutoEscalateTier = value; fire(); },
    getAutoContinueAfterLimit: () => state.settingsAutoContinueAfterLimit,
    setAutoContinueAfterLimit: (value: boolean) => { state.settingsAutoContinueAfterLimit = value; fire(); },
    getNotifications: () => state.settingsNotifications,
    setNotifications: (value: ProjectNotificationSetting) => { state.settingsNotifications = value; fire(); },
    getThreadStartMode: () => state.settingsThreadStartMode,
    setThreadStartMode: (value: ThreadStartMode) => { state.settingsThreadStartMode = value; fire(); },
    getProjectIcon: () => state.settingsIcon,
    setProjectIcon: (value: string) => { state.settingsIcon = value; fire(); },
    getProjectColor: () => state.settingsColor,
    setProjectColor: (value: string) => { state.settingsColor = value; fire(); },
  };
}
