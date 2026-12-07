import { BadRequestException } from '@nestjs/common';
import type { z } from 'zod';

/** Validate a request body/query with zod; 400 with readable messages on failure. */
export function parseBody<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value ?? {});
  if (!result.success) {
    throw new BadRequestException(result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`));
  }
  return result.data;
}
