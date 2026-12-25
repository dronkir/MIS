import { GatewayRefused, type InboundEvent, type OutgoingMessage, type SmsGateway } from '../../src/modules/notifications/gateway';

/** SMS-шлюз для тестов: помнит отправленное и отдаёт ответы, которые ему подложили. */
export class FakeGateway implements SmsGateway {
  readonly name = 'тест';
  readonly sent: OutgoingMessage[] = [];
  readonly inbox: InboundEvent[] = [];
  mode: 'ok' | 'offline' | 'drops' | 'refuses' = 'ok';

  async check(): Promise<void> {
    if (this.mode === 'offline') throw new Error('offline');
  }
  async send(m: OutgoingMessage): Promise<string> {
    if (this.mode === 'drops') throw new Error('timeout');
    if (this.mode === 'refuses') throw new GatewayRefused('Номер в чёрном списке.');
    this.sent.push(m);
    return `m-${m.id}`;
  }
  async poll(handle: (e: InboundEvent) => Promise<void>): Promise<void> {
    while (this.inbox.length) await handle(this.inbox.shift()!);
  }
}
