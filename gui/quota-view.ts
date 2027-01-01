import ui from "@opencode/ui";
import { LABEL_MUTED, TEXT_FAINT, TEXT_HINT } from "./constants";
import { formatTokens, renderEmptyState } from "./format";
import {
  USAGE_RANGES,
  balanceLevel,
  describeForecast,
  forecastWindow,
  formatBalance,
  formatLeft,
  formatSpan,
  formatUsageCost,
  freeLimitLines,
  ringWindows,
  usageRangeOf,
  usageSinceNote,
  usageWindowFor,
  windowTitle,
  worstLevel,
  type QuotaForecast,
  type QuotaLevel,
  type QuotaProviderView,
  type UsageRowView,
} from "./quota-model";
import type { QuotaController, QuotaState } from "./quota-state";
import { t, localeId, type Translator, addLocalized } from "./i18n.ts";

const RING_SIZE = 18;
const RING_RADII = [7.5, 4];
const RING_WIDTH = 2;
const NAMES_MIN_WIDTH = 900;

const LEVEL_COLOR: Record<QuotaLevel, SemanticToken> = {
  ok: "status-success",
  warn: "status-warning",
  danger: "status-danger",
};

const LEVEL_TONE: Record<QuotaLevel, "success" | "warning" | "danger"> = {
  ok: "success",
  warn: "warning",
  danger: "danger",
};

const ERROR_KEYS: Record<string, string> = {
  credential_expired: "quota.error.credential_expired",
  missing_credential: "quota.error.missing_credential",
  credential_unreadable: "quota.error.credential_unreadable",
  cli_not_found: "quota.error.cli_not_found",
  rate_limited: "quota.error.rate_limited",
};

export interface QuotaUiDeps {
  readonly I18n: I18nService;
  readonly controller: QuotaController;
  readonly signal: { Version(): number };
  readonly Sessions: SessionsService;
  readonly Layout: LayoutService;
  readonly Dialog: DialogService;
}

function ringShapes(forecasts: readonly QuotaForecast[]): CanvasOp[] {
  const center = [RING_SIZE / 2, RING_SIZE / 2];
  const shapes: CanvasOp[] = [];
  forecasts.forEach((forecast, index) => {
    const radius = RING_RADII[index];
    if (radius === undefined) return;
    const color = LEVEL_COLOR[forecast.level];
    shapes.push({ kind: "circle", center, radius, stroke: "surface-4", strokeWidth: RING_WIDTH });
    if (forecast.left >= 99.5) {
      shapes.push({ kind: "circle", center, radius, stroke: color, strokeWidth: RING_WIDTH });
    } else if (forecast.left > 0) {
      const startAngle = -Math.PI / 2;
      shapes.push({
        kind: "arc",
        center,
        radius,
        startAngle,
        endAngle: startAngle + (Math.PI * 2 * forecast.left) / 100,
        stroke: color,
        strokeWidth: RING_WIDTH,
        cap: "round",
      });
    }
  });
  return shapes;
}

function renderDial(provider: QuotaProviderView, now: number, showName: boolean, translator: Translator): UiNode {
  const rings = ringWindows(provider);
  const forecasts = rings.map((window) => forecastWindow(window, now, provider.fetchedAt));
  const parts: string[] = rings.map((window, index) => {
    const forecast = forecasts[index];
    return forecast
      ? t(translator, "quota.leftLine", { title: windowTitle(provider, window, translator), left: formatLeft(forecast.left, translator), forecast: describeForecast(forecast, now, translator) })
      : "";
  });
  let text = "—";
  let level: QuotaLevel = "ok";
  if (forecasts.length > 0) {
    text = formatLeft(Math.min(...forecasts.map((forecast) => forecast.left)), translator);
    level = worstLevel(forecasts.map((forecast) => forecast.level));
  } else if (provider.balanceAmount !== null) {
    text = formatBalance(provider.balanceAmount, provider.balanceCurrency, translator);
    level = balanceLevel(provider.balanceAmount);
    parts.push(t(translator, "quota.balanceLine", { value: text }));
  } else {
    parts.push(t(translator, "quota.noDataLine"));
  }
  const help = `${provider.name}\n${parts.join("\n")}`;

  return ui.row({ key: `quota-dial-${provider.id}`, align: "center", gap: 4, shrink: false, help, label: help }, [
    ...(showName ? [ui.text(provider.name, { size: 11, color: "text-faint", noWrap: true })] : []),
    ...(forecasts.length > 0
      ? [ui.canvas({ w: RING_SIZE, h: RING_SIZE, shrink: false, shapes: ringShapes(forecasts) })]
      : []),
    ui.text(text, {
      size: 11,
      weight: "medium",
      color: level === "ok" ? "text-muted" : LEVEL_COLOR[level],
      noWrap: true,
      tabular: true,
    }),
  ]);
}

