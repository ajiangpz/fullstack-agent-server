import type { AiTask, AiTaskStreamEvent, AiTaskStatus } from './types';

export type AiTaskStreamStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'fallback';

export function taskRefetchInterval(
  taskId: string | null,
  status: AiTaskStatus | undefined,
  streamStatus: AiTaskStreamStatus,
): number | false {
  if (!taskId || status === 'COMPLETED' || status === 'FAILED') return false;
  // Redis Pub/Sub may miss events while the HTTP stream still sends heartbeats.
  // The durable task endpoint periodically reconciles even a connected stream.
  return streamStatus === 'connected' ? 5_000 : 1_000;
}

interface StreamSessionOptions {
  taskId: string;
  readTask: () => AiTask | undefined;
  subscribeTask: (listener: () => void) => () => void;
  open: (handlers: {
    signal: AbortSignal;
    onOpen: () => void;
    onEvent: (event: AiTaskStreamEvent) => void;
  }) => Promise<void>;
  onEvent: (event: AiTaskStreamEvent) => void;
  onStatus: (status: AiTaskStreamStatus) => void;
}

/** One task-scoped SSE session. Durable terminal state wins over transport state. */
export function startTaskStreamSession(
  options: StreamSessionOptions,
): () => void {
  const controller = new AbortController();
  let disposed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const subscription: { unsubscribe?: () => void } = {};

  const stop = () => {
    if (disposed) return;
    disposed = true;
    if (retryTimer !== null) clearTimeout(retryTimer);
    subscription.unsubscribe?.();
    controller.abort();
  };

  const stopIfTerminal = () => {
    if (disposed) return true;
    const task = options.readTask();
    if (
      task?.id === options.taskId &&
      (task.status === 'COMPLETED' || task.status === 'FAILED')
    ) {
      stop();
      options.onStatus('idle');
      return true;
    }
    return false;
  };

  const connect = async () => {
    if (stopIfTerminal()) return;
    options.onStatus('connecting');
    try {
      await options.open({
        signal: controller.signal,
        onOpen: () => {
          if (!disposed) options.onStatus('connected');
        },
        onEvent: (event) => {
          if (disposed || event.taskId !== options.taskId) return;
          options.onEvent(event);
          stopIfTerminal();
        },
      });
    } catch {
      // GET reconciliation continues during transport failures.
    }
    if (stopIfTerminal()) return;
    options.onStatus('fallback');
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, 3_000);
  };

  // Subscribe before opening: an initial query or periodic GET may settle the
  // task at any moment, independently of whether SSE emits a terminal event.
  subscription.unsubscribe = options.subscribeTask(stopIfTerminal);
  if (disposed) subscription.unsubscribe();
  else void connect();
  return stop;
}
