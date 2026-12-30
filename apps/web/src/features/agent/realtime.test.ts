import { afterEach, describe, expect, it, vi } from 'vitest';
import { startTaskStreamSession, taskRefetchInterval } from './realtime';
import { mergeAiTaskSnapshot, reduceAiTaskStreamEvent } from './stream';
import type { AiTask, AiTaskStreamEvent } from './types';

const processing: AiTask = {
  id: 'task-1',
  prompt: 'Synthetic fixture',
  status: 'PROCESSING',
  result: null,
  errorMessage: null,
  attempts: 1,
  retryCount: 0,
  startedAt: '2026-12-26T01:00:00.000Z',
  completedAt: null,
  createdAt: '2026-12-26T01:00:00.000Z',
  updatedAt: '2026-12-26T01:00:00.000Z',
  steps: [],
};

const completed: AiTask = {
  ...processing,
  status: 'COMPLETED',
  result: JSON.stringify({ answer: 'Complete answer', keyPoints: [] }),
  completedAt: '2026-12-26T01:00:06.000Z',
  updatedAt: '2026-12-26T01:00:06.000Z',
};

const event = (
  type: AiTaskStreamEvent['type'],
  data: unknown,
  taskId = processing.id,
): AiTaskStreamEvent => ({
  taskId,
  type,
  data,
  emittedAt: '2026-12-26T01:00:01.000Z',
});

function fixture() {
  let current: AiTask | undefined = processing;
  const listeners = new Set<() => void>();
  const status = vi.fn();
  const accepted = vi.fn();
  const open = vi.fn<
    Parameters<typeof startTaskStreamSession>[0]['open']
  >();
  const publishSnapshot = (value: AiTask) => {
    current = mergeAiTaskSnapshot(current, value);
    for (const listener of listeners) listener();
  };
  const start = () =>
    startTaskStreamSession({
      taskId: processing.id,
      readTask: () => current,
      subscribeTask: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      open,
      onStatus: status,
      onEvent: (value) => {
        accepted(value);
        current = reduceAiTaskStreamEvent(current, value);
        for (const listener of listeners) listener();
      },
    });
  return {
    current: () => current,
    listeners,
    accepted,
    status,
    open,
    start,
    publishSnapshot,
  };
}

afterEach(() => vi.useRealTimers());

describe('durable task reconciliation', () => {
  it('polls a connected stream and stops only for terminal or missing task', () => {
    expect(taskRefetchInterval('task-1', 'PROCESSING', 'connected')).toBe(5_000);
    expect(taskRefetchInterval('task-1', 'PENDING', 'fallback')).toBe(1_000);
    expect(taskRefetchInterval('task-1', undefined, 'connecting')).toBe(1_000);
    expect(taskRefetchInterval('task-1', 'COMPLETED', 'connected')).toBe(false);
    expect(taskRefetchInterval('task-1', 'FAILED', 'fallback')).toBe(false);
    expect(taskRefetchInterval(null, undefined, 'idle')).toBe(false);
  });

  it('recovers a terminal snapshot while SSE remains open and ignores late events', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.open.mockImplementation(({ onOpen, onEvent, signal }) => {
      onOpen();
      onEvent(event('answer.delta', { delta: 'Complete ' }));
      // Simulates a lost Redis terminal notification with an HTTP connection
      // that is still alive (no EOF, no error).
      return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    });
    const dispose = f.start();
    expect(f.status.mock.lastCall).toEqual(['connected']);

    const handlers = f.open.mock.calls[0][0];
    expect(handlers.signal.aborted).toBe(false);
    f.publishSnapshot(completed);
    expect(f.current()).toEqual(completed);
    expect(handlers.signal.aborted).toBe(true);
    expect(f.status.mock.lastCall).toEqual(['idle']);
    expect(f.listeners.size).toBe(0);

    // A buffered or stale delivery cannot corrupt the authoritative result.
    handlers.onEvent(event('answer.delta', { delta: 'duplicate' }));
    handlers.onEvent(event('task.updated', { status: 'PROCESSING' }));
    f.publishSnapshot(processing);
    expect(f.current()).toEqual(completed);
    expect(f.accepted).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.open).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('retries after EOF, uses only the same task, and stops retrying once GET settles', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.open.mockImplementation(({ onOpen }) => {
      onOpen();
      return Promise.resolve();
    });
    const dispose = f.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.status.mock.lastCall).toEqual(['fallback']);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(f.open).toHaveBeenCalledTimes(2);
    const handlers = f.open.mock.calls[1][0];
    handlers.onEvent(event('answer.delta', { delta: 'wrong' }, 'task-other'));
    expect(f.accepted).not.toHaveBeenCalled();

    f.publishSnapshot(completed);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(f.open).toHaveBeenCalledTimes(2);
    expect(f.listeners.size).toBe(0);
    dispose();
  });

  it('closes SSE for a committed terminal event and cancels all work on disposal', () => {
    const f = fixture();
    f.open.mockImplementation(({ onOpen }) => {
      onOpen();
      return new Promise<void>(() => {});
    });
    const dispose = f.start();
    const handlers = f.open.mock.calls[0][0];
    handlers.onEvent(event('task.completed', completed));
    expect(handlers.signal.aborted).toBe(true);
    expect(f.current()?.status).toBe('COMPLETED');
    expect(f.listeners.size).toBe(0);
    dispose();
  });

  it('never opens a stream for an already completed task', () => {
    const f = fixture();
    f.publishSnapshot(completed);
    const dispose = f.start();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.listeners.size).toBe(0);
    expect(f.status.mock.lastCall).toEqual(['idle']);
    dispose();
  });

  it('cleans up when subscription synchronously reports terminal state', () => {
    const unsubscribe = vi.fn();
    const open = vi.fn<Parameters<typeof startTaskStreamSession>[0]['open']>();
    const dispose = startTaskStreamSession({
      taskId: processing.id,
      readTask: () => completed,
      subscribeTask: (listener) => {
        listener();
        return unsubscribe;
      },
      open,
      onStatus: vi.fn(),
      onEvent: vi.fn(),
    });
    expect(open).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('ignores callbacks from an obsolete stream after task switches/unmount', () => {
    const f = fixture();
    f.open.mockImplementation(() => new Promise<void>(() => {}));
    const dispose = f.start();
    const handlers = f.open.mock.calls[0][0];
    dispose();
    handlers.onOpen();
    handlers.onEvent(event('answer.delta', { delta: 'old task' }));
    expect(f.accepted).not.toHaveBeenCalled();
    expect(handlers.signal.aborted).toBe(true);
    expect(f.listeners.size).toBe(0);
  });
});
