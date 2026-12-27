import { describe, expect, it } from 'vitest';
import { consumeSseBuffer, parseAiTaskStreamEvent } from './sse';

describe('SSE parser', () => {
  it('keeps an incomplete frame for the next network chunk', () => {
    const first = consumeSseBuffer(
      'event: step.created\ndata: {"taskId":"task-1"',
    );

    expect(first.frames).toEqual([]);
    expect(first.rest).toBe(
      'event: step.created\ndata: {"taskId":"task-1"',
    );

    const second = consumeSseBuffer(
      `${first.rest},"type":"step.created","data":{"id":"step-1"},"emittedAt":"now"}\n\n`,
    );

    expect(second.rest).toBe('');
    expect(second.frames).toEqual([
      {
        event: 'step.created',
        data: '{"taskId":"task-1","type":"step.created","data":{"id":"step-1"},"emittedAt":"now"}',
      },
    ]);
  });

  it('supports CRLF frames, comments and multiline data', () => {
    const result = consumeSseBuffer(
      ': heartbeat\r\nevent: task.updated\r\ndata: {"taskId":"task-1",\r\ndata: "type":"task.updated","data":{},"emittedAt":"now"}\r\n\r\n',
    );

    expect(result.frames).toEqual([
      {
        event: 'task.updated',
        data: '{"taskId":"task-1",\n"type":"task.updated","data":{},"emittedAt":"now"}',
      },
    ]);
  });

  it('rejects malformed task event payloads', () => {
    expect(
      parseAiTaskStreamEvent({
        event: 'task.updated',
        data: '{"type":"task.updated"}',
      }),
    ).toBeNull();
  });

  it('accepts answer.delta task events', () => {
    expect(
      parseAiTaskStreamEvent({
        event: 'answer.delta',
        data: '{"taskId":"task-1","type":"answer.delta","data":{"delta":"he"},"emittedAt":"now"}',
      }),
    ).toEqual({
      taskId: 'task-1',
      type: 'answer.delta',
      data: { delta: 'he' },
      emittedAt: 'now',
    });
  });
});

describe('SSE chunk-boundary regression', () => {
  it('preserves the same events for every possible split of a CRLF stream', () => {
    const wire=': heartbeat\r\nevent: answer.delta\r\ndata: {"taskId":"test","type":"answer.delta","data":{"delta":"你好🌏"},"emittedAt":"now"}\r\n\r\nevent: task.updated\r\ndata: {"taskId":"test","type":"task.updated","data":{},"emittedAt":"later"}\r\n\r\n';
    const expected=consumeSseBuffer(wire);
    for(let index=0;index<=wire.length;index++){
      const a=consumeSseBuffer(wire.slice(0,index));
      const b=consumeSseBuffer(a.rest+wire.slice(index));
      expect([...a.frames,...b.frames]).toEqual(expected.frames);
      expect(b.rest).toEqual(expected.rest);
    }
  });
  it('does not emit a partially received frame prematurely', () => {
    const result=consumeSseBuffer('event: answer.delta\ndata: {"taskId":"test","type":"answer.delta"');
    expect(result.frames).toEqual([]);
    expect(result.rest).toContain('answer.delta');
  });
});
