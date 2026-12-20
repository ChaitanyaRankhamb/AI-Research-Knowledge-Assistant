import { performance } from "node:perf_hooks";

export type PerformanceStatus = "success" | "failed";

export interface PerformanceMetric {
  executionId: string;
  nodeName: string;
  durationMs: number;
  status: PerformanceStatus;
  timestamp: string;
  queueWaitMs?: number;
  errorMessage?: string;
}

export interface MeasurePerformanceOptions {
  /** Separate BullMQ queue wait duration; never added to operation durationMs. */
  queueWaitMs?: number;
}

const MAX_TRACKED_EXECUTIONS = 500;
const metricsByExecution = new Map<string, PerformanceMetric[]>();

function resolveExecutionId(executionId?: string): string {
  const trimmed = executionId?.trim();
  return trimmed ? trimmed : "untracked";
}

function recordMetric(executionId: string, metric: PerformanceMetric): void {
  const existing = metricsByExecution.get(executionId);
  if (existing) {
    // Refresh insertion order so active executions stay in cache longer.
    metricsByExecution.delete(executionId);
    existing.push(metric);
    metricsByExecution.set(executionId, existing);
  } else {
    metricsByExecution.set(executionId, [metric]);
  }

  if (metricsByExecution.size > MAX_TRACKED_EXECUTIONS) {
    const oldestKey = metricsByExecution.keys().next().value;
    if (oldestKey !== undefined) {
      metricsByExecution.delete(oldestKey);
    }
  }
}

function logMetric(metric: PerformanceMetric): void {
  const line = `[Performance] ${JSON.stringify(metric)}`;
  if (metric.status === "failed") {
    console.error(line);
  } else {
    console.log(line);
  }
}

/**
 * Measures execution duration of an async operation using node:perf_hooks,
 * records per-execution metrics, emits a structured log, and preserves return/throw behavior.
 */
export async function measurePerformance<T>(
  nodeName: string,
  executionId: string | undefined,
  operation: () => Promise<T>,
  options?: MeasurePerformanceOptions,
): Promise<T> {
  const resolvedExecutionId = resolveExecutionId(executionId);
  const startTime = performance.now();
  let status: PerformanceStatus = "success";
  let errorMessage: string | undefined;

  try {
    return await operation();
  } catch (error: unknown) {
    status = "failed";
    errorMessage = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    const durationMs = Number((performance.now() - startTime).toFixed(2));
    const metric: PerformanceMetric = {
      executionId: resolvedExecutionId,
      nodeName,
      durationMs,
      status,
      timestamp: new Date().toISOString(),
      ...(options?.queueWaitMs !== undefined
        ? { queueWaitMs: Number(options.queueWaitMs.toFixed(2)) }
        : {}),
      ...(errorMessage !== undefined ? { errorMessage } : {}),
    };

    recordMetric(resolvedExecutionId, metric);
    logMetric(metric);
  }
}

/**
 * Returns recorded performance metrics isolated to a single execution ID.
 */
export function getExecutionMetrics(
  executionId: string,
): readonly PerformanceMetric[] {
  const resolvedId = resolveExecutionId(executionId);
  return (metricsByExecution.get(resolvedId) ?? []).map((metric) => ({
    ...metric,
  }));
}

/**
 * Clears stored performance metrics for a given execution ID.
 */
export function clearExecutionMetrics(executionId: string): void {
  metricsByExecution.delete(resolveExecutionId(executionId));
}

/**
 * Logs a structured per-execution breakdown of all recorded node/workflow timings.
 */
export function logExecutionSummary(executionId: string): void {
  const resolvedId = resolveExecutionId(executionId);
  const metrics = metricsByExecution.get(resolvedId);
  if (!metrics || metrics.length === 0) return;

  console.log(
    `[Performance Summary] ${JSON.stringify({
      executionId: resolvedId,
      recordedCount: metrics.length,
      metrics: metrics.map(({ nodeName, durationMs, status, queueWaitMs }) => ({
        nodeName,
        durationMs,
        status,
        ...(queueWaitMs !== undefined ? { queueWaitMs } : {}),
      })),
    })}`,
  );
}
