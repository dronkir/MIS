import { useState } from 'react';
import { api } from '../../data/api';
import { useOperationalMutation } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { hasUnsigned } from '../../domain/plan';
import { groupByCategory } from '../../domain/services';
import type { Service, TreatmentPlan } from '../../domain/types';
import { NoToothNote } from '../shared/NoToothNote';
import { Button, controlClass, LinkButton, useToast } from '../../ui';
import s from './visit.module.css';

/**
 * ПЛН-06: быстрое изменение плана прямо в приёме — для услуги сверх плана и острой боли.
 * Позиция добавляется в план по текущей цене и не может быть оказана, пока пациент не подпишет изменение.
 */
export function QuickPlanChange({ plan, appointmentId, services, tooth }: { plan: TreatmentPlan; appointmentId: string; services: Service[]; tooth?: number }) {
  const toast = useToast();
  const [serviceId, setServiceId] = useState('');
  /** null — поле не трогали: в нём зуб, выбранный на формуле. */
  const [typed, setTyped] = useState<string | null>(null);
  const toothText = typed ?? (tooth ? String(tooth) : '');
  const stage = plan.stages[plan.stages.length - 1] ?? 'Этап 1';
  const add = useOperationalMutation(() => api.addPlanItem(plan.id, stage, serviceId, toothText.trim(), appointmentId));
  const agree = useOperationalMutation(() => api.agreePlan(plan.id, plan.version));
  const pending = plan.agreedAt ? plan.items.filter((i) => i.pendingSince) : plan.items;
  const unsigned = hasUnsigned(plan) && plan.items.length > 0;
  const svc = services.find((x) => x.id === serviceId);

  return (
    <details className={s.quickPlan} open={unsigned}>
      <summary>Изменить план № {plan.number}: услуга сверх плана</summary>
      <p className={s.muted}>
        Добавленная услуга попадёт в план по прейскуранту ({stage}). Оказать её можно после подписи пациента: распечатайте план, пациент подписывает изменение, отметьте подпись.
      </p>
      <div className={s.addRow}>
        <input className={controlClass} aria-label="Зуб" placeholder="Зуб" inputMode="numeric" value={toothText} onChange={(e) => setTyped(e.target.value)} />
        <select className={controlClass} aria-label="Услуга для плана" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
          <option value="">Услуга из прейскуранта…</option>
          {groupByCategory(services).map(([category, list]) => (
            <optgroup key={category} label={category}>
              {list.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} · {formatKop(x.priceKop)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <Button
          disabled={!serviceId || add.isPending}
          onClick={() =>
            add.mutate(undefined, {
              onSuccess: () => {
                toast.notify(`${svc?.name ?? 'Услуга'} добавлена в план. Нужна подпись пациента.`);
                setServiceId('');
                setTyped(null);
              },
              onError: toast.fail,
            })
          }
        >
          Добавить в план
        </Button>
      </div>
      {svc && !svc.consultation && !toothText.trim() && <NoToothNote />}
      {unsigned && (
        <div className={s.quickSign}>
          <span>
            Ждёт подписи пациента: {pending.map((i) => `${i.name}${i.tooth ? ` (${i.tooth})` : ''}`).join(', ')} — на {formatKop(pending.reduce((n, i) => n + i.priceKop, 0))}.
          </span>
          <LinkButton to={`/plans/${plan.id}?visit=${appointmentId}`}>Открыть и распечатать план</LinkButton>
          <Button variant="primary" disabled={agree.isPending} onClick={() => agree.mutate(undefined, { onSuccess: () => toast.notify('Подпись пациента отмечена: услуги можно оказывать.'), onError: toast.fail })}>
            Пациент подписал изменение
          </Button>
        </div>
      )}
    </details>
  );
}
