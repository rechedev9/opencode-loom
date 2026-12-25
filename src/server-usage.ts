import { redactSensitiveText } from "./security.ts";
import type { ThreadStatus, TokenCostSummary } from "./types.ts";

export interface ThreadUsageInput {
  readonly threadID: string;
  readonly title: string;
  readonly model?: string | null;
  readonly usage?: TokenCostSummary;
}

export interface ThreadUsageRow {
  readonly threadID: string;
  readonly title: string;
  readonly model: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
}

export interface ProjectUsageBreakdown {
  readonly projectID: string;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalCostUsd: number;
  readonly coordinator: TokenCostSummary;
  readonly threads: ThreadUsageRow[];
}

function safeMetric(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return value;
}

function toExactSummary(summary: TokenCostSummary | undefined): TokenCostSummary {
  return {
    inputTokens: safeMetric(summary?.inputTokens),
    outputTokens: safeMetric(summary?.outputTokens),
    costUsd: safeMetric(summary?.costUsd),
  };
}

export function aggregateProjectUsage(input: {
  readonly projectID: string;
  readonly coordinator: TokenCostSummary;
  readonly threads: readonly ThreadUsageInput[];
}): ProjectUsageBreakdown {
  const coordinator = toExactSummary(input.coordinator);
  let totalInputTokens = coordinator.inputTokens;
  let totalOutputTokens = coordinator.outputTokens;
  let totalCostUsd = coordinator.costUsd;

  const threads: ThreadUsageRow[] = input.threads.map((item) => {
    const usage = toExactSummary(item.usage);
    totalInputTokens += usage.inputTokens;
    totalOutputTokens += usage.outputTokens;
    totalCostUsd += usage.costUsd;
    return {
      threadID: item.threadID,
      title: item.title,
      model: item.model ?? null,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsd: usage.costUsd,
    };
  });

  return {
    projectID: input.projectID,
    totalInputTokens,
    totalOutputTokens,
    totalCostUsd,
    coordinator,
    threads,
  };
}

export interface QueuedThreadNotification {
  readonly projectID: string;
  readonly coordinatorSessionID: string;
  readonly threadID: string;
  readonly threadTitle: string;
  readonly status: ThreadStatus;
  readonly headline: string;
  readonly details?: string;
  readonly branch?: string;
  readonly prUrl?: string;
  readonly otherThreadID?: string;
  readonly queuedAt?: number;
}

export interface FlushedNotificationBatch {
  readonly projectID: string;
  readonly coordinatorSessionID: string;
  readonly items: readonly QueuedThreadNotification[];
  readonly description: string;
  readonly text: string;
}

export interface ThreadNotificationBatcherOptions {
  readonly windowMs?: number;
  readonly maxBatchSize?: number;
  readonly now?: () => number;
  readonly onFlush: (batch: FlushedNotificationBatch) => Promise<void> | void;
  readonly shouldDeliver?: (
    notification: QueuedThreadNotification,
  ) => Promise<boolean> | boolean;
  readonly onError?: (error: unknown, batch: FlushedNotificationBatch) => void;
}

interface PendingProjectBucket {
  coordinatorSessionID: string;
  readonly byThreadID: Map<string, QueuedThreadNotification>;
  timer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_BATCH_WINDOW_MS = 1500;
const DEFAULT_MAX_BATCH_SIZE = 25;
const MAX_BATCH_DETAIL_CHARS = 400;

function formatSingleNotificationText(item: QueuedThreadNotification): string {
  const safeHeadline = redactSensitiveText(item.headline);
  const safeDetails = item.details !== undefined ? redactSensitiveText(item.details) : undefined;
  const lines = [
    `↩ Thread update: "${item.threadTitle}" (${item.threadID})`,
    `Status: ${item.status}`,
    safeHeadline,
  ];
  if (item.branch) lines.push(`Branch: ${item.branch}`);
  if (item.prUrl) lines.push(`PR: ${item.prUrl}`);
  if (safeDetails) lines.push("", safeDetails);
  return lines.join("\n");
}

function summarizeBatchDetails(details: string | undefined): string | undefined {
  if (!details) return undefined;
  const singleLine = redactSensitiveText(details).replace(/\s+/g, " ").trim();
  if (!singleLine) return undefined;
  if (singleLine.length <= MAX_BATCH_DETAIL_CHARS) return singleLine;
  return `${singleLine.slice(0, MAX_BATCH_DETAIL_CHARS - 3)}...`;
}

export function formatBatchedCoordinatorNotification(
  projectID: string,
  coordinatorSessionID: string,
  items: readonly QueuedThreadNotification[],
): FlushedNotificationBatch {
  if (items.length === 1) {
    const first = items[0];
    if (first) {
      return {
        projectID,
        coordinatorSessionID,
        items,
        description: `↩ ${first.threadTitle}`,
        text: formatSingleNotificationText(first),
      };
    }
  }

  const lines: string[] = [`↩ Thread updates (${items.length}):`];
  for (const item of items) {
    const safeHeadline = redactSensitiveText(item.headline).replace(/\s+/g, " ").trim();
    const parts = [`- "${item.threadTitle}" (${item.threadID}) [${item.status}]: ${safeHeadline}`];
    if (item.branch) parts.push(`Branch: ${item.branch}`);
    if (item.prUrl) parts.push(`PR: ${item.prUrl}`);
    lines.push(parts.join(" | "));
    const summary = summarizeBatchDetails(item.details);
    if (summary) {
      lines.push(`  ${summary}`);
    }
  }

  return {
    projectID,
    coordinatorSessionID,
    items,
    description: `↩ ${items.length} thread updates`,
    text: lines.join("\n"),
  };
}

export class ThreadNotificationBatcher {
  readonly #windowMs: number;
  readonly #maxBatchSize: number;
  readonly #now: () => number;
  readonly #onFlush: (batch: FlushedNotificationBatch) => Promise<void> | void;
  readonly #shouldDeliver?: (
    notification: QueuedThreadNotification,
  ) => Promise<boolean> | boolean;
  readonly #onError?: (error: unknown, batch: FlushedNotificationBatch) => void;
  readonly #buckets = new Map<string, PendingProjectBucket>();
  readonly #inFlight = new Set<Promise<void>>();
  #disposed = false;

