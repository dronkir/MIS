import { useState } from 'react';
import { fatal } from '../../data/connection';
import { usePlan } from '../../data/queries';
import { formatKop } from '../../domain/money';
import { stagesHidden } from '../../domain/plan';
import { formatDate } from '../../domain/time';
import type { TreatmentPlan } from '../../domain/types';
import { Badge, ErrorState, Loading } from '../../ui';
import s from './plan.module.css';

/** Состав плана только для просмотра: этапы, зубы, услуги, цена и что уже сделано. */
export function PlanItems({ plan }: { plan: TreatmentPlan }) {
  if (plan.items.length === 0) return <span className={s.muted}>В плане пока нет услуг.</span>;
  return (
    <div className={s.itemsView}>
      {plan.stages.map((stage) => {
        const items = plan.items.filter((i) => i.stage === stage);
        if (items.length === 0) return null;
        return (
          <section key={stage} aria-label={stage}>
            {!stagesHidden(plan) && <b>{stage}</b>}
            <ul>
              {items.map((i) => (
                <li key={i.id}>
                  <span className={s.itemTooth}>{i.tooth || '—'}</span>
                  <span className={s.grow}>
                    {i.name}
                    <span className={s.itemState}>
                      {i.state === 'done' ? (
                        <Badge tone="ok">Выполнено {i.doneAt ? formatDate(i.doneAt) : ''}</Badge>
                      ) : !plan.agreedAt || i.pendingSince ? (
                        <Badge tone="warn">Ждёт подписи пациента</Badge>
                      ) : (
                        <Badge>Запланировано</Badge>
                      )}
                    </span>
                  </span>
                  <span className={s.itemPrice}>{formatKop(i.priceKop)}</span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function LoadedPlan({ planId }: { planId: string }) {
  const plan = usePlan(planId);
  if (plan.isLoading) return <Loading what="Загружаю план" />;
  if (fatal(plan.error) || !plan.data) return <ErrorState error={plan.error} />;
  return <PlanItems plan={plan.data} />;
}

/** «Раскрыть план» там, где в списке видна только его сводка. Состав грузится при раскрытии. */
export function PlanExpander({ planId, number, open: initial = false }: { planId: string; number: number; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className="no-print">
      <button type="button" className={s.expander} aria-expanded={open} aria-label={`${open ? 'Свернуть' : 'Раскрыть'} план № ${number}`} onClick={() => setOpen((v) => !v)}>
        {open ? 'Свернуть план ▴' : 'Раскрыть план ▾'}
      </button>
      {open && <LoadedPlan planId={planId} />}
    </div>
  );
}
