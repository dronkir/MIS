import { useState } from 'react';
import { api } from '../../data/api';
import type { AppointmentView } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { Button, Modal } from '../../ui';
import s from '../shared/backoffice.module.css';

type Credit = ReturnType<typeof useOperationalMutation<string, Awaited<ReturnType<typeof api.creditVisit>>>>;

/**
 * Перевод визита в долг с подтверждением: чек «Передача в кредит» отменить нельзя.
 * Вызывается как обычная мутация; чек уходит в кассу только после «Да» в окне `dialog`.
 */
export function useConfirmedCredit(visit: AppointmentView) {
  const credit: Credit = useOperationalMutation(api.creditVisit);
  const [asked, setAsked] = useState<Parameters<Credit['mutate']> | null>(null);
  const dialog = asked && (
    <Modal open title={`Перевести в долг ${formatKop(visit.dueKop)}?`} onClose={() => setAsked(null)}>
      <p>
        {visit.patientFullName} уходит без оплаты. Касса пробьёт чек «Передача в кредит» на <b>{formatKop(visit.dueKop)}</b>, сумма станет долгом пациента. Отменить этот чек нельзя.
      </p>
      <div className={s.formActions}>
        <Button
          variant="danger"
          onClick={() => {
            setAsked(null);
            credit.mutate(...asked);
          }}
        >
          Да, перевести в долг
        </Button>
        <Button autoFocus onClick={() => setAsked(null)}>
          Нет, вернуться к оплате
        </Button>
      </div>
    </Modal>
  );
  return { isPending: credit.isPending, mutate: (...args: Parameters<Credit['mutate']>) => setAsked(args), dialog };
}
