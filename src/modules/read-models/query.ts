import { z } from 'zod';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';

export function parseReadParams<T>(input: unknown, schema: z.ZodType<T, z.ZodTypeDef, unknown>): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new AppError(404, ERROR_CODES.RESOURCE_NOT_FOUND, 'Resursa nu a fost găsită.');
  return result.data;
}

export function parseReadQuery<T>(
  request: Request,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>
): T {
  const params = new URL(request.url).searchParams;
  const input = Object.fromEntries(params);
  if ([...params.keys()].some((key) => params.getAll(key).length !== 1)) {
    throw new AppError(400, ERROR_CODES.INVALID_QUERY, 'Parametru de căutare duplicat.');
  }
  const result = schema.safeParse(input);
  if (!result.success) throw new AppError(400, ERROR_CODES.INVALID_QUERY, 'Parametri invalizi.');
  return result.data;
}
