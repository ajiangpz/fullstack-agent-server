import { useMutation, useInfiniteQuery } from '@tanstack/react-query';
import {
  createConversation,
  getConversationMessages,
} from './conversation-api';
import { mergeConversationPages } from './conversation';

export function useCreateConversation() {
  return useMutation({ mutationFn: createConversation });
}

export function useConversation(id: string | null) {
  const query = useInfiniteQuery({
    queryKey: ['conversation', id],
    queryFn: ({ pageParam }) =>
      getConversationMessages(id as string, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (lastPage) => lastPage.pagination.nextCursor ?? undefined,
    enabled: Boolean(id),
  });
  return { ...query, data: mergeConversationPages(query.data?.pages ?? []) };
}
