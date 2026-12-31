import { Injectable, NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { AiTaskStatus } from '../generated/prisma/enums';
import type { QueryConversationMessagesDto } from './query-conversation-messages.dto';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class ConversationsService {
  constructor(private readonly prisma: PrismaService) {}

  create(user: AuthenticatedUser) {
    return this.prisma.conversation.create({
      data: { ownerId: user.id },
      select: {
        id: true,
        busy: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async getMessages(
    id: string,
    user: AuthenticatedUser,
    query: QueryConversationMessagesDto = {},
  ) {
    // Legacy callers without pagination parameters retain the full-history API.
    const paginated = query.limit !== undefined || query.before !== undefined;
    const limit = query.limit ?? 20;
    const conversation = await this.prisma.conversation.findFirst({
      where: { id, ownerId: user.id },
      select: {
        id: true,
        busy: true,
        createdAt: true,
        updatedAt: true,
        messages: {
          orderBy: { sequence: paginated ? 'desc' : 'asc' },
          ...(paginated ? { take: limit + 1 } : {}),
          ...(query.before !== undefined
            ? { where: { sequence: { lt: query.before } } }
            : {}),
          select: {
            id: true,
            taskId: true,
            role: true,
            content: true,
            sequence: true,
            createdAt: true,
          },
        },
        tasks: {
          where: {
            status: {
              in: [AiTaskStatus.PENDING, AiTaskStatus.PROCESSING],
            },
          },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true },
        },
      },
    });

    if (!conversation) {
      throw new NotFoundException(`Conversation ${id} not found`);
    }

    const { messages, tasks, ...summary } = conversation;
    const hasMore = paginated && messages.length > limit;
    const page = paginated ? messages.slice(0, limit).reverse() : messages;
    return {
      conversation: summary,
      messages: page,
      ...(paginated
        ? {
            pagination: {
              hasMore,
              nextCursor: hasMore ? page[0].sequence : null,
            },
          }
        : {}),
      activeTaskId: tasks[0]?.id ?? null,
    };
  }
}
