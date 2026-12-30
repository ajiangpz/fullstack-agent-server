/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import {
  AgentStepType,
  ConversationMessageRole,
} from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { AiTaskEventBus } from './ai-task-event-bus';
import { AgentStepService } from './agent-step.service';
import { LeaseLostError } from './task-lease.service';

describe('AgentStepService', () => {
  const tx = {
    $queryRaw: jest.fn(),
    agentStep: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    aiTask: {
      findFirst: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      findUnique: jest.fn(),
    },
    conversationMessage: {
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    conversation: {
      update: jest.fn(),
    },
  };
  const prisma = {
    $transaction: jest.fn((callback) => callback(tx)),
  };
  const events = { publish: jest.fn().mockResolvedValue(true) };
  const ownership = { taskId: 'task-1', leaseToken: 'token-1' };
  let service: AgentStepService;

  beforeEach(() => {
    jest.clearAllMocks();
    tx.$queryRaw.mockResolvedValue([{ id: 'task-1' }]);
    events.publish.mockResolvedValue(true);
    service = new AgentStepService(
      prisma as unknown as PrismaService,
      events as unknown as AiTaskEventBus,
    );
  });

  it('creates the next step only while the lease token is owned', async () => {
    tx.agentStep.findFirst.mockResolvedValue({ sequence: 2 });
    tx.agentStep.create.mockResolvedValue({ id: 'step-3' });
    await service.createRunning(ownership, AgentStepType.MODEL_CALL);
    expect(tx.$queryRaw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining('FOR UPDATE')]),
      'task-1',
      'token-1',
    );
    expect(tx.agentStep.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ taskId: 'task-1', sequence: 3 }),
    });
    expect(events.publish).toHaveBeenCalledWith('task-1', 'step.created', {
      id: 'step-3',
    });
  });

  it('stops writes after ownership is lost', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    await expect(
      service.createRunning(ownership, AgentStepType.MODEL_CALL),
    ).rejects.toBeInstanceOf(LeaseLostError);
    expect(tx.agentStep.create).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('writes the assistant message and releases the conversation on completion', async () => {
    tx.agentStep.update.mockResolvedValue({
      id: 'step-1',
      status: 'COMPLETED',
    });
    tx.aiTask.update.mockResolvedValue({
      id: 'task-1',
      conversationId: 'conv-1',
      status: 'COMPLETED',
      result: '{"answer":"offline","keyPoints":[]}',
    });
    tx.conversationMessage.findFirst.mockResolvedValue({ sequence: 1 });
    tx.conversationMessage.create.mockResolvedValue({});
    tx.conversation.update.mockResolvedValue({});

    await service.completeTask(
      'step-1',
      ownership,
      '{"answer":"offline","keyPoints":[]}',
    );

    expect(tx.conversationMessage.create).toHaveBeenCalledWith({
      data: {
        conversationId: 'conv-1',
        taskId: 'task-1',
        role: ConversationMessageRole.ASSISTANT,
        content: 'offline',
        sequence: 2,
      },
    });
    expect(tx.conversation.update).toHaveBeenCalledWith({
      where: { id: 'conv-1' },
      data: { busy: false },
    });
    expect(events.publish).toHaveBeenCalledWith(
      'task-1',
      'task.completed',
      expect.objectContaining({
        id: 'task-1',
        status: 'COMPLETED',
      }),
    );
  });

  it('releases the conversation on final task failure', async () => {
    tx.aiTask.updateMany.mockResolvedValue({ count: 1 });
    tx.aiTask.findUnique.mockResolvedValue({
      id: 'task-1',
      conversationId: 'conv-1',
      status: 'FAILED',
      retryCount: 3,
    });
    tx.conversation.update.mockResolvedValue({});

    await expect(
      service.failTask(
        { taskId: 'task-1', token: 'token-1' },
        'provider down',
        true,
      ),
    ).resolves.toBe(true);

    expect(tx.conversation.update).toHaveBeenCalledWith({
      where: { id: 'conv-1' },
      data: { busy: false },
    });
    expect(events.publish).toHaveBeenCalledWith(
      'task-1',
      'task.failed',
      expect.objectContaining({ status: 'FAILED' }),
    );
  });

  it('keeps the conversation busy for a retryable failure', async () => {
    tx.aiTask.updateMany.mockResolvedValue({ count: 1 });
    tx.aiTask.findUnique.mockResolvedValue({
      id: 'task-1',
      conversationId: 'conv-1',
      status: 'PENDING',
      retryCount: 1,
    });

    await expect(
      service.failTask(
        { taskId: 'task-1', token: 'token-1' },
        'temporary provider error',
        false,
      ),
    ).resolves.toBe(true);

    expect(tx.conversation.update).not.toHaveBeenCalled();
    expect(events.publish).toHaveBeenCalledWith(
      'task-1',
      'task.updated',
      expect.objectContaining({ status: 'PENDING' }),
    );
  });
});
