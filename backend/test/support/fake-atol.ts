import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

interface Job {
  uuid: string;
  request: { type: string; [k: string]: unknown }[];
}
/** Web-сервер ДТО для тестов: помнит задания по uuid и печатает каждое один раз. Настоящую ККТ не заменяет. */
export class FakeAtol {
  /** Что «вышло на ленте», по порядку. */
  readonly tape: Job[] = [];
  mode: 'ok' | 'offline' | 'lost-reply' | 'no-paper' = 'ok';
  private readonly jobs = new Map<string, object[]>();
  private server!: Server;

  async listen(): Promise<string> {
    this.server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const reply = (status: number, body: object) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        if (this.mode === 'offline') return void req.socket.destroy();
        if (req.method === 'GET') {
          const results = this.jobs.get(req.url!.split('/').at(-1)!);
          // Связь пропала целиком: и ответ на задание, и вопрос о нём остаются без ответа.
          if (this.mode === 'lost-reply') return void req.socket.destroy();
          return results ? reply(200, { results }) : reply(404, {});
        }
        const job = JSON.parse(raw) as Job;
        if (this.jobs.has(job.uuid)) return reply(409, {});
        const ok = this.mode !== 'no-paper';
        if (ok) this.tape.push(job);
        this.jobs.set(job.uuid, job.request.map((r) => (ok ? { status: 'ready', errorCode: 0, result: result(r.type, this.tape.length) } : { status: 'error', errorCode: 44, errorDescription: 'Нет бумаги' })));
        if (this.mode === 'lost-reply') return void req.socket.destroy();
        reply(201, { uuid: job.uuid });
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  close = () => this.server.close();
}

const result = (type: string, n: number) =>
  type === 'getShiftTotals' ? { shiftTotals: { shiftNumber: 7 } } : { fiscalParams: { fnNumber: '9999', fiscalDocumentNumber: n, fiscalDocumentSign: `s${n}`, fiscalDocumentDateTime: '2027-02-08T12:00:00+03:00', shiftNumber: 7 } };
