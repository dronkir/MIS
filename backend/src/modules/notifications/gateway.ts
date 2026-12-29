import { randomUUID } from 'node:crypto';

export interface OutgoingMessage {
  /** id строки очереди. Повтор уходит с тем же: шлюз, который умеет, второе сообщение не отправит. */
  id: string;
  /** E.164 */
  to: string;
  text: string;
}

/** Шлюз отказал, и повтор не поможет: неверный номер, чёрный список. Текст увидит управляющая. */
export class GatewayRefused extends Error {}

export type InboundEvent =
  | { kind: 'reply'; from: string; text: string }
  | { kind: 'delivery'; messageId: string; delivered: boolean; error?: string };

/**
 * SMS-шлюз. Новый провайдер — один класс и строка в createGateway.
 * Любая ошибка send, кроме GatewayRefused, считается обрывом связи: сообщение уйдёт позже.
 */
export interface SmsGateway {
  /** Название для экрана настроек. */
  readonly name: string;
  /** Проверка связи без отправки: баланс, ping. */
  check(): Promise<void>;
  /** Возвращает номер сообщения у провайдера: по нему приходит отчёт о доставке. */
  send(message: OutgoingMessage): Promise<string>;
  /**
   * Ответы пациентов и отчёты о доставке, если провайдер отдаёт их по запросу. Входящие портов клиники не требуют.
   * Событие считается принятым, когда handle завершился.
   */
  poll?(handle: (event: InboundEvent) => Promise<void>): Promise<void>;
}

/** Для стенда: очередь и журнал работают, пациентам ничего не уходит. */
export class TestGateway implements SmsGateway {
  readonly name = 'тестовый, пациентам ничего не отправляется';
  check = async () => undefined;
  send = async () => `test-${randomUUID()}`;
}

/** Нет шлюза — null: напоминания не планируются и не копятся до его подключения. */
export function createGateway(warn: (message: string) => void, env = process.env): SmsGateway | null {
  const kind = env.SMS_GATEWAY?.trim() ?? '';
  if (!kind) return null;
  if (kind === 'test') return new TestGateway();
  // Из-за шлюза не должна остановиться запись и приём.
  warn(`Напоминания выключены: шлюз SMS_GATEWAY=${kind} неизвестен.`);
  return null;
}
