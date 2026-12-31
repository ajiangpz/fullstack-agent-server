import { describe, expect, it } from 'vitest';
import { captureHistoryAnchor, restoreHistoryAnchor } from './history-anchor';

describe('history anchor', () => {
  it('restores visible message position without counting concurrent SSE growth below it', () => {
    let top = 130;
    const message = {
      dataset: { conversationMessageId: 'm26' },
      getBoundingClientRect: () => ({ top, bottom: top + 50 }),
    };
    const viewport = {
      scrollTop: 40,
      scrollHeight: 800,
      getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
      querySelectorAll: () => [message],
    };
    const anchor = captureHistoryAnchor(viewport as unknown as HTMLElement);
    expect(anchor).toEqual({ messageId: 'm26', offset: 30 });
    // Prepending moves the existing anchor down 200; SSE grows bottom by 100.
    top += 200;
    viewport.scrollHeight += 300;
    restoreHistoryAnchor(viewport as unknown as HTMLElement, anchor!);
    expect(viewport.scrollTop).toBe(240);
  });
});
