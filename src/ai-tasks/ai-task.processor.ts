import { Processor, WorkerHost } from '@nestjs/bullmq';
import { DelayedError, Job } from 'bullmq';
import { ConversationContextService } from '../conversations/conversation-context.service';
import { PrismaService } from '../prisma/prisma.service';
import { AgentService } from './agent.service';
import { AI_TASK_JOB, AI_TASK_QUEUE } from './ai-task.constants';
import { AgentStepService } from './agent-step.service';
import { LeaseLostError, TaskLeaseService } from './task-lease.service';

interface AiTaskJobData {
  taskId: string;
}

@Processor(AI_TASK_QUEUE)
export class AiTaskProcessor extends WorkerHost {
  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentService,
    private readonly agentSteps: AgentStepService,
    private readonly leases: TaskLeaseService,
    private readonly conversationContext: ConversationContextService,
  ) {
    super();
  }

  async process(
    job: Job<AiTaskJobData, void, string>,
    token?: string,
  ): Promise<void> {
    if (job.name !== AI_TASK_JOB) {
      throw new Error(`Unsupported job type: ${job.name}`);
    }

    const lease = await this.leases.acquire(job.data.taskId);
    if (!lease) {
      await this.deferUnfinishedTask(job, token);
      return;
    }
    const abortController = new AbortController();
    const heartbeat = setInterval(() => {
      void this.leases
        .heartbeat(lease)
        .then((owned) => {
          if (!owned) abortController.abort();
        })
        .catch(() => abortController.abort());
    }, TaskLeaseService.heartbeatIntervalMs);
    heartbeat.unref();

    try {
      // Agent 使用的身份必须来自数据库中的任务 owner，而不是队列载荷。
      const task = await this.prisma.aiTask.findFirstOrThrow({
        where: { id: job.data.taskId, leaseToken: lease.token },
        select: {
          owner: {
            select: { id: true, username: true, email: true, role: true },
          },
        },
      });
      const history = await this.conversationContext.buildForTask(
        job.data.taskId,
      );

      await this.agent.run(
        [
          {
            role: 'system',
            content:
              'You are a network device troubleshooting agent. Use tools when required.',
          },
          ...history,
        ],
        {
          taskId: job.data.taskId,
          user: task.owner,
          leaseToken: lease.token,
          signal: abortController.signal,
        },
      );
    } catch (error) {
      if (error instanceof LeaseLostError || abortController.signal.aborted) {
        clearInterval(heartbeat);
        await this.deferUnfinishedTask(job, token);
        return;
      }
      const maxAttempts = job.opts.attempts ?? 1;
      const failed = await this.agentSteps.failTask(
        lease,
        this.errorMessage(error),
        job.attemptsMade + 1 >= maxAttempts,
      );
      if (!failed) {
        clearInterval(heartbeat);
        await this.deferUnfinishedTask(job, token);
        return;
      }
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
  }

  // A stalled BullMQ job can be redelivered while the dead worker's DB
  // lease is still valid. Acknowledge only terminal/missing tasks; otherwise
  // delay the same job without using up the normal business retry budget.
  private async deferUnfinishedTask(
    job: Job<AiTaskJobData, void, string>,
    token?: string,
  ): Promise<void> {
    const task = await this.prisma.aiTask.findUnique({
      where: { id: job.data.taskId },
      select: { status: true, leaseExpiresAt: true },
    });
    if (!task || task.status === 'COMPLETED' || task.status === 'FAILED') {
      return;
    }
    if (!token) {
      throw new Error('BullMQ worker lock token is required to defer AI task');
    }
    const now = Date.now();
    const retryAt = Math.max(
      now + 1_000,
      (task.leaseExpiresAt?.getTime() ?? now) + 100,
    );
    await job.moveToDelayed(retryAt, token);
    // BullMQ recognizes DelayedError as an intentional move, not failure.
    throw new DelayedError();
  }

  private errorMessage(error: unknown): string {
    return (error instanceof Error ? error.message : 'Unknown AI error').slice(
      0,
      2_000,
    );
  }
}
