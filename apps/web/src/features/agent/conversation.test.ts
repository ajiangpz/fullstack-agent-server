import { describe, expect, it } from 'vitest';
import {
  createAiTaskPayload,
  sortConversationMessages,
  mergeConversationPages,
} from './conversation';
import type { ConversationMessage } from './types';

const baseMessage: Omit<ConversationMessage, 'id' | 'sequence' | 'role'> = {
  taskId: 'task-1',
  content: 'hello',
  createdAt: '2026-09-18T00:00:00.000Z',
};

describe('conversation helpers', () => {
  it('sorts persisted messages by sequence without mutating the input', () => {
    const messages: ConversationMessage[] = [
      {
        ...baseMessage,
        id: 'assistant',
        role: 'ASSISTANT',
        sequence: 2,
      },
      {
        ...baseMessage,
        id: 'user',
        role: 'USER',
        sequence: 1,
      },
    ];

    expect(
      sortConversationMessages(messages).map((message) => message.sequence),
    ).toEqual([1, 2]);
    expect(messages.map((message) => message.sequence)).toEqual([2, 1]);
  });

  it('builds the required conversation-aware AI task payload', () => {
    expect(createAiTaskPayload('conv-1', 'hello')).toEqual({
      conversationId: 'conv-1',
      prompt: 'hello',
    });
  });
});

it('merges latest and older pages without duplicate IDs or stale task state', () => {
  const row = (sequence: number): ConversationMessage => ({
    ...baseMessage,
    id: String(sequence),
    role: 'USER',
    sequence,
  });
  const conversation = { id: 'conv', busy: true, createdAt: '', updatedAt: '' };
  const newest = {
    conversation,
    activeTaskId: 'task-new',
    messages: [row(3), row(4)],
    pagination: { hasMore: true, nextCursor: 3 },
  };
  const older = {
    ...newest,
    conversation: { ...conversation, busy: false },
    activeTaskId: null,
    messages: [row(1), row(2), row(3)],
    pagination: { hasMore: false, nextCursor: null },
  };
  const result = mergeConversationPages([newest, older]);
  expect(result?.messages.map((row) => row.sequence)).toEqual([1, 2, 3, 4]);
  expect(result?.activeTaskId).toBe('task-new');
  expect(result?.conversation.busy).toBe(true);
  expect(mergeConversationPages([])).toBeUndefined();
});
