import { formatRpcActionError } from "./rpc-failure";
import { getProp, isProjectSnapshot, unwrapRpc } from "./parsers-common";
import type { ProjectSnapshot, ProjectsApp } from "./types";
import { t } from "./i18n.ts";

function snapshotFromRpc(json: unknown): ProjectSnapshot | null {
  const rawSnapshot = getProp(unwrapRpc(json), "snapshot");
  return isProjectSnapshot(rawSnapshot) ? rawSnapshot : null;
}

export async function confirmVerifyCommandForApp(
  app: ProjectsApp,
  projectID: string,
  verifyCommand: string,
): Promise<boolean> {
  const { I18n } = app.services;
  try {
    const res = await app.services.Server.RpcAsync<unknown>("projects", "confirmVerifyCommand", {
      projectID,
      verifyCommand,
    });
    if (!res.ok) {
      const { I18n } = app.services;
      app.services.Toast.Show({
        title: formatRpcActionError(res, t(I18n, "settings.confirmVerifyFail")),
        variant: "error",
      });
      return false;
    }
    const saved = snapshotFromRpc(res.json);
    if (!saved) {
      app.services.Toast.Show({
        title: t(I18n, "settings.confirmVerifyReloadFail"),
        variant: "error",
      });
      return false;
    }
    app.storeSnapshot(saved);
    app.services.Toast.Show({ title: t(I18n, "settings.confirmVerifySuccess"), variant: "success" });
    app.refreshAll();
    app.notifyChanged();
    return true;
  } catch (error) {
    app.services.Toast.Show({
      title: t(I18n, "settings.confirmVerifyFail"),
      description: String(error),
      variant: "error",
    });
    return false;
  }
}

export async function revokeCrossProjectPermissionsForApp(
  app: ProjectsApp,
  projectID: string,
): Promise<boolean> {
  const { I18n } = app.services;
  try {
    const res = await app.services.Server.RpcAsync<unknown>("projects", "updateProject", {
      projectID,
      revokeCrossProjectPermissions: true,
    });
    if (!res.ok) {
      app.services.Toast.Show({
        title: formatRpcActionError(res, t(I18n, "settings.revokePermsFail")),
        variant: "error",
      });
      return false;
    }
    const saved = snapshotFromRpc(res.json);
    if (!saved) {
      app.services.Toast.Show({
        title: t(I18n, "settings.revokePermsReloadFail"),
        variant: "error",
      });
      return false;
    }
    app.storeSnapshot(saved);
    app.services.Toast.Show({ title: t(I18n, "settings.revokePermsSuccess"), variant: "success" });
    app.refreshAll();
    app.notifyChanged();
    return true;
  } catch (error) {
    app.services.Toast.Show({
      title: t(I18n, "settings.revokePermsFail"),
      description: String(error),
      variant: "error",
    });
    return false;
  }
}
