import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

function decimalInteger(value: unknown): unknown {
  return typeof value === 'string' && /^\d+$/.test(value)
    ? Number(value)
    : value;
}

export class QueryConversationMessagesDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, example: 20 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => decimalInteger(value))
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 2147483647,
    description: 'Exclusive conversation-local sequence cursor',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => decimalInteger(value))
  @IsInt()
  @Min(1)
  @Max(2147483647)
  before?: number;
}
