/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { PrismaService } from '../prisma/prisma.service';
import { AiTaskEventBus } from './ai-task-event-bus';
import { TaskLeaseService } from './task-lease.service';

describe('TaskLeaseService', () => {
  const prisma = {
    aiTask: { updateMany: jest.fn() },
    agentStep: { updateManyAndReturn: jest.fn() },
    $transaction: jest.fn(),
  };
  const events = { publish: jest.fn().mockResolvedValue(true) };
  let service: TaskLeaseService;

  beforeEach(() => {
    jest.clearAllMocks();
    events.publish.mockResolvedValue(true);
    prisma.$transaction.mockImplementation(
      (callback: (tx: typeof prisma) => unknown) => callback(prisma),
    );
    prisma.agentStep.updateManyAndReturn.mockResolvedValue([]);

    service = new TaskLeaseService(
      prisma as unknown as PrismaService,
      events as unknown as AiTaskEventBus,
    );
  });

  it('claims pending tasks or processing tasks with an expired lease', async () => {
    prisma.aiTask.updateMany.mockResolvedValue({ count: 1 });
    const lease = await service.acquire('task-1');
    expect(lease).toEqual({ taskId: 'task-1', token: expect.any(String) });
    expect(prisma.aiTask.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'task-1',
          OR: expect.arrayContaining([
            { status: 'PENDING' },
            { status: 'PROCESSING', leaseExpiresAt: { lt: expect.any(Date) } },
          ]),
        }),
      }),
    );
    expect(events.publish).toHaveBeenCalledWith(
      'task-1',
      'task.updated',
      expect.objectContaining({ status: 'PROCESSING' }),
    );
  });

  it('closes abandoned running steps only after acquiring the lease', async () => {
    const step = { id: 'old-step', taskId: 'task-1', status: 'FAILED' };
    prisma.aiTask.updateMany.mockResolvedValue({ count: 1 });
    prisma.agentStep.updateManyAndReturn.mockResolvedValue([step]);
    await service.acquire('task-1');

    expect(prisma.agentStep.updateManyAndReturn).toHaveBeenCalledWith({
      where: { taskId: 'task-1', status: 'RUNNING' },
      data: {
        status: 'FAILED',
        completedAt: expect.any(Date),
        errorMessage: 'Previous execution interrupted before step completion',
      },
    });
    expect(events.publish).toHaveBeenCalledWith('task-1', 'step.updated', step);
  });

  it('does not close steps when another worker owns the lease', async () => {
    prisma.aiTask.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.acquire('task-1')).resolves.toBeNull();
    expect(prisma.agentStep.updateManyAndReturn).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('renews only the current ownership token', async () => {
    prisma.aiTask.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.heartbeat({ taskId: 'task-1', token: 'stale-token' }),
    ).resolves.toBe(false);
    expect(prisma.aiTask.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'task-1',
        leaseToken: 'stale-token',
        status: 'PROCESSING',
      },
      data: { leaseExpiresAt: expect.any(Date) },
    });
  });
});
