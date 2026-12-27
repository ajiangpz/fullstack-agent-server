import { describe, expect, it } from 'vitest';
import { extractAnswerDelta, reduceAiTaskStreamEvent } from './stream';
import type { AiTask, AgentStep } from './types';

const task: AiTask = {
  id: 'task-1',
  prompt: 'check devices',
  status: 'PROCESSING',
  result: null,
  errorMessage: null,
  attempts: 1,
  retryCount: 0,
  startedAt: '2026-09-18T06:00:00.000Z',
  completedAt: null,
  createdAt: '2026-09-18T05:59:59.000Z',
  updatedAt: '2026-09-18T06:00:00.000Z',
  steps: [],
};

const step = (id: string, sequence: number, status: AgentStep['status']): AgentStep => ({
  id,
  taskId: 'task-1',
  type: 'MODEL_CALL',
  status,
  sequence,
  input: null,
  output: null,
  errorMessage: null,
  startedAt: '2026-09-18T06:00:00.000Z',
  completedAt: status === 'RUNNING' ? null : '2026-09-18T06:00:01.000Z',
  createdAt: '2026-09-18T06:00:00.000Z',
  updatedAt: '2026-09-18T06:00:00.000Z',
});

describe('reduceAiTaskStreamEvent', () => {
  it('replaces cached data with a snapshot', () => {
    const snapshot = { ...task, status: 'COMPLETED' as const };
    expect(
      reduceAiTaskStreamEvent(undefined, {
        taskId: 'task-1',
        type: 'snapshot',
        data: snapshot,
        emittedAt: 'now',
      }),
    ).toEqual(snapshot);
  });

  it('upserts step updates by id and preserves sequence order', () => {
    const current = { ...task, steps: [step('step-2', 2, 'RUNNING')] };

    const withFirst = reduceAiTaskStreamEvent(current, {
      taskId: 'task-1',
      type: 'step.created',
      data: step('step-1', 1, 'RUNNING'),
      emittedAt: 'now',
    });

    const completed = reduceAiTaskStreamEvent(withFirst, {
      taskId: 'task-1',
      type: 'step.updated',
      data: step('step-2', 2, 'COMPLETED'),
      emittedAt: 'now',
    });

    expect(completed?.steps.map((item) => item.id)).toEqual([
      'step-1',
      'step-2',
    ]);
    expect(completed?.steps[1]?.status).toBe('COMPLETED');
  });

  it('applies task terminal patches without dropping cached steps', () => {
    const current = { ...task, steps: [step('step-1', 1, 'COMPLETED')] };

    const completed = reduceAiTaskStreamEvent(current, {
      taskId: 'task-1',
      type: 'task.completed',
      data: {
        status: 'COMPLETED',
        result: '{"answer":"ok","keyPoints":[]}',
        completedAt: '2026-09-18T06:00:02.000Z',
      },
      emittedAt: 'now',
    });

    expect(completed).toEqual(
      expect.objectContaining({
        status: 'COMPLETED',
        result: '{"answer":"ok","keyPoints":[]}',
        steps: current.steps,
      }),
    );
  });
});


describe('extractAnswerDelta', () => {
  it('returns non-empty answer deltas', () => {
    expect(
      extractAnswerDelta({
        taskId: 'task-1',
        type: 'answer.delta',
        data: { delta: 'he' },
        emittedAt: 'now',
      }),
    ).toBe('he');
  });

  it('ignores empty or malformed answer deltas', () => {
    expect(
      extractAnswerDelta({
        taskId: 'task-1',
        type: 'answer.delta',
        data: { delta: '' },
        emittedAt: 'now',
      }),
    ).toBeNull();
    expect(
      extractAnswerDelta({
        taskId: 'task-1',
        type: 'answer.delta',
        data: { delta: 1 },
        emittedAt: 'now',
      }),
    ).toBeNull();
  });
});

describe('snapshot reconciliation', () => {
  it('does not regress a completed task when an earlier GET or buffered SSE snapshot arrives', () => {
    const completed: AiTask = {
      ...task,
      status: 'COMPLETED',
      result: '{"answer":"final answer","keyPoints":[]}',
      updatedAt: '2026-09-18T06:00:02.000Z',
    };
    expect(
      reduceAiTaskStreamEvent(completed, {
        taskId: task.id,
        type: 'snapshot',
        data: task,
        emittedAt: 'now',
      }),
    ).toBe(completed);
    expect(
      reduceAiTaskStreamEvent(completed, {
        taskId: task.id,
        type: 'task.updated',
        data: { status: 'PROCESSING' },
        emittedAt: 'now',
      }),
    ).toBe(completed);
  });

  it('keeps fresher step updates when a slower GET arrives', () => {
    const oldStep = step('step-1', 1, 'RUNNING');
    const newStep = {
      ...step('step-1', 1, 'COMPLETED'),
      updatedAt: '2026-09-18T06:00:01.000Z',
    };
    const current = { ...task, steps: [newStep] };
    expect(
      reduceAiTaskStreamEvent(current, {
        taskId: task.id,
        type: 'snapshot',
        data: { ...task, steps: [oldStep] },
        emittedAt: 'now',
      })?.steps,
    ).toEqual([newStep]);
  });

  it('rejects a mismatched snapshot ID', () => {
    expect(
      reduceAiTaskStreamEvent(task, {
        taskId: task.id,
        type: 'snapshot',
        data: { ...task, id: 'wrong-task' },
        emittedAt: 'now',
      }),
    ).toBe(task);
  });
});
