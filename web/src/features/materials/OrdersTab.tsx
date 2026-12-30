import { useRef, useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { isEmail, isOpenOrder, kindOf, linesTotal, ORDER_KIND, ORDER_STATUS, orderKind, orderLetter, sentIsStale, type MaterialOrder, type OrderKind } from '../../domain/materials';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import { clinicParts, formatDate } from '../../domain/time';
import { Badge, Button, Callout, Card, Empty, Modal, numClass, Segmented, SelectField, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';

type Line = { materialId: string; packs: string; price: string };
const emptyLine: Line = { materialId: '', packs: '', price: '' };

export function OrdersTab({ view, initialLines, onReceive }: { view: MaterialsView; initialLines?: { materialId: string; packs: number }[]; onReceive: (orderId: string) => void }) {
  const { can } = useSession();
  const cost = can('materials.cost.view');
  const [kind, setKind] = useState<OrderKind | 'all'>('all');
  const [form, setForm] = useState<{ order?: MaterialOrder } | null>(initialLines ? {} : null);
  const [closing, setClosing] = useState<MaterialOrder | null>(null);
  const [sending, setSending] = useState<MaterialOrder | null>(null);
  const cancel = useOperationalMutation((a: { id: string; reason: string }) => api.cancelOrder(a.id, a.reason));
  const material = (id: string) => view.materials.find((m) => m.id === id);
  const rows = view.orders.filter((o) => kind === 'all' || orderKind(o, view.materials) === kind);

  return (
    <>
      <div className={s.toolbar}>
        <Segmented
          legend="Показать"
          value={kind}
          onChange={setKind}
          options={[{ value: 'all', label: 'Все' }, ...(Object.keys(ORDER_KIND) as OrderKind[]).map((value) => ({ value, label: ORDER_KIND[value] }))]}
        />
        <div className={s.toolbarEnd}>
          <Button variant="primary" onClick={() => setForm({})} disabled={Boolean(form)}>
            + Заказ
          </Button>
        </div>
      </div>
      {form && (
        <OrderForm key={form.order?.id ?? 'new'} view={view} order={form.order} initialKind={kind === 'all' ? 'material' : kind} initialLines={form.order ? undefined : initialLines} onDone={() => setForm(null)} />
      )}
      {rows.length === 0 ? (
        <Empty>Заказов пока нет.</Empty>
      ) : (
        <Table caption="Заказы поставщикам">
          <thead>
            <tr>
              <th>Заказ</th>
              <th>Поставщик</th>
              <th>Состав</th>
              {cost && <th className={numClass}>Сумма</th>}
              <th>Статус</th>
              <th>
                <span className="visually-hidden">Действия</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((o) => (
              <tr key={o.id}>
                <td>
                  {o.number}
                  <span className={s.muted}>
                    {formatDate(o.createdAt)}, {o.createdBy}
                  </span>
                </td>
                <td>{o.supplier}</td>
                <td>
                  <ul className={s.list}>
                    {o.lines.map((l) => (
                      <li key={l.materialId}>
                        {material(l.materialId)?.name}: {l.packs} уп.
                        {material(l.materialId)?.specs && <span className={s.muted}>{material(l.materialId)?.specs}</span>}
                        {l.receivedPacks > 0 && <span className={s.muted}>получено {l.receivedPacks}</span>}
                      </li>
                    ))}
                  </ul>
                  {o.comment && <span className={s.muted}>{o.comment}</span>}
                </td>
                {cost && (
                  <td className={numClass}>
                    {formatKop(linesTotal(o.lines) ?? 0)}
                    {o.lines.some((l) => !l.packPriceKop) && <span className={s.muted}>есть позиции без цены</span>}
                  </td>
                )}
                <td>
                  <Badge tone={ORDER_STATUS[o.status].tone}>{ORDER_STATUS[o.status].label}</Badge>
                  {o.reason && <span className={s.muted}>{o.reason}</span>}
                  <SentState order={o} />
                </td>
                <td>
                  {isOpenOrder(o) && (
                    <div className={s.rowActions}>
                      <Button variant={!o.sent || sentIsStale(o) ? 'primary' : 'default'} onClick={() => setSending(o)} disabled={Boolean(form)} aria-label={`Отправить ${o.number} на почту`}>
                        {o.sent && !sentIsStale(o) ? 'Отправить ещё раз' : 'Отправить на почту'}
                      </Button>
                      <Button onClick={() => onReceive(o.id)} aria-label={`Принять товар по ${o.number}`}>
                        Принять товар
                      </Button>
                      <Button onClick={() => setForm({ order: o })} disabled={Boolean(form)} aria-label={`Редактировать ${o.number}`}>
                        Редактировать
                      </Button>
                      <Button variant="ghost" onClick={() => setClosing(o)}>
                        {o.status === 'partial' ? 'Закрыть остаток' : 'Отменить'}
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {sending && <SendModal order={sending} view={view} onClose={() => setSending(null)} />}
      {closing && (
        <ReasonModal
          title={`${closing.status === 'partial' ? 'Закрыть остаток по заказу' : 'Отменить'} ${closing.number}?`}
          text={`Принять товар по этому заказу больше будет нельзя.${closing.sent ? ' Поставщик об отмене сам не узнает: сообщите ему.' : ''}`}
          action="Подтвердить"
          onClose={() => setClosing(null)}
          run={(reason) => cancel.mutateAsync({ id: closing.id, reason })}
        />
      )}
    </>
  );
}

function SentState({ order: o }: { order: MaterialOrder }) {
  if (!o.sent) return isOpenOrder(o) ? <span className={s.muted}>Поставщику не отправлен</span> : null;
  return (
    <>
      {isOpenOrder(o) && sentIsStale(o) && <Badge tone="warn">Изменён после отправки</Badge>}
      <span className={s.muted}>
        Отправлен {formatDate(clinicParts(o.sent.at).date)} на {o.sent.to}
      </span>
    </>
  );
}

/** Письмо видно целиком до отправки: после неё его не вернуть. */
function SendModal({ order, view, onClose }: { order: MaterialOrder; view: MaterialsView; onClose: () => void }) {
  const toast = useToast();
  const [to, setTo] = useState(view.supplierEmails?.[order.supplier] ?? '');
  const send = useOperationalMutation(() => api.sendOrder(order.id, to, order.revision ?? 1));
  const letter = orderLetter(order, view.materials);
  const bad = to.trim() !== '' && !isEmail(to);
  return (
    <Modal open title={`Отправить ${order.number} поставщику`} onClose={onClose}>
      <TextField label={`Почта: ${order.supplier} *`} type="email" value={to} onChange={(e) => setTo(e.target.value)} error={bad ? 'Проверьте адрес' : undefined} hint="Запомним для следующих заказов" />
      <div>
        <span className={s.muted}>Тема</span>
        <b>{letter.subject}</b>
      </div>
      <div>
        <span className={s.muted}>Письмо. Закупочные цены поставщик не увидит</span>
        <p className={s.letter}>{letter.text}</p>
      </div>
      <div className={s.formActions}>
        <Button
          variant="primary"
          disabled={!isEmail(to) || send.isPending}
          onClick={() =>
            send.mutate(undefined, {
              onSuccess: () => {
                toast.notify(`Заказ ${order.number} отправлен на ${to.trim()}.`);
                onClose();
              },
              onError: toast.fail,
            })
          }
        >
          Отправить
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}

/** Новый заказ или правка открытого. Уже полученное уменьшить нельзя. */
function OrderForm({
  view,
  order,
  initialKind,
  initialLines,
  onDone,
}: {
  view: MaterialsView;
  order?: MaterialOrder;
  initialKind: OrderKind;
  initialLines?: { materialId: string; packs: number }[];
  onDone: () => void;
}) {
  const { can } = useSession();
  const cost = can('materials.cost.view');
  const toast = useToast();
  const priceOf = (id: string) => kopToInput(view.materials.find((m) => m.id === id)?.packPriceKop ?? 0);
  const [supplier, setSupplier] = useState(order?.supplier ?? '');
  const [comment, setComment] = useState(order?.comment ?? '');
  const [kind, setKind] = useState<OrderKind>(order || initialLines ? orderKind({ lines: order?.lines ?? initialLines! }, view.materials) : initialKind);
  const [lines, setLines] = useState<Line[]>(
    order?.lines.map((l) => ({ materialId: l.materialId, packs: String(l.packs), price: kopToInput(l.packPriceKop ?? 0) })) ??
      initialLines?.map((l) => ({ materialId: l.materialId, packs: String(l.packs), price: priceOf(l.materialId) })) ?? [emptyLine],
  );
  const key = useRef(crypto.randomUUID());
  // Версия на момент открытия формы: список под ней обновляется сам.
  const revision = useRef(order?.revision ?? 1);
  const save = useOperationalMutation(() => {
    const input = { supplier, comment, lines: lines.map((l) => ({ materialId: l.materialId, packs: Number(l.packs), ...(cost && l.price.trim() && { packPriceKop: parseRub(l.price) }) })) };
    return order ? api.updateOrder(order.id, input, revision.current) : api.createOrder({ ...input, idempotencyKey: key.current });
  });
  const setLine = (i: number, patch: Partial<Line>) => setLines((l) => l.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const received = (l: Line) => order?.lines.find((x) => x.materialId === l.materialId)?.receivedPacks ?? 0;
  const few = (l: Line) => received(l) > 0 && Number(l.packs) < received(l);
  const badPacks = (l: Line) => l.packs !== '' && !/^[1-9]\d*$/.test(l.packs);
  const choices = view.materials.filter((m) => kindOf(m) === kind);
  const ready = supplier.trim() && lines.every((l) => l.materialId && l.packs !== '' && !badPacks(l) && !few(l));
  const total = lines.reduce((n, l) => n + (Number(l.packs) || 0) * parseRub(l.price), 0);

  const submit = () =>
    save.mutate(undefined, {
      onSuccess: () => {
        toast.notify(!order ? 'Заказ создан. Отправьте его поставщику.' : order.sent ? 'Заказ изменён. Отправьте поставщику новую версию.' : 'Заказ изменён.');
        onDone();
      },
      onError: toast.fail,
    });

  return (
    <Card accent aria-labelledby="order-form">
      <h2 id="order-form">{order ? `Изменить заказ ${order.number}` : 'Новый заказ'}</h2>
      {order?.sent && <Callout tone="warn">Заказ уже отправлен поставщику. После правки отправьте ему новую версию.</Callout>}
      {!order && (
        <Segmented
          legend="Что заказываем"
          value={kind}
          onChange={(k) => {
            setKind(k);
            setLines([emptyLine]);
          }}
          options={(Object.keys(ORDER_KIND) as OrderKind[]).map((value) => ({ value, label: ORDER_KIND[value] }))}
        />
      )}
      <div className={s.grid}>
        <TextField
          label="Поставщик *"
          value={supplier}
          onChange={(e) => setSupplier(e.target.value)}
          list="order-suppliers"
          disabled={order?.status === 'partial'}
          hint={order?.status === 'partial' ? 'Часть заказа уже получена' : undefined}
        />
        <datalist id="order-suppliers">
          {view.suppliers.map((x) => (
            <option key={x} value={x} />
          ))}
        </datalist>
        <TextField label="Комментарий" value={comment} onChange={(e) => setComment(e.target.value)} hint="Поставщик увидит его в письме" />
      </div>
      <div className={s.lines}>
        {lines.map((l, i) => {
          const m = view.materials.find((x) => x.id === l.materialId);
          return (
            <div key={i} className={`${s.line} ${cost ? s.lineOrder : s.lineShort}`}>
              <SelectField label="Материал *" value={l.materialId} disabled={received(l) > 0} onChange={(e) => setLine(i, { materialId: e.target.value, price: priceOf(e.target.value) })} hint={m?.specs}>
                <option value="">— выберите —</option>
                {choices
                  .filter((x) => x.id === l.materialId || !lines.some((y) => y.materialId === x.id))
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                      {x.specs && `, ${x.specs}`}
                    </option>
                  ))}
              </SelectField>
              <TextField
                label="Упаковок *"
                inputMode="numeric"
                value={l.packs}
                onChange={(e) => setLine(i, { packs: e.target.value.trim() })}
                hint={m && m.packSize > 1 ? `В упаковке ${m.packSize} ${m.unit}` : undefined}
                error={few(l) ? `Уже получено ${received(l)}` : badPacks(l) ? 'Целое число больше нуля' : undefined}
              />
              {cost && <TextField label="Цена упаковки, ₽" inputMode="decimal" value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} />}
              <Button variant="ghost" disabled={lines.length === 1 || received(l) > 0} onClick={() => setLines((x) => x.filter((_, n) => n !== i))} aria-label={`Убрать строку ${i + 1}`}>
                Убрать
              </Button>
            </div>
          );
        })}
        <div>
          <Button onClick={() => setLines((l) => [...l, emptyLine])} disabled={lines.length >= choices.length}>
            + Строка
          </Button>
        </div>
      </div>
      {cost && total > 0 && (
        <p>
          Итого: <b>{formatKop(total)}</b>
        </p>
      )}
      <div className={s.formActions}>
        <Button variant="primary" onClick={submit} disabled={!ready || save.isPending}>
          {order ? 'Сохранить' : 'Создать заказ'}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
