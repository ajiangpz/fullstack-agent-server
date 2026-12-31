import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { QueryConversationMessagesDto } from './query-conversation-messages.dto';

describe('QueryConversationMessagesDto', () => {
  it('accepts optional canonical decimal values', async () => {
    const input = plainToInstance(QueryConversationMessagesDto, {
      limit: '20',
      before: '45',
    });
    expect(input).toMatchObject({ limit: 20, before: 45 });
    expect(await validate(input)).toHaveLength(0);
    expect(await validate(new QueryConversationMessagesDto())).toHaveLength(0);
  });
  it.each([
    { limit: '0' },
    { limit: '101' },
    { limit: '1.5' },
    { limit: ' 20' },
    { limit: ['20', '30'] },
    { limit: '' },
    { before: '0' },
    { before: '2147483648' },
    { before: 'Infinity' },
    { before: '1e2' },
    { before: 'other-id' },
  ])('rejects malformed pagination %o', async (input) => {
    expect(
      await validate(plainToInstance(QueryConversationMessagesDto, input)),
    ).not.toHaveLength(0);
  });
});
