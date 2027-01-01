import ui from "@opencode/ui";
import { t } from "./i18n.ts";
import type {
  ProjectSnapshot,
  ProjectsApp,
  SetupRecommendation,
  SuggestedThread,
} from "./types";

const setupSelected = new Map<string, Set<number>>();

function defaultSelectedIndices(recommendations: readonly SetupRecommendation[]): Set<number> {
  return new Set(
    recommendations
      .map((rec, index) => ({ rec, index }))
      .filter(({ rec }) => rec.enabled !== false)
      .map(({ index }) => index),
  );
}

function ensureSelection(
  projectID: string,
  recommendations: readonly SetupRecommendation[],
): Set<number> {
  const existing = setupSelected.get(projectID);
  if (existing) return existing;
  const seeded = defaultSelectedIndices(recommendations);
  setupSelected.set(projectID, seeded);
  return seeded;
}

export function selectedSetupIndices(
  projectID: string,
  recommendations: readonly SetupRecommendation[],
): number[] {
  const selected = ensureSelection(projectID, recommendations);
  return recommendations.map((_, index) => index).filter((index) => selected.has(index));
}

export function isSetupSelected(
  projectID: string,
  index: number,
  recommendations: readonly SetupRecommendation[],
): boolean {
  return ensureSelection(projectID, recommendations).has(index);
}

export function toggleSetupSelected(
  projectID: string,
  index: number,
  recommendations: readonly SetupRecommendation[],
  checked: boolean,
): void {
  const selected = ensureSelection(projectID, recommendations);
  if (checked) selected.add(index);
  else selected.delete(index);
}

export function clearSetupSelection(projectID: string): void {
  setupSelected.delete(projectID);
}

function truncate(text: string, maxLen = 120): string {
  const trimmed = text.trim().replace(/\s+/g, " ");
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

function renderSetupCard(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  recommendations: readonly SetupRecommendation[],
): UiNode {
  const { I18n } = app.services;
  const projectID = snap.project.id;
  const busy = app.isSetupBusy(projectID);
  const selectedCount = selectedSetupIndices(projectID, recommendations).length;

  return ui.col({ key: "setup-recommendations", w: "full", gap: 6 }, [
    ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
      ui.row({ align: "center", gap: 5, grow: 1, shrink: true, minW: 0 }, [
        ui.icon("settings-gear", { size: 12, color: "icon-weak", shrink: false }),
        ui.text(t(I18n, "sugg.setupRecommendations"), {
          size: 11,
          weight: "semibold",
          color: "text-muted",
        }),
      ]),
      ui.iconButton({
        icon: "close",
        size: "small",
        variant: "ghost",
        label: t(I18n, "sugg.dismissRecs"),
        help: t(I18n, "sugg.dismissRecs"),
        disabled: busy,
        onPress: view.Handler(() => app.dismissSetupRecommendations(projectID)),
      }),
    ]),
    ui.col({ w: "full", gap: 4 }, [
      ...recommendations.map((rec, index) => {
        const checked = isSetupSelected(projectID, index, recommendations);
        return ui.checkbox({
          key: `setup-rec-${index}`,
          text: rec.label || rec.kind,
          description: rec.value,
          checked,
          disabled: busy,
          onChange: view.Handler((ev) => {
            toggleSetupSelected(projectID, index, recommendations, Boolean(ev.checked));
            app.notifyChanged();
          }),
        });
      }),
    ]),
    ui.row({ w: "full", justify: "end", gap: 6 }, [
      ui.button({
        text: busy ? t(I18n, "sugg.applying") : t(I18n, "sugg.updateConfig", { count: selectedCount }),
        size: "small",
        variant: "primary",
        disabled: busy || selectedCount === 0,
        onPress: view.Handler(() => app.applySetupRecommendations(projectID)),
      }),
    ]),
  ]);
}

