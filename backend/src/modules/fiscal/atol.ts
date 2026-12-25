import type { FiscalAttribute, Tender } from '../billing/plan-payment';

/** Состав чека: его видит сотрудник, из него же собирается задание кассе. */
export interface ReceiptContent {
  title: string;
  /** id — оказанная услуга; у аванса его нет. */
  lines: { id?: string; name: string; amountKop: number; paidKop: number; attribute: FiscalAttribute }[];
  tenders: Tender[];
  /** Телефон или e-mail: тогда чек электронный, бумажный не печатается. */
  eReceiptTo?: string;
}

export const RECEIPT_OPERATIONS = ['sell', 'sellReturn', 'sellCorrection', 'sellReturnCorrection'] as const;
export type FiscalOperation = (typeof RECEIPT_OPERATIONS)[number] | 'openShift' | 'closeShift' | 'reportX';
export const isReceipt = (op: string) => (RECEIPT_OPERATIONS as readonly string[]).includes(op);

export interface AtolConfig {
  url: string;
  /** СНО называет бухгалтер: без неё касса не включается. */
  taxation: string;
}
const TAXATIONS = ['osn', 'usnIncome', 'usnIncomeOutcome', 'patent'];

/** Кассы нет или она не настроена — null, оплата сохраняется без чека (КСС-07). */
export function atolConfig(warn: (message: string) => void, env = process.env): AtolConfig | null {
  const url = env.ATOL_URL?.trim().replace(/\/+$/, '');
  if (!url) return null;
  const taxation = env.ATOL_TAXATION?.trim() ?? '';
  if (!TAXATIONS.includes(taxation)) {
    // Из-за кассы не должна остановиться запись и приём.
    warn(`Касса выключена: в ATOL_TAXATION укажите систему налогообложения (${TAXATIONS.join(', ')}).`);
    return null;
  }
  return { url, taxation };
}

const METHOD: Record<FiscalAttribute, string> = {
  'Аванс': 'advance',
  'Предоплата 100%': 'fullPrepayment',
  'Предоплата': 'prepayment',
  'Полный расчёт': 'fullPayment',
  'Полный расчёт, зачёт предоплаты': 'fullPayment',
  'Частичный расчёт и кредит': 'partialPayment',
  'Передача в кредит': 'credit',
  'Оплата кредита': 'creditPayment',
};
/** За что деньги: за услугу или просто платёж (аванс, погашение кредита). */
const OBJECT = (a: FiscalAttribute) => (a === 'Аванс' || a === 'Оплата кредита' ? 'payment' : 'service');
const PAYMENT = { cash: 'cash', card: 'electronically', sbp: 'electronically', advance: 'prepaid' } as const;
const rub = (kop: number) => kop / 100;

export interface JobInput {
  operation: FiscalOperation;
  content: ReceiptContent | null;
  operator: string;
  /** Для чека коррекции: день расчёта, YYYY-MM-DD. */
  settledOn?: string;
}

/** Задания драйверу ДТО 10. */
export function buildJob(cfg: AtolConfig, { operation, content, operator, settledOn }: JobInput): object[] {
  const who = { operator: { name: operator } };
  if (operation === 'closeShift') return [{ type: 'getShiftTotals' }, { type: 'closeShift', ...who }];
  if (!content) return [{ type: operation, ...who }];

  const sums = new Map<string, number>();
  const add = (type: string, kop: number) => kop > 0 && sums.set(type, (sums.get(type) ?? 0) + kop);
  for (const t of content.tenders) add(PAYMENT[t.kind], t.amountKop);
  add('credit', content.lines.reduce((s, l) => s + l.amountKop - l.paidKop, 0));
  return [
    {
      type: operation,
      taxationType: cfg.taxation,
      ...who,
      ...(content.eReceiptTo && { electronically: true, clientInfo: { emailOrPhone: content.eReceiptTo } }),
      ...(settledOn && { correctionType: 'self', correctionBaseDate: settledOn.replaceAll('-', '.'), correctionBaseNumber: '' }),
      items: content.lines
        .filter((l) => l.amountKop > 0)
        .map((l) => ({
          type: 'position',
          name: l.name.slice(0, 128),
          price: rub(l.amountKop),
          quantity: 1,
          amount: rub(l.amountKop),
          paymentMethod: METHOD[l.attribute],
          paymentObject: OBJECT(l.attribute),
          // Медуслуги по лицензии НДС не облагаются (ст. 149 НК); подтверждает бухгалтер.
          tax: { type: 'none' },
        })),
      payments: [...sums].map(([type, kop]) => ({ type, sum: rub(kop) })),
      total: rub(content.lines.reduce((s, l) => s + l.amountKop, 0)),
    },
  ];
}

/** Связи нет или ответ потерян: дошло ли задание, неизвестно. */
export class AtolOffline extends Error {}
/** Касса ответила отказом: задание не выполнено. */
export class AtolRejected extends Error {}

interface TaskResult {
  status: string;
  errorCode?: number;
  errorDescription?: string;
  result?: Record<string, unknown> | null;
}
export type JobState = { state: 'missing' | 'working' } | { state: 'failed'; error: string } | { state: 'ready'; results: TaskResult[] };

/** Web-сервер драйвера АТОЛ на ПК ресепшена. */
export class AtolClient {
  constructor(
    readonly config: AtolConfig,
    private readonly timeoutMs = 3000,
  ) {}

  /** Повтор с тем же uuid касса не исполняет: 409 значит «уже принято». */
  async submit(uuid: string, request: object[]): Promise<void> {
    const r = await this.fetch('POST', '', { uuid, request });
    if (r.status < 300 || r.status === 409) return;
    if (r.status >= 500) throw new AtolOffline(`HTTP ${r.status}`);
    const body = (await r.json().catch(() => ({}))) as { error?: { description?: string }; errorDescription?: string };
    throw new AtolRejected(body.error?.description ?? body.errorDescription ?? `касса не приняла задание (HTTP ${r.status})`);
  }

  async state(uuid: string): Promise<JobState> {
    const r = await this.fetch('GET', `/${uuid}`);
    if (r.status === 404) return { state: 'missing' };
    if (!r.ok) throw new AtolOffline(`HTTP ${r.status}`);
    const { results = [] } = (await r.json().catch(() => ({}))) as { results?: TaskResult[] };
    const bad = results.find((x) => ['error', 'interrupted', 'canceled'].includes(x.status) || (x.status === 'ready' && x.errorCode));
    if (bad) return { state: 'failed', error: bad.errorDescription ?? `ошибка ${bad.errorCode ?? bad.status}` };
    return results.length > 0 && results.every((x) => x.status === 'ready') ? { state: 'ready', results } : { state: 'working' };
  }

  private async fetch(method: string, path: string, body?: object): Promise<Response> {
    try {
      return await fetch(`${this.config.url}/api/v2/requests${path}`, {
        method,
        ...(body && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new AtolOffline((e as Error).name);
    }
  }
}
