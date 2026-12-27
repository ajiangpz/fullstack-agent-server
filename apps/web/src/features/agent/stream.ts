import type {
  AgentStep,
  AiTask,
  AiTaskStatus,
  AiTaskStreamEvent,
} from './types';

const taskStatuses: readonly AiTaskStatus[] = [
  'PENDING',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
];

export function extractAnswerDelta(event: AiTaskStreamEvent): string | null {
  if (
    event.type !== 'answer.delta' ||
    typeof event.data !== 'object' ||
    event.data === null
  ) {
    return null;
  }

  const delta = (event.data as { delta?: unknown }).delta;
  return typeof delta === 'string' && delta.length > 0 ? delta : null;
}

export function reduceAiTaskStreamEvent(
  current: AiTask | undefined,
  event: AiTaskStreamEvent,
): AiTask | undefined {
  if (event.type === 'snapshot') {
    return isAiTask(event.data) && event.data.id === event.taskId
      ? mergeAiTaskSnapshot(current, event.data)
      : current;
  }

  if (!current || current.id !== event.taskId) return current;
  if (isTerminal(current.status)) return current;

  if (event.type === 'step.created' || event.type === 'step.updated') {
    const step = event.data;
    if (!isAgentStep(step) || step.taskId !== current.id) return current;
    const previous = current.steps.find((item) => item.id === step.id);
    if (previous && preferCachedStep(previous, step)) return current;

    const steps = current.steps.filter((item) => item.id !== step.id);
    steps.push(step);
    steps.sort((left, right) => left.sequence - right.sequence);
    return { ...current, steps };
  }

  return applyTaskPatch(current, event.data);
}

function isTerminal(status: AiTaskStatus): boolean {
  return status === 'COMPLETED' || status === 'FAILED';
}

function preferCachedStep(current: AgentStep, next: AgentStep): boolean {
  return (
    current.updatedAt > next.updatedAt ||
    (current.status !== 'RUNNING' && next.status === 'RUNNING')
  );
}

/**
 * Merge a durable GET/SSE snapshot with realtime state from the same task.
 * A pending GET must not roll back a terminal event or a newer step patch.
 */
export function mergeAiTaskSnapshot(
  current: AiTask | undefined,
  next: AiTask,
): AiTask {
  if (!current || current.id !== next.id) return next;
  if (isTerminal(current.status) && !isTerminal(next.status)) return current;

  const latestTask =
    isTerminal(next.status) || next.updatedAt >= current.updatedAt
      ? next
      : current;
  const steps = new Map(next.steps.map((step) => [step.id, step]));
  for (const step of current.steps) {
    const incoming = steps.get(step.id);
    if (!incoming || preferCachedStep(step, incoming)) {
      steps.set(step.id, step);
    }
  }

  return {
    ...latestTask,
    steps: [...steps.values()].sort(
      (left, right) => left.sequence - right.sequence,
    ),
  };
}

function applyTaskPatch(current: AiTask, value: unknown): AiTask {
  if (typeof value !== 'object' || value === null) return current;
  const patch = value as Record<string, unknown>;
  if (
    typeof patch.updatedAt === 'string' &&
    patch.updatedAt < current.updatedAt
  ) {
    return current;
  }
  const next = { ...current };

  if (typeof patch.status === 'string' && isTaskStatus(patch.status)) {
    next.status = patch.status;
  }
  if (typeof patch.result === 'string' || patch.result === null) {
    next.result = patch.result;
  }
  if (
    typeof patch.errorMessage === 'string' ||
    patch.errorMessage === null
  ) {
    next.errorMessage = patch.errorMessage;
  }
  if (typeof patch.attempts === 'number') next.attempts = patch.attempts;
  if (typeof patch.retryCount === 'number') next.retryCount = patch.retryCount;
  if (typeof patch.startedAt === 'string' || patch.startedAt === null) {
    next.startedAt = patch.startedAt;
  }
  if (typeof patch.completedAt === 'string' || patch.completedAt === null) {
    next.completedAt = patch.completedAt;
  }
  if (typeof patch.updatedAt === 'string') next.updatedAt = patch.updatedAt;

  return next;
}

function isAiTask(value: unknown): value is AiTask {
  if (typeof value !== 'object' || value === null) return false;
  const task = value as Partial<AiTask>;

  return (
    typeof task.id === 'string' &&
    typeof task.prompt === 'string' &&
    typeof task.status === 'string' &&
    isTaskStatus(task.status) &&
    Array.isArray(task.steps)
  );
}

function isTaskStatus(value: string): value is AiTaskStatus {
  return taskStatuses.some((status) => status === value);
}

function isAgentStep(value: unknown): value is AgentStep {
  if (typeof value !== 'object' || value === null) return false;
  const step = value as Partial<AgentStep>;

  return (
    typeof step.id === 'string' &&
    typeof step.taskId === 'string' &&
    typeof step.type === 'string' &&
    typeof step.status === 'string' &&
    typeof step.sequence === 'number'
  );
}
