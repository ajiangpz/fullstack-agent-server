import { apiRequest } from '@/lib/api-client';
import type {
  ConversationMessagesPage,
  CreateConversationResponse,
} from './types';

export function createConversation() {
  return apiRequest<CreateConversationResponse>('/conversations', {
    method: 'POST',
  });
}

export function getConversationMessages(
  id: string,
  before: number | null = null,
) {
  const query = new URLSearchParams({ limit: '20' });
  if (before !== null) query.set('before', String(before));
  return apiRequest<ConversationMessagesPage>(
    `/conversations/${encodeURIComponent(id)}/messages?${query}`,
  );
}
