import ui from "@opencode/ui";
import { LABEL_FIELD } from "./constants";
import {
  effortOptions,
  joinModelRef,
  keepEffort,
  mergeCatalog,
  modelOptions,
  providerOptions,
  splitModelRef,
  type CatalogModel,
} from "./model-options";
import { getArray, getBool, getString } from "./parsers-common";
import type { ProjectsApp } from "./types";
import { t } from "./i18n.ts";

export interface ModelChoices {
  /** Chat models only: the host catalog also lists image and video models. */
  readonly catalog: CatalogModel[];
  /** Effort levels by `provider/model`. Empty until the server answers. */
  readonly efforts: Map<string, string[]>;
  /** Changes whenever the choices do: put it in a memo's version. */
  readonly version: string;
}

export function readModelChoices(
  Server: ServerService,
  Models: ModelsService,
  catalogVersion: number,
): ModelChoices {
  const resource = Server.Resource("/api/model", catalogVersion);
  const providers = Server.Resource("/api/provider", catalogVersion);
  const providerNames = new Map<string, string>();
  for (const row of getArray(providers.json, "data") ?? []) {
    const id = getString(row, "id");
    const name = getString(row, "name");
    if (id && name) providerNames.set(id, name);
  }
  const serverModels: CatalogModel[] = [];
  const efforts = new Map<string, string[]>();
  const notChat = new Set<string>();
  for (const row of getArray(resource.json, "data") ?? []) {
    const providerId = getString(row, "providerID");
    const modelId = getString(row, "id");
    if (!providerId || !modelId) continue;
    const ref = `${providerId}/${modelId}`;
    const type = getString(row, "type");
    if (type && type !== "chat") notChat.add(ref);
    else if (getBool(row, "enabled") !== false) {
      serverModels.push({
        providerId,
        modelId,
        name: getString(row, "name") ?? "",
        providerName: providerNames.get(providerId),
      });
    }
    const levels: string[] = [];
    for (const variant of getArray(row, "variants") ?? []) {
      const id = getString(variant, "id");
      if (id) levels.push(id);
    }
    efforts.set(ref, levels);
  }
  return {
    catalog: mergeCatalog(
      Models.List().filter((entry) => !notChat.has(`${entry.providerId}/${entry.modelId}`)),
      serverModels,
    ),
    efforts,
    version: `${catalogVersion}:${resource.status}:${resource.generation}:${providers.status}:${providers.generation}`,
  };
}

export interface ModelFieldSpec {
  readonly key: string;
  readonly label: string;
  readonly editor: Editor;
  readonly placeholder: string;
}

/** Provider, model and effort dropdowns over the editor that holds the `provider/model#effort` text. */
export function renderModelField(
  view: View,
  app: ProjectsApp,
  choices: ModelChoices,
  spec: ModelFieldSpec,
): UiNode {
  const { I18n } = app.services;
  const { key, editor } = spec;
  if (choices.catalog.length === 0) {
    return ui.col({ key, w: "full", gap: 4 }, [
      ui.text(spec.label, LABEL_FIELD),
      ui.field({ key: `${key}-text`, editor, placeholder: spec.placeholder, mono: true }),
    ]);
  }
  const current = splitModelRef(editor.Text());
  const efforts = choices.efforts.get(`${current.providerId}/${current.modelId}`) ?? [];
  const apply = (providerId: string, modelId: string, effort: string): void => {
    editor.SetText(joinModelRef(providerId, modelId, effort));
    app.notifyChanged();
  };
  const applyModel = (providerId: string, modelId: string): void =>
    apply(providerId, modelId, keepEffort(current.effort, choices.efforts.get(`${providerId}/${modelId}`)));

  return ui.col({ key, w: "full", gap: 4 }, [
    ui.text(spec.label, LABEL_FIELD),
    ui.row({ w: "full", align: "center", gap: 6 }, [
      ui.select({
        key: `${key}-provider`,
        w: 170,
        label: t(I18n, "modelField.providerLabel", { label: spec.label }),
        value: current.providerId,
        options: providerOptions(choices.catalog, current.providerId, t(I18n, "modelField.default"), I18n),
        onChange: view.Handler((ev) => {
          const providerId = String(ev.value ?? "");
          if (providerId === current.providerId) return;
          const first = modelOptions(choices.catalog, providerId, "")[0];
          if (first) applyModel(providerId, first.value);
          else apply("", "", "");
        }),
      }),
      ...(current.providerId
        ? [
            ui.select({
              key: `${key}-model`,
              grow: 1,
              minW: 0,
              label: t(I18n, "modelField.modelLabel", { label: spec.label }),
              value: current.modelId,
              options: modelOptions(choices.catalog, current.providerId, current.modelId, I18n),
              onChange: view.Handler((ev) => {
                const modelId = String(ev.value ?? "");
                if (modelId && modelId !== current.modelId) applyModel(current.providerId, modelId);
              }),
            }),
          ]
        : []),
      ...(current.providerId && (efforts.length > 0 || current.effort)
        ? [
            ui.select({
              key: `${key}-effort`,
              w: 150,
              label: t(I18n, "modelField.effortLabel", { label: spec.label }),
              help: t(I18n, "modelField.effortHelp"),
              value: current.effort,
              options: effortOptions(efforts, current.effort, I18n),
              onChange: view.Handler((ev) =>
                apply(current.providerId, current.modelId, String(ev.value ?? "")),
              ),
            }),
          ]
        : []),
    ]),
  ]);
}