function renderProviderCard(provider: QuotaProviderView, now: number, translator: Translator): UiNode {
  const notes: string[] = [];
  if (!provider.available) {
    notes.push(ERROR_KEYS[provider.errorCode ?? ""] ? t(translator, ERROR_KEYS[provider.errorCode ?? ""] ?? "quota.error.unreadable") : t(translator, "quota.error.unreadable"));
  }
  if (provider.stale && provider.fetchedAt !== null) notes.push(t(translator, "quota.dataAgo", { span: formatSpan(now - provider.fetchedAt, translator) }));
  if (!provider.official) notes.push(t(translator, "quota.nonOfficial"));

  return ui.frame(
    {
      key: `quota-card-${provider.id}`,
      direction: "col",
      w: "full",
      px: 12,
      py: 10,
      gap: 10,
      radius: 8,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
    },
    [
      ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
        ui.text(provider.name, { size: 13, weight: "medium", color: "text-strong" }),
        ...(provider.balanceAmount !== null
          ? [
              ui.text(formatBalance(provider.balanceAmount, provider.balanceCurrency, translator), {
                size: 13,
                weight: "medium",
                tabular: true,
                color: LEVEL_COLOR[balanceLevel(provider.balanceAmount)],
              }),
            ]
          : []),
      ]),
      ...provider.windows.map((window) => {
        const forecast = forecastWindow(window, now, provider.fetchedAt);
        return ui.col({ key: `quota-${provider.id}-${window.id}`, w: "full", gap: 4 }, [
          ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
            ui.text(windowTitle(provider, window, translator), { size: 12, color: "text-base" }),
            ui.text(t(translator, "quota.left", { left: formatLeft(forecast.left, translator) }), {
              size: 12,
              tabular: true,
              noWrap: true,
              color: forecast.level === "ok" ? "text-muted" : LEVEL_COLOR[forecast.level],
            }),
          ]),
          ui.progressBar({ w: "full", height: 5, value: forecast.left, tone: LEVEL_TONE[forecast.level] }),
          ui.text(describeForecast(forecast, now), { ...TEXT_HINT, wrap: true }),
        ]);
      }),
      ...(notes.length > 0 ? [ui.text(notes.join(" · "), { ...TEXT_FAINT, wrap: true })] : []),
    ],
  );
}

function quotaKey(state: QuotaState, version: number): string {
  return `${version}:${state.refreshing ? 1 : 0}:${state.readAt ?? 0}:${state.usageRange}:${state.usage.loading ? 1 : 0}:${state.usage.readAt ?? 0}`;
}

function renderUsageList(title: string, rows: readonly UsageRowView[], emptyText: string, translator: Translator): UiNode[] {
  return [
    ui.text(title, { size: 11, weight: "semibold", color: "text-muted" }),
    ...(rows.length === 0
      ? [ui.text(emptyText, { ...TEXT_FAINT, wrap: true })]
      : rows.map((row) =>
          ui.col({ key: `usage-${title}-${row.id}`, w: "full", gap: 1 }, [
            ui.row({ w: "full", align: "center", gap: 8 }, [
              ui.text(row.label, { size: 12, color: "text-base", noWrap: true, truncate: true, grow: 1, shrink: true, minW: 0 }),
              ui.text(t(translator, "settings.tok", { value: formatTokens(row.totalTokens, translator) }), {
                size: 11,
                color: "text-muted",
                tabular: true,
                noWrap: true,
                shrink: false,
              }),
            ]),
            ui.text(formatUsageCost(row.chargedUsd, row.equivalentUsd, translator), { ...TEXT_FAINT, tabular: true, wrap: true }),
          ]),
        )),
  ];
}

