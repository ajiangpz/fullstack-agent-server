import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { PrismaService } from '../prisma/prisma.service';
import { AiTaskEventBus } from './ai-task-event-bus';

export interface TaskLease {
  taskId: string;
  token: string;
}

export class LeaseLostError extends Error {
  constructor() {
    super('AI task lease is no longer owned by this worker');
    this.name = 'LeaseLostError';
  }
}

@Injectable()
export class TaskLeaseService {
  static readonly timeoutMs = 5 * 60_000;
  static readonly heartbeatIntervalMs = 60_000;
  private readonly workerId = `${hostname()}:${process.pid}:${randomUUID()}`;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: AiTaskEventBus,
  ) {}

  async acquire(taskId: string): Promise<TaskLease | null> {
    const now = new Date();
    const token = randomUUID();
    // Claim ownership and close abandoned trace rows in one transaction.
    // A failed claim must never mark the live owner's steps as failed.
    const abandonedSteps = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.aiTask.updateMany({
        where: {
          id: taskId,
          OR: [
            { status: 'PENDING' },
            { status: 'PROCESSING', leaseExpiresAt: { lt: now } },
          ],
        },
        data: {
          status: 'PROCESSING',
          attempts: { increment: 1 },
          lockedBy: this.workerId,
          leaseToken: token,
          leaseExpiresAt: new Date(now.getTime() + TaskLeaseService.timeoutMs),
          startedAt: now,
          completedAt: null,
          errorMessage: null,
        },
      });
      if (claim.count !== 1) return null;

      return tx.agentStep.updateManyAndReturn({
        where: { taskId, status: 'RUNNING' },
        data: {
          status: 'FAILED',
          completedAt: now,
          errorMessage: 'Previous execution interrupted before step completion',
        },
      });
    });
    if (abandonedSteps === null) return null;

    for (const step of abandonedSteps) {
      await this.events.publish(taskId, 'step.updated', step);
    }

    await this.events.publish(taskId, 'task.updated', {
      status: 'PROCESSING',
      startedAt: now,
      completedAt: null,
      errorMessage: null,
    });

    return { taskId, token };
  }

  async heartbeat(lease: TaskLease): Promise<boolean> {
    const renewed = await this.prisma.aiTask.updateMany({
      where: {
        id: lease.taskId,
        leaseToken: lease.token,
        status: 'PROCESSING',
      },
      data: {
        leaseExpiresAt: new Date(Date.now() + TaskLeaseService.timeoutMs),
      },
    });
    return renewed.count === 1;
  }
}
