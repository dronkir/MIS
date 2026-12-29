import { useRef, useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { MaterialsView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { linesTotal, ORDER_STATUS, type MaterialOrder } from '../../domain/materials';
import { formatKop } from '../../domain/money';
import { formatDate } from '../../domain/time';
import { Badge, Button, Card, Empty, numClass, SelectField, Table, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';
import { ReasonModal } from '../shared/ReasonModal';

type Line = { materialId: string; packs: string };

export function OrdersTab({ view, initialLines, onReceive }: { view: MaterialsView; initialLines?: { materialId: string; packs: number }[]; onReceive: (orderId: string) => void }) {
  const { can } = useSession();
  const toast = useToast();
  const manager = can('materials.cost.view');
  const [adding, setAdding] = useState(Boolean(initialLines));
  const [closing, setClosing] = useState<{ order: MaterialOrder; reject: boolean } | null>(null);
  const decide = useOperationalMutation((a: { id: string; approve: boolean; reason?: string }) => api.decideOrder(a.id, a.approve, a.reason));
  const cancel = useOperationalMutation((a: { id: string; reason: string }) => api.cancelOrder(a.id, a.reason));
  const material = (id: string) => view.materials.find((m) => m.id === id);

  return (
    <>
      <div className={s.toolbar}>
        <span className={s.muted}>{manager ? 'Заказ ассистента ждёт вашего согласования. Свой заказ согласован сразу.' : 'Заказ сначала согласует управляющая, потом по нему можно принять товар.'}</span>
        <div className={s.toolbarEnd}>
          <Button variant="primary" onClick={() => setAdding(true)} disabled={adding}>
            + Заказ
          </Button>
        </div>
      </div>
      {adding && <OrderForm view={view} initialLines={initialLines} onDone={() => setAdding(false)} />}
      {view.orders.length === 0 ? (
        <Empty>Заказов пока нет.</Empty>
      ) : (
        <Table caption="Заказы поставщикам">
          <thead>
            <tr>
              <th>Заказ</th>
              <th>Поставщик</th>
              <th>Материалы</th>
              {manager && <th className={numClass}>Сумма по последним ценам</th>}
              <th>Статус</th>
              <th>
                <span className="visually-hidden">Действия</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {view.orders.map((o) => (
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
                        {l.receivedPacks > 0 && <span className={s.muted}>получено {l.receivedPacks}</span>}
                      </li>
                    ))}
                  </ul>
                  {o.comment && <span className={s.muted}>{o.comment}</span>}
                </td>
                {manager && (
                  <td className={numClass}>
                    {formatKop(linesTotal(o.lines) ?? 0)}
                    {o.lines.some((l) => !l.packPriceKop) && <span className={s.muted}>есть позиции без цены</span>}
                  </td>
                )}
                <td>
                  <Badge tone={ORDER_STATUS[o.status].tone}>{ORDER_STATUS[o.status].label}</Badge>
                  {o.reason && <span className={s.muted}>{o.reason}</span>}
                </td>
                <td>
                  <div className={s.rowActions}>
                    {o.status === 'review' && manager && (
                      <>
                        <Button variant="primary" disabled={decide.isPending} onClick={() => decide.mutate({ id: o.id, approve: true }, { onSuccess: () => toast.notify(`Заказ ${o.number} согласован.`), onError: toast.fail })}>
                          Согласовать
                        </Button>
                        <Button onClick={() => setClosing({ order: o, reject: true })}>Отклонить</Button>
                      </>
                    )}
                    {(o.status === 'approved' || o.status === 'partial') && <Button onClick={() => onReceive(o.id)}>Принять товар</Button>}
                    {((o.status === 'review' && !manager) || ((o.status === 'approved' || o.status === 'partial') && manager)) && (
                      <Button variant="ghost" onClick={() => setClosing({ order: o, reject: false })}>
                        {o.status === 'partial' ? 'Закрыть остаток' : 'Отменить'}
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {closing && (
        <ReasonModal
          title={`${closing.reject ? 'Отклонить' : closing.order.status === 'partial' ? 'Закрыть остаток по заказу' : 'Отменить'} ${closing.order.number}?`}
          text={closing.reject ? 'Ассистент увидит причину в списке заказов.' : 'Принять товар по этому заказу больше будет нельзя.'}
          action={closing.reject ? 'Отклонить' : 'Подтвердить'}
          onClose={() => setClosing(null)}
          run={(reason) => (closing.reject ? decide.mutateAsync({ id: closing.order.id, approve: false, reason }) : cancel.mutateAsync({ id: closing.order.id, reason }))}
        />
      )}
    </>
  );
}

function OrderForm({ view, initialLines, onDone }: { view: MaterialsView; initialLines?: { materialId: string; packs: number }[]; onDone: () => void }) {
  const toast = useToast();
  const [supplier, setSupplier] = useState('');
  const [comment, setComment] = useState('');
  const [lines, setLines] = useState<Line[]>(initialLines?.map((l) => ({ materialId: l.materialId, packs: String(l.packs) })) ?? [{ materialId: '', packs: '' }]);
  const key = useRef(crypto.randomUUID());
  const create = useOperationalMutation(api.createOrder);
  const setLine = (i: number, patch: Partial<Line>) => setLines((l) => l.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const ready = supplier.trim() && lines.every((l) => l.materialId && Number(l.packs) > 0);

  const submit = () =>
    create.mutate(
      { supplier, comment, lines: lines.map((l) => ({ materialId: l.materialId, packs: Number(l.packs) })), idempotencyKey: key.current },
      {
        onSuccess: () => {
          toast.notify('Заказ создан.');
          onDone();
        },
        onError: toast.fail,
      },
    );

  return (
    <Card accent aria-labelledby="order-form">
      <h2 id="order-form">Новый заказ</h2>
      <div className={s.grid}>
        <TextField label="Поставщик *" value={supplier} onChange={(e) => setSupplier(e.target.value)} list="order-suppliers" />
        <datalist id="order-suppliers">
          {view.suppliers.map((x) => (
            <option key={x} value={x} />
          ))}
        </datalist>
        <TextField label="Комментарий" value={comment} onChange={(e) => setComment(e.target.value)} />
      </div>
      <div className={s.lines}>
        {lines.map((l, i) => {
          const m = view.materials.find((x) => x.id === l.materialId);
          return (
            <div key={i} className={`${s.line} ${s.lineShort}`}>
              <SelectField label="Материал *" value={l.materialId} onChange={(e) => setLine(i, { materialId: e.target.value })}>
                <option value="">— выберите —</option>
                {view.materials
                  .filter((x) => x.id === l.materialId || !lines.some((y) => y.materialId === x.id))
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
              </SelectField>
              <TextField label="Упаковок *" type="number" min={1} value={l.packs} onChange={(e) => setLine(i, { packs: e.target.value })} hint={m ? `В упаковке ${m.packSize} ${m.unit}` : undefined} />
              <Button variant="ghost" disabled={lines.length === 1} onClick={() => setLines((x) => x.filter((_, n) => n !== i))} aria-label={`Убрать строку ${i + 1}`}>
                Убрать
              </Button>
            </div>
          );
        })}
        <div>
          <Button onClick={() => setLines((l) => [...l, { materialId: '', packs: '' }])} disabled={lines.length >= view.materials.length}>
            + Строка
          </Button>
        </div>
      </div>
      <div className={s.formActions}>
        <Button variant="primary" onClick={submit} disabled={!ready || create.isPending}>
          Создать заказ
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  );
}
