import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import type { FastifyRequest } from 'fastify';
import { invalid } from './errors';

/** Один ключ на одно нажатие. Без него операция не выполняется. */
export const IdempotencyKey = createParamDecorator((_: unknown, ctx: ExecutionContext): string => {
  const key = ctx.switchToHttp().getRequest<FastifyRequest>().headers['idempotency-key'];
  if (!isUUID(key)) throw invalid('Нет ключа операции. Обновите экран.');
  return (key as string).toLowerCase();
});
export const Idempotent = () => ApiHeader({ name: 'Idempotency-Key', required: true, description: 'UUID операции. Повтор с тем же ключом вернёт прежний результат' });