  constructor(options: ThreadNotificationBatcherOptions) {
    this.#windowMs =
      options.windowMs !== undefined && Number.isFinite(options.windowMs) && options.windowMs >= 0
        ? Math.floor(options.windowMs)
        : DEFAULT_BATCH_WINDOW_MS;
    this.#maxBatchSize =
      options.maxBatchSize !== undefined &&
      Number.isFinite(options.maxBatchSize) &&
      options.maxBatchSize >= 1
        ? Math.floor(options.maxBatchSize)
        : DEFAULT_MAX_BATCH_SIZE;
    this.#now = options.now ?? (() => Date.now());
    this.#onFlush = options.onFlush;
    this.#shouldDeliver = options.shouldDeliver;
    this.#onError = options.onError;
  }

  enqueue(notification: QueuedThreadNotification): void {
    if (this.#disposed) return;

    let bucket = this.#buckets.get(notification.projectID);
    if (!bucket) {
      bucket = {
        coordinatorSessionID: notification.coordinatorSessionID,
        byThreadID: new Map(),
      };
      this.#buckets.set(notification.projectID, bucket);
    } else {
      bucket.coordinatorSessionID = notification.coordinatorSessionID;
    }

    const existing = bucket.byThreadID.get(notification.threadID);
    const merged: QueuedThreadNotification = {
      ...notification,
      branch: notification.branch ?? existing?.branch,
      prUrl: notification.prUrl ?? existing?.prUrl,
      queuedAt: notification.queuedAt ?? existing?.queuedAt ?? this.#now(),
    };
    bucket.byThreadID.set(notification.threadID, merged);

    if (bucket.byThreadID.size >= this.#maxBatchSize) {
      if (bucket.timer !== undefined) {
        clearTimeout(bucket.timer);
        bucket.timer = undefined;
      }
      void this.flushProject(notification.projectID);
      return;
    }

    if (bucket.timer === undefined) {
      const timer = setTimeout(() => {
        void this.flushProject(notification.projectID);
      }, this.#windowMs);
      timer.unref?.();
      bucket.timer = timer;
    }
  }

  pendingCount(projectID?: string): number {
    if (projectID !== undefined) {
      return this.#buckets.get(projectID)?.byThreadID.size ?? 0;
    }
    let total = 0;
    for (const bucket of this.#buckets.values()) {
      total += bucket.byThreadID.size;
    }
    return total;
  }

  async flushProject(projectID: string): Promise<boolean> {
    const bucket = this.#buckets.get(projectID);
    if (!bucket) return false;
    if (bucket.timer !== undefined) {
      clearTimeout(bucket.timer);
      bucket.timer = undefined;
    }
    this.#buckets.delete(projectID);

    const items: QueuedThreadNotification[] = [];
    for (const candidate of bucket.byThreadID.values()) {
      if (this.#shouldDeliver !== undefined) {
        const deliverable = await this.#shouldDeliver(candidate);
        if (!deliverable) continue;
      }
      items.push(candidate);
    }
    if (items.length === 0) return false;

    const batch = formatBatchedCoordinatorNotification(
      projectID,
      bucket.coordinatorSessionID,
      items,
    );

    const task = (async () => {
      try {
        await this.#onFlush(batch);
      } catch (error) {
        this.#onError?.(error, batch);
      }
    })();

    this.#inFlight.add(task);
    try {
      await task;
    } finally {
      this.#inFlight.delete(task);
    }
    return true;
  }

  async flushAll(): Promise<number> {
    const projectIDs = [...this.#buckets.keys()];
    const results = await Promise.all(projectIDs.map((id) => this.flushProject(id)));
    if (this.#inFlight.size > 0) {
      await Promise.allSettled([...this.#inFlight]);
    }
    return results.filter(Boolean).length;
  }

  clear(): void {
    for (const bucket of this.#buckets.values()) {
      if (bucket.timer !== undefined) {
        clearTimeout(bucket.timer);
      }
    }
    this.#buckets.clear();
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    this.clear();
    if (this.#inFlight.size > 0) {
      await Promise.allSettled([...this.#inFlight]);
    }
  }
}
