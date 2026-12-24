import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { usePricelistMutation } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { parsePrice, type PricelistService } from '../../domain/pricelist';
import { formatDate } from '../../domain/time';
import { Button, Modal, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

/** ПРС-02: цена с даты. Прошедшие цены видны, но не меняются. */
export function PriceModal({ service, onClose }: { service: PricelistService; onClose: () => void }) {
  const { today } = useSession();
  const toast = useToast();
  const [price, setPrice] = useState('');
  const [from, setFrom] = useState(today);
  const save = usePricelistMutation((priceKop: number) => api.setServicePrice(service.id, priceKop, from));
  const cancel = usePricelistMutation((date: string) => api.cancelServicePrice(service.id, date));
  const priceKop = parsePrice(price);
  const current = service.prices.find((p) => p.from <= today);

  return (
    <Modal open title={`Цена: ${service.name}`} onClose={onClose}>
      <div className={s.grid}>
        <TextField
          label="Новая цена, ₽ *"
          inputMode="decimal"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          error={price && priceKop === undefined ? 'Число в рублях, например 5500' : undefined}
          autoFocus
        />
        <TextField label="Действует с *" type="date" min={today} value={from} onChange={(e) => setFrom(e.target.value)} />
      </div>
      <p className={s.muted}>В подписанных планах цена не изменится (ПЛН-03).</p>
      <div className={s.formActions}>
        <Button
          variant="primary"
          disabled={priceKop === undefined || !from || from < today || save.isPending}
          onClick={() =>
            save.mutate(priceKop!, {
              onSuccess: () => {
                toast.notify(`Цена ${formatKop(priceKop!)} действует с ${formatDate(from)}.`);
                onClose();
              },
              onError: toast.fail,
            })
          }
        >
          Назначить
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
      {service.prices.length > 0 && (
        <>
          <h3>История цен</h3>
          <ul className={s.list}>
            {service.prices.map((p) => (
              <li key={p.from}>
                с {formatDate(p.from)}: <span className={p === current ? s.strong : undefined}>{formatKop(p.priceKop)}</span>
                {p === current && ' (действует)'}
                {p.who && `, ${p.who}`}{' '}
                {p.from > today && (
                  <Button variant="ghost" disabled={cancel.isPending} aria-label={`Отменить цену с ${formatDate(p.from)}`} onClick={() => cancel.mutate(p.from, { onSuccess: () => toast.notify('Будущая цена отменена.'), onError: toast.fail })}>
                    Отменить
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
