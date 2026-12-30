/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { DelayedError, type Job } from 'bullmq';
import { ConversationContextService } from '../conversations/conversation-context.service';
import { PrismaService } from '../prisma/prisma.service';
import { AgentService } from './agent.service';
import { AI_TASK_JOB } from './ai-task.constants';
import { AiTaskProcessor } from './ai-task.processor';
import { AgentStepService } from './agent-step.service';
import { LeaseLostError, TaskLeaseService } from './task-lease.service';

describe('AiTaskProcessor', () => {
  const prisma = {
    aiTask: { findFirstOrThrow: jest.fn(), findUnique: jest.fn() },
  };
  const agent = { run: jest.fn() };
  const agentSteps = { failTask: jest.fn() };
  const leases = { acquire: jest.fn(), heartbeat: jest.fn() };
  const conversationContext = { buildForTask: jest.fn() };
  let processor: AiTaskProcessor;

  const createJob = (attemptsMade = 0) =>
    ({
      name: AI_TASK_JOB,
      data: { taskId: 'task-1' },
      attemptsMade,
      opts: { attempts: 3 },
      moveToDelayed: jest.fn().mockResolvedValue(undefined),
    }) as Omit<Job<{ taskId: string }, void, string>, 'moveToDelayed'> & {
      moveToDelayed: jest.Mock;
    };

  beforeEach(() => {
    jest.clearAllMocks();
    processor = new AiTaskProcessor(
      prisma as unknown as PrismaService,
      agent as unknown as AgentService,
      agentSteps as unknown as AgentStepService,
      leases as unknown as TaskLeaseService,
      conversationContext as unknown as ConversationContextService,
    );
  });

  it('loads trusted conversation history and delegates execution to AgentService', async () => {
    const owner = {
      id: 7,
      username: 'user',
      email: 'user@example.com',
      role: 'USER',
    };
    leases.acquire.mockResolvedValue({ taskId: 'task-1', token: 'token-1' });
    prisma.aiTask.findFirstOrThrow.mockResolvedValue({ owner });
    conversationContext.buildForTask.mockResolvedValue([
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'first answer' },
      { role: 'user', content: 'follow up' },
    ]);

    await processor.process(createJob());

    expect(conversationContext.buildForTask).toHaveBeenCalledWith('task-1');
    expect(agent.run).toHaveBeenCalledWith(
      [
        {
          role: 'system',
          content:
            'You are a network device troubleshooting agent. Use tools when required.',
        },
        { role: 'user', content: 'first question' },
        { role: 'assistant', content: 'first answer' },
        { role: 'user', content: 'follow up' },
      ],
      expect.objectContaining({
        taskId: 'task-1',
        user: owner,
        leaseToken: 'token-1',
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('acknowledges an already-completed task without running again', async () => {
    leases.acquire.mockResolvedValue(null);
    prisma.aiTask.findUnique.mockResolvedValue({ status: 'COMPLETED' });
    await processor.process(createJob());
    expect(agent.run).not.toHaveBeenCalled();
    expect(conversationContext.buildForTask).not.toHaveBeenCalled();
  });

  it('defers stalled redelivery until the DB lease expires, then executes once', async () => {
    const expiresAt = new Date(Date.now() + 120_000);
    const job = createJob();
    leases.acquire
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ taskId: 'task-1', token: 'new-lease' });
    prisma.aiTask.findUnique.mockResolvedValue({
      status: 'PROCESSING',
      leaseExpiresAt: expiresAt,
    });
    await expect(processor.process(job, 'bull-lock')).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(job.moveToDelayed).toHaveBeenCalledWith(
      expiresAt.getTime() + 100,
      'bull-lock',
    );
    expect(agent.run).not.toHaveBeenCalled();
    expect(agentSteps.failTask).not.toHaveBeenCalled();

    // Simulate queue redelivery after the durable lease expires.
    prisma.aiTask.findFirstOrThrow.mockResolvedValue({ owner: { id: 7 } });
    conversationContext.buildForTask.mockResolvedValue([]);
    agent.run.mockResolvedValue(undefined);
    await processor.process(job, 'bull-lock-2');
    expect(agent.run).toHaveBeenCalledTimes(1);
    expect(agent.run).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({
        leaseToken: 'new-lease',
      }),
    );
  });

  it('defers an aborted stale worker while a durable task is unfinished', async () => {
    leases.acquire.mockResolvedValue({ taskId: 'task-1', token: 'old-lease' });
    prisma.aiTask.findFirstOrThrow.mockResolvedValue({ owner: { id: 7 } });
    conversationContext.buildForTask.mockResolvedValue([]);
    agent.run.mockRejectedValue(new LeaseLostError());
    prisma.aiTask.findUnique.mockResolvedValue({
      status: 'PENDING',
      leaseExpiresAt: null,
    });
    const job = createJob();
    await expect(processor.process(job, 'bull-lock')).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(job.moveToDelayed).toHaveBeenCalledWith(
      expect.any(Number),
      'bull-lock',
    );
    expect(agentSteps.failTask).not.toHaveBeenCalled();
  });

  it('does not consume normal retries if a stale worker discovers a terminal task', async () => {
    leases.acquire.mockResolvedValue({ taskId: 'task-1', token: 'old-lease' });
    prisma.aiTask.findFirstOrThrow.mockResolvedValue({ owner: { id: 7 } });
    conversationContext.buildForTask.mockResolvedValue([]);
    agent.run.mockRejectedValue(new LeaseLostError());
    prisma.aiTask.findUnique.mockResolvedValue({ status: 'FAILED' });
    const job = createJob();
    await processor.process(job, 'bull-lock');
    expect(job.moveToDelayed).not.toHaveBeenCalled();
    expect(agentSteps.failTask).not.toHaveBeenCalled();
  });

  it('marks final task failure and rethrows agent errors', async () => {
    leases.acquire.mockResolvedValue({ taskId: 'task-1', token: 'token-1' });
    prisma.aiTask.findFirstOrThrow.mockResolvedValue({
      owner: { id: 7, username: 'user', email: 'u@example.com', role: 'USER' },
    });
    conversationContext.buildForTask.mockResolvedValue([
      { role: 'user', content: 'device?' },
    ]);
    agent.run.mockRejectedValue(new Error('down'));
    agentSteps.failTask.mockResolvedValue(true);

    await expect(processor.process(createJob(2))).rejects.toThrow('down');
    expect(agentSteps.failTask).toHaveBeenCalledWith(
      { taskId: 'task-1', token: 'token-1' },
      'down',
      true,
    );
  });
});
