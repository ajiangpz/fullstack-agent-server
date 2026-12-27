import { useEffect, useState } from 'react';
import {
  replaceEqualDeep,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { createAiTask, getAiTask, listAiTasks } from './api';
import { streamAiTaskEvents } from './events-api';
import { isTerminalTaskStatus, parseAiTaskResult } from './result';
import {
  startTaskStreamSession,
  taskRefetchInterval,
  type AiTaskStreamStatus,
} from './realtime';
import {
  extractAnswerDelta,
  mergeAiTaskSnapshot,
  reduceAiTaskStreamEvent,
} from './stream';
import type { AiTask, AiTaskQuery } from './types';

export type { AiTaskStreamStatus } from './realtime';

export function useCreateAiTask() {
  return useMutation({ mutationFn: createAiTask });
}

export function useAiTasks(query: AiTaskQuery) {
  return useQuery({
    queryKey: ['ai-tasks', query],
    queryFn: () => listAiTasks(query),
    refetchInterval: (result) => {
      const items = result.state.data?.items;
      return items?.some(
        (task) => task.status === 'PENDING' || task.status === 'PROCESSING',
      )
        ? 2_000
        : false;
    },
  });
}

export function useAiTask(
  taskId: string | null,
  streamStatus: AiTaskStreamStatus = 'idle',
) {
  return useQuery({
    queryKey: ['ai-task', taskId],
    queryFn: () => getAiTask(taskId as string),
    enabled: Boolean(taskId),
    refetchInterval: (query) =>
      taskRefetchInterval(taskId, query.state.data?.status, streamStatus),
    // A GET started before an SSE terminal event can resolve afterwards.
    structuralSharing: (previous, next) =>
      replaceEqualDeep(
        previous,
        mergeAiTaskSnapshot(previous as AiTask | undefined, next as AiTask),
      ),
  });
}

export function useAiTaskRealtime(
  taskId: string | null,
  conversationId: string | null = null,
) {
  const queryClient = useQueryClient();
  const { status: streamStatus, streamedAnswer } = useAiTaskStream(taskId);
  const taskQuery = useAiTask(taskId, streamStatus);
  const status = taskQuery.data?.status;

  useEffect(() => {
    if (
      !conversationId ||
      !status ||
      !isTerminalTaskStatus(status)
    ) {
      return;
    }

    void queryClient.invalidateQueries({
      queryKey: ['conversation', conversationId],
    });
  }, [conversationId, queryClient, status, taskId]);

  const finalAnswer =
    status === 'COMPLETED'
      ? parseAiTaskResult(taskQuery.data?.result ?? null)?.answer
      : undefined;

  // If streaming missed any deltas, the committed result is authoritative.
  return {
    ...taskQuery,
    streamStatus,
    streamedAnswer: finalAnswer ?? streamedAnswer,
  };
}

interface AiTaskStreamState {
  status: AiTaskStreamStatus;
  streamedAnswer: string;
}

function useAiTaskStream(taskId: string | null): AiTaskStreamState {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AiTaskStreamStatus>(
    taskId ? 'connecting' : 'idle',
  );
  const [streamedAnswer, setStreamedAnswer] = useState('');

  useEffect(() => {
    setStreamedAnswer('');

    if (!taskId) {
      setStatus('idle');
      return;
    }

    return startTaskStreamSession({
      taskId,
      readTask: () => queryClient.getQueryData<AiTask>(['ai-task', taskId]),
      subscribeTask: (listener) =>
        queryClient.getQueryCache().subscribe(() => listener()),
      open: (handlers) => streamAiTaskEvents(taskId, handlers),
      onStatus: setStatus,
      onEvent: (event) => {
        const delta = extractAnswerDelta(event);
        if (delta) setStreamedAnswer((current) => current + delta);
        queryClient.setQueryData<AiTask>(
          ['ai-task', taskId],
          (current) => reduceAiTaskStreamEvent(current, event),
        );
      },
    });
  }, [queryClient, taskId]);

  return { status, streamedAnswer };
}