function renderSpendSection(view: View, deps: QuotaUiDeps, state: QuotaState, now: number): UiNode {
  const { I18n } = deps;
  const usage = state.usage;
  const data = usage.data;
  const status = usage.loading
    ? t(I18n, "quota.updatingSpend")
    : data !== null && usage.readAt !== null
      ? t(I18n, "quota.spendUpdatedAgo", { span: formatSpan(now - usage.readAt, I18n) })
      : null;
  const children: UiNode[] = [
    ui.divider(),
    ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
      ui.text(t(I18n, "quota.spend"), { size: 13, weight: "medium", color: "text-strong" }),
      ...(status !== null ? [ui.text(status, { ...TEXT_FAINT, noWrap: true, shrink: false })] : []),
    ]),
  ];

  if (data === null) {
    if (usage.loading) {
      children.push(ui.text(t(I18n, "quota.loadingSpend"), TEXT_HINT));
    } else if (usage.error !== null) {
      children.push(ui.text(usage.error, { size: 11, color: "status-danger", wrap: true }));
      children.push(
        ui.button({
          text: t(I18n, "quota.retry"),
          icon: "refresh",
          size: "small",
          variant: "outline",
          onPress: view.Handler(() => deps.controller.requestUsage(true)),
        }),
      );
    } else {
      children.push(ui.text(t(I18n, "quota.noSpendData"), TEXT_HINT));
    }
    return ui.col({ w: "full", gap: 10 }, children);
  }

  if (usage.error !== null) {
    children.push(ui.text(usage.error, { size: 11, color: "status-danger", wrap: true }));
  }
  children.push(
    ui.segmented({
      key: "quota-usage-range",
      value: state.usageRange,
      showLabels: true,
      items: USAGE_RANGES.map((range) => ({ id: range.id, label: t(I18n, `quota.range.${range.id}`) })),
      onChange: view.Handler((event) => deps.controller.setUsageRange(usageRangeOf(event.value))),
    }),
  );

  const window = usageWindowFor(data, state.usageRange);
  const activeFreeLimits = data.freeLimits.filter((limit) => limit.until > now);
  for (const line of freeLimitLines(data.freeLimits, now, I18n)) {
    children.push(
      ui.text(line, {
        size: 11,
        weight: "medium",
        color: activeFreeLimits.length > 0 ? "status-danger" : "text-muted",
        wrap: true,
      }),
    );
  }
  children.push(
    ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
      ui.text(t(I18n, "quota.periodTotal"), { size: 12, weight: "medium", color: "text-base" }),
      ui.text(t(I18n, "settings.tok", { value: formatTokens(window.totals.totalTokens, I18n) }), {
        size: 12,
        weight: "medium",
        color: "text-strong",
        tabular: true,
        noWrap: true,
      }),
    ]),
    ui.text(formatUsageCost(window.totals.chargedUsd, window.totals.equivalentUsd, I18n), {
      size: 12,
      color: "text-muted",
      tabular: true,
      wrap: true,
    }),
  );
  children.push(...renderUsageList(t(I18n, "quota.byModel"), window.models, t(I18n, "quota.noModelConsumption"), I18n));
  children.push(...renderUsageList(t(I18n, "quota.byThread"), window.threads, t(I18n, "quota.noThreadConsumption"), I18n));
  children.push(ui.text(usageSinceNote(data, I18n), { ...TEXT_HINT, wrap: true }));
  children.push(
    ui.text(t(I18n, "quota.catalogNote"), { ...TEXT_FAINT, wrap: true }),
  );
  return ui.col({ w: "full", gap: 10 }, children);
}

