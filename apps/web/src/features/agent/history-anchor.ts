interface HistoryAnchor {
  messageId: string;
  offset: number;
}

function messages(viewport: HTMLElement) {
  return Array.from(
    viewport.querySelectorAll<HTMLElement>('[data-conversation-message-id]'),
  );
}

export function captureHistoryAnchor(
  viewport: HTMLElement,
): HistoryAnchor | null {
  const bounds = viewport.getBoundingClientRect();
  const firstVisible = messages(viewport).find((message) => {
    const rect = message.getBoundingClientRect();
    return rect.bottom > bounds.top && rect.top < bounds.bottom;
  });
  const messageId = firstVisible?.dataset.conversationMessageId;
  if (!firstVisible || !messageId) return null;
  return {
    messageId,
    offset: firstVisible.getBoundingClientRect().top - bounds.top,
  };
}

export function restoreHistoryAnchor(
  viewport: HTMLElement,
  anchor: HistoryAnchor,
) {
  const message = messages(viewport).find(
    (item) => item.dataset.conversationMessageId === anchor.messageId,
  );
  if (!message) return;
  // Only movement of the anchor counts, not content appended below it by SSE.
  const currentOffset =
    message.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
  viewport.scrollTop += currentOffset - anchor.offset;
}