function renderSuggestionRow(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  suggestion: SuggestedThread,
): UiNode {
  const { I18n } = app.services;
  const projectID = snap.project.id;
  const key = `${projectID}:${suggestion.id}`;
  const busy = app.getSuggestionBusyKey() === key;
  const allBusy = app.isSuggestionsBusy(projectID);
  const metaParts: string[] = [];
  if (suggestion.tier) metaParts.push(`tier: ${suggestion.tier}`);
  if (suggestion.isolate) metaParts.push("isolate");
  if (suggestion.model) metaParts.push(suggestion.model);

  return ui.frame(
    {
      key: `suggestion-${suggestion.id}`,
      direction: "col",
      w: "full",
      px: 10,
      py: 8,
      gap: 5,
      radius: 6,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
    },
    [
      ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
        ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
          ui.text(suggestion.title, {
            size: 12,
            weight: "medium",
            color: "text-strong",
            noWrap: true,
            truncate: true,
          }),
          ...(suggestion.reason
            ? [
                ui.text(suggestion.reason, {
                  size: 11,
                  color: "text-weak",
                  wrap: true,
                }),
              ]
            : []),
          ...(suggestion.prompt
            ? [
                ui.text(truncate(suggestion.prompt), {
                  size: 11,
                  color: "text-weaker",
                  noWrap: true,
                  truncate: true,
                }),
              ]
            : []),
          ...(metaParts.length > 0
            ? [
                ui.text(metaParts.join(" · "), {
                  size: 10,
                  color: "text-weaker",
                  mono: true,
                  noWrap: true,
                  truncate: true,
                }),
              ]
            : []),
        ]),
        ui.iconButton({
          key: `dismiss-${suggestion.id}`,
          icon: "close",
          size: "small",
          variant: "ghost",
          label: t(I18n, "sugg.dismissSuggestion", { title: suggestion.title }),
          help: t(I18n, "sugg.dismissSuggestionHelp"),
          disabled: busy || allBusy,
          onPress: view.Handler(() => app.dismissSuggestedThread(projectID, suggestion.id)),
        }),
      ]),
      ui.row({ w: "full", justify: "end", gap: 6 }, [
        ui.button({
          text: busy ? t(I18n, "sugg.starting") : t(I18n, "sugg.start"),
          size: "small",
          variant: "primary",
          disabled: busy || allBusy,
          onPress: view.Handler(() => app.startSuggestedThread(projectID, suggestion.id)),
        }),
      ]),
    ],
  );
}

function renderSuggestionsCard(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
  suggestions: readonly SuggestedThread[],
): UiNode {
  const { I18n } = app.services;
  const projectID = snap.project.id;
  const allBusy = app.isSuggestionsBusy(projectID);

  return ui.col({ key: "suggested-threads", w: "full", gap: 6 }, [
    ui.row({ w: "full", align: "center", justify: "between", gap: 6 }, [
      ui.row({ align: "center", gap: 5, grow: 1, shrink: true, minW: 0 }, [
        ui.icon("checklist", { size: 12, color: "icon-weak", shrink: false }),
        ui.text(t(I18n, "sugg.suggestedCount", { count: suggestions.length }), {
          size: 11,
          weight: "semibold",
          color: "text-muted",
        }),
      ]),
      ui.row({ align: "center", gap: 4, shrink: false }, [
        ui.button({
          text: allBusy ? t(I18n, "sugg.starting") : t(I18n, "sugg.startAll"),
          size: "small",
          variant: "outline",
          disabled: allBusy,
          onPress: view.Handler(() => app.startAllSuggestedThreads(projectID)),
        }),
        ui.iconButton({
          icon: "close",
          size: "small",
          variant: "ghost",
          label: t(I18n, "sugg.dismissSuggestions"),
          help: t(I18n, "sugg.dismissAllSuggestions"),
          disabled: allBusy,
          onPress: view.Handler(() => app.dismissAllSuggestedThreads(projectID)),
        }),
      ]),
    ]),
    ...suggestions.map((suggestion) => renderSuggestionRow(view, app, snap, suggestion)),
  ]);
}

export function renderSuggestionsSection(
  view: View,
  app: ProjectsApp,
  snap: ProjectSnapshot,
): UiNode | null {
  const suggestions = snap.project.suggestedThreads ?? [];
  const recommendations = snap.project.setupRecommendations ?? [];
  if (suggestions.length === 0 && recommendations.length === 0) return null;

  return ui.col(
    { key: "suggestions-section", w: "full", gap: 10, pb: 6 },
    [
      ...(recommendations.length > 0
        ? [renderSetupCard(view, app, snap, recommendations)]
        : []),
      ...(suggestions.length > 0
        ? [renderSuggestionsCard(view, app, snap, suggestions)]
        : []),
    ],
  );
}