function renderQuotaBody(view: View, deps: QuotaUiDeps): UiNode {
  const { I18n } = deps;
  const state = deps.controller.state();
  const now = Date.now();
  const subscriptionNodes: UiNode[] = [];
  if (!state.configured) {
    subscriptionNodes.push(
      renderEmptyState({
        icon: "window-analytics",
        title: t(I18n, "quota.unconfiguredTitle"),
        body: t(I18n, "quota.unconfiguredBody"),
        actionLabel: t(I18n, "quota.checkAgain"),
        actionIcon: "refresh",
        onAction: view.Handler(() => {
          deps.controller.refresh(true);
          deps.controller.requestUsage(true);
        }),
      }),
    );
  } else {
    const status = state.refreshing
      ? t(I18n, "quota.updating")
      : (state.error ?? (state.readAt === null ? t(I18n, "quota.noData") : t(I18n, "quota.readAgo", { span: formatSpan(now - state.readAt, I18n) })));
    subscriptionNodes.push(
      ui.row({ w: "full", align: "center", justify: "between", gap: 8 }, [
        ui.text(status, LABEL_MUTED),
        ui.iconButton({
          icon: "refresh",
          size: "small",
          variant: "ghost",
          label: t(I18n, "quota.refreshQuotas"),
          help: t(I18n, "quota.refreshQuotas"),
          disabled: state.refreshing,
          onPress: view.Handler(() => {
            deps.controller.refresh(true);
            deps.controller.requestUsage(true);
          }),
        }),
      ]),
      ...state.providers.map((provider) => renderProviderCard(provider, now, I18n)),
      ui.text(t(I18n, "quota.redNote"), { ...TEXT_HINT, wrap: true }),
    );
  }
  return ui.col({ w: "full", gap: 10 }, [...subscriptionNodes, renderSpendSection(view, deps, state, now)]);
}

export function registerQuotaUi(ctx: WindowContext, deps: QuotaUiDeps): void {
  const { I18n, controller, signal, Sessions, Layout, Dialog } = deps;

  // Panels belong to a session, so Home shows the same content in a dialog.
  const openQuota = (): void => {
    if (Sessions.Routed()) {
      const panelState = Layout.PanelState("quota");
      const open = panelState === "visible" || panelState === "selected";
      Layout.TogglePanel("quota");
      controller.setUsagePanelOpen(!open);
      return;
    }
    controller.setUsageDialogOpen(true);
    Dialog.Open("quota");
  };

  ctx.AddSlot({
    id: "quota-rings",
    at: "titlebar.end",
    order: 5,
    render: (view, props) => {
      const version = signal.Version();
      const state = controller.state();
      if (!state.configured || state.providers.length === 0) return null;
      const showName = props.width === undefined || props.width >= NAMES_MIN_WIDTH;
      return view.Memo("quota-rings", `${quotaKey(state, version)}:${showName ? 1 : 0}:${localeId(I18n)}`, () => {
        const now = Date.now();
        return ui.row(
          {
            align: "center",
            gap: 10,
            px: 8,
            py: 2,
            radius: 6,
            shrink: false,
            hover: "surface-hover",
            press: "surface-press",
            cursor: "pointer",
            label: t(I18n, "quota.openQuotas"),
            onPress: view.Handler(openQuota),
          },
          state.providers.map((provider) => renderDial(provider, now, showName, I18n)),
        );
      });
    },
  });

  ctx.AddPanel({
    id: "quota",
    title: t(I18n, "quota.title"),
    tabTitle: () => t(I18n, "quota.title"),
    description: t(I18n, "quota.description"),
    icon: "window-analytics",
    width: 380,
    enabled: true,
    onFocus: () => {
      // Spend data is requested only while the Cuotas panel is open.
      controller.setUsagePanelOpen(true);
    },
    onClose: () => {
      controller.setUsagePanelOpen(false);
    },
    render: (view) => {
      controller.usageDrawn("panel");
      const version = signal.Version();
      return view.Memo("quota-panel", `${quotaKey(controller.state(), version)}:${localeId(I18n)}`, () =>
        ui.col({ w: "full", h: "full", scrollY: true, px: 12, py: 12 }, [renderQuotaBody(view, deps)]),
      );
    },
  });

  addLocalized(I18n.Changed, () => ctx.AddDialog({
    id: "quota",
    title: t(I18n, "quota.title"),
    onDismiss: () => {
      controller.setUsageDialogOpen(false);
    },
    render: (view) => {
      controller.usageDrawn("dialog");
      const version = signal.Version();
      return view.Memo("quota-dialog", `${quotaKey(controller.state(), version)}:${localeId(I18n)}`, () =>
        ui.col({ w: "full" }, [
          ui.dialogHeader({ title: t(I18n, "quota.title") }),
          ui.col({ w: "full", px: 16, pb: 16 }, [renderQuotaBody(view, deps)]),
        ]),
      );
    },
  }));

  addLocalized(I18n.Changed, () => ctx.AddCommand({ id: "quota", title: t(I18n, "quota.command"), run: openQuota }));
}
