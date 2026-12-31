import type {
  ConversationMessage,
  ConversationMessagesPage,
  CreateAiTaskInput,
} from './types';

export function sortConversationMessages(
  messages: ConversationMessage[],
): ConversationMessage[] {
  return [...messages].sort((left, right) => left.sequence - right.sequence);
}

export function createAiTaskPayload(
  conversationId: string,
  prompt: string,
): CreateAiTaskInput {
  return { conversationId, prompt };
}

// The first page is the newest and supplies current task state. Older pages
// must never overwrite it; merge by stable ID and render chronologically.
export function mergeConversationPages(pages: ConversationMessagesPage[]) {
  if (!pages.length) return undefined;
  const messages = new Map<string, ConversationMessage>();
  for (const page of [...pages].reverse()) {
    for (const message of page.messages) messages.set(message.id, message);
  }
  return {
    ...pages[0],
    messages: sortConversationMessages([...messages.values()]),
  };
}
