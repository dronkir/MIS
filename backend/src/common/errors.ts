import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus, Logger, type ValidationError } from '@nestjs/common';
import type { FastifyReply } from 'fastify';

/** Ошибка бизнес-правила: машинный код для клиента и текст, который можно показать сотруднику. */
export class ApiException extends HttpException {
  constructor(
    readonly code: string,
    message: string,
    status: HttpStatus = HttpStatus.CONFLICT,
    readonly details?: unknown,
  ) {
    super(message, status);
  }
}

export const invalid = (message: string, details?: unknown) => new ApiException('VALIDATION', message, HttpStatus.UNPROCESSABLE_ENTITY, details);
export const notFound = (message: string) => new ApiException('NOT_FOUND', message, HttpStatus.NOT_FOUND);

/** Первое сообщение проверки DTO, в том числе из вложенных объектов. */
function firstMessage(errors: ValidationError[]): string | undefined {
  for (const e of errors) {
    const own = e.constraints && Object.values(e.constraints)[0];
    const found = own ?? firstMessage(e.children ?? []);
    if (found) return found;
  }
  return undefined;
}
export const validationException = (errors: ValidationError[]) => invalid(firstMessage(errors) ?? 'Проверьте введённые данные.');

/** Нарушения ограничений PostgreSQL, до которых не дошла проверка в коде: обычно гонка двух сотрудников. */
const PG_CONFLICT: Record<string, string> = {
  '23505': 'Такая запись уже есть. Обновите экран.',
  '23P01': 'Время уже занято. Обновите экран.',
  '40P01': 'Данные одновременно менял другой сотрудник. Повторите.',
  '40001': 'Данные одновременно менял другой сотрудник. Повторите.',
};

/** Все ошибки API — RFC 9457 (`application/problem+json`) с полем `code` (раздел 4.1 архитектуры). */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly log = new Logger('Api');

  catch(error: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    const { status, code, detail, details } = this.describe(error);
    void reply
      .status(status)
      .type('application/problem+json')
      .send(JSON.stringify({ type: 'about:blank', status, code, detail, ...(details !== undefined && { details }) }));
  }

  private describe(error: unknown): { status: number; code: string; detail: string; details?: unknown } {
    if (error instanceof ApiException) return { status: error.getStatus(), code: error.code, detail: error.message, details: error.details };
    if (error instanceof HttpException) {
      const status = error.getStatus();
      return { status, code: HttpStatus[status] ?? 'ERROR', detail: status === 404 ? 'Не найдено.' : error.message };
    }
    const e = (error ?? {}) as { code?: string; statusCode?: number; constraint?: string; name?: string; stack?: string };
    if (e.code && e.code in PG_CONFLICT) return { status: 409, code: 'CONFLICT', detail: PG_CONFLICT[e.code]! };
    // Ошибки разбора запроса самим Fastify: битый JSON, слишком большое тело.
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) return { status: e.statusCode, code: 'BAD_REQUEST', detail: 'Запрос не разобран.' };
    // В тексте ошибок БД бывают значения полей (ПДн), поэтому в лог идут только код, ограничение и стек без сообщения.
    this.log.error(`${e.name ?? 'Error'} ${e.code ?? ''} ${e.constraint ?? ''}\n${(e.stack ?? '').split('\n').filter((l) => l.trimStart().startsWith('at ')).join('\n')}`);
    return { status: 500, code: 'INTERNAL', detail: 'Ошибка сервера. Повторите, а если не поможет, сообщите администратору системы.' };
  }
}
