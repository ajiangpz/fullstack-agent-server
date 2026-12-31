import { NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/jwt-auth.guard';
import { UserRole } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { ConversationsService } from './conversations.service';

describe('ConversationsService', () => {
  const user: AuthenticatedUser = {
    id: 7,
    username: 'user',
    email: 'user@example.com',
    role: UserRole.USER,
  };
  const prisma = {
    conversation: {
      create: jest.fn(),
      findFirst: jest.fn(),
    },
  };
  let service: ConversationsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ConversationsService(prisma as unknown as PrismaService);
  });

  it('creates conversations for the authenticated user', async () => {
    prisma.conversation.create.mockResolvedValue({
      id: 'conv-1',
      ownerId: user.id,
      busy: false,
    });

    await service.create(user);

    expect(prisma.conversation.create).toHaveBeenCalledWith({
      data: { ownerId: user.id },
      select: {
        id: true,
        busy: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  });

  it('returns only owner-scoped conversations and active task id', async () => {
    prisma.conversation.findFirst.mockResolvedValue({
      id: 'conv-1',
      busy: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      messages: [],
      tasks: [{ id: 'task-1' }],
    });

    const result = await service.getMessages('conv-1', user);

    expect(prisma.conversation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'conv-1', ownerId: user.id },
      }),
    );
    expect(result.activeTaskId).toBe('task-1');
  });

  it('does not grant administrators cross-user conversation access', async () => {
    prisma.conversation.findFirst.mockResolvedValue(null);

    await expect(
      service.getMessages('conv-other', { ...user, role: UserRole.ADMIN }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(prisma.conversation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'conv-other', ownerId: user.id },
      }),
    );
  });

  it('pages latest messages by exclusive sequence, even with a concurrent append', async () => {
    const rows = Array.from({ length: 45 }, (_, index) => ({
      id: 'message-' + (index + 1),
      sequence: index + 1,
    }));
    prisma.conversation.findFirst.mockImplementation(
      (query: {
        select: {
          messages: { where?: { sequence: { lt: number } }; take: number };
        };
      }) => {
        const { where, take } = query.select.messages;
        return Promise.resolve({
          id: 'conv-1',
          busy: true,
          tasks: [{ id: 'task-1' }],
          messages: rows
            .filter((row) => !where || row.sequence < where.sequence.lt)
            .sort((a, b) => b.sequence - a.sequence)
            .slice(0, take),
        });
      },
    );
    const first = await service.getMessages('conv-1', user, { limit: 20 });
    expect(first.messages.map((row) => row.sequence)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 26),
    );
    expect(first.pagination).toEqual({ hasMore: true, nextCursor: 26 });
    expect(first.activeTaskId).toBe('task-1');
    expect(first.conversation.busy).toBe(true);
    rows.push({ id: 'message-46', sequence: 46 });
    const second = await service.getMessages('conv-1', user, {
      limit: 20,
      before: 26,
    });
    const third = await service.getMessages('conv-1', user, {
      limit: 20,
      before: 6,
    });
    expect(second.pagination).toEqual({ hasMore: true, nextCursor: 6 });
    expect(third.pagination).toEqual({ hasMore: false, nextCursor: null });
    expect(
      [...third.messages, ...second.messages, ...first.messages].map(
        (row) => row.sequence,
      ),
    ).toEqual(Array.from({ length: 45 }, (_, i) => i + 1));
    const lastQuery = (
      prisma.conversation.findFirst.mock.lastCall as unknown[] | undefined
    )?.[0];
    expect(lastQuery).toHaveProperty('where', {
      id: 'conv-1',
      ownerId: user.id,
    });
    expect(lastQuery).toHaveProperty('select.messages.take', 21);
    expect(lastQuery).toHaveProperty('select.messages.orderBy', {
      sequence: 'desc',
    });
    expect(lastQuery).toHaveProperty('select.messages.where', {
      sequence: { lt: 6 },
    });
  });

  it('keeps the unpaginated response and denies foreign conversation even with a cursor', async () => {
    prisma.conversation.findFirst.mockResolvedValueOnce({
      id: 'conv-1',
      busy: false,
      tasks: [],
      messages: [],
    });
    const legacy = await service.getMessages('conv-1', user);
    expect(legacy).not.toHaveProperty('pagination');
    const legacyQuery = (
      prisma.conversation.findFirst.mock.lastCall as unknown[] | undefined
    )?.[0];
    expect(legacyQuery).toHaveProperty('select.messages.orderBy', {
      sequence: 'asc',
    });
    expect(legacyQuery).not.toHaveProperty('select.messages.take');
    prisma.conversation.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.getMessages('foreign', user, { limit: 20, before: 6 }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.conversation.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { id: 'foreign', ownerId: user.id } }),
    );
  });
});
