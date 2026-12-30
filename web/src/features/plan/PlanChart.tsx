import { useState } from 'react';
import { api } from '../../data/api';
import { useChartsOf, useOperationalMutation } from '../../data/queries';
import { plannedTeeth, toggleTooth } from '../../domain/plan';
import { formatDate } from '../../domain/time';
import type { ToothStatus, TreatmentPlan } from '../../domain/types';
import { Button, Card, Loading, useToast } from '../../ui';
import { DentalChart } from '../visit/DentalChart';
import s from './plan.module.css';

/**
 * ЗФ-05 (решение владельца 21.12.2026): зубная формула заполняется на этапе плана лечения.
 * Выбранные зубы подставляются в «Добавить услугу в план». В приёме формула только для просмотра.
 */
export function PlanChart({
  plan,
  visitId,
  editable,
  picked,
  onPicked,
}: {
  plan: TreatmentPlan;
  visitId?: string;
  editable: boolean;
  picked: number[];
  onPicked: (teeth: number[]) => void;
}) {
  const toast = useToast();
  const charts = useChartsOf(plan.patientId);
  const [teeth, setTeeth] = useState<Partial<Record<number, ToothStatus>> | null>(null);
  const save = useOperationalMutation(() => api.saveChart({ patientId: plan.patientId, planId: plan.id, appointmentId: visitId, teeth: teeth ?? {} }));

  if (charts.isLoading) return <Loading what="Загружаю формулу" />;
  const last = charts.data?.[0];
  const shown = teeth ?? last?.teeth ?? {};
  const dirty = teeth !== null;

  return (
    <Card aria-labelledby="plan-chart-title" className="no-print">
      <div className={s.chartHead}>
        <h2 id="plan-chart-title">Зубная формула (FDI)</h2>
        <span className={s.muted}>{last ? `Последний снимок ${formatDate(last.takenAt)}` : 'Формула ещё не заполнялась'}</span>
      </div>
      <DentalChart
        teeth={shown}
        selected={picked}
        onToggle={(n) => onPicked(toggleTooth(picked, n))}
        onClear={() => onPicked([])}
        marked={plannedTeeth(plan)}
        onSetStatus={editable ? (st) => setTeeth({ ...shown, ...Object.fromEntries(picked.map((n) => [n, st])) }) : undefined}
      />
      <span className={s.muted}>
        Можно выбрать несколько зубов: они подставятся в «Добавить услуги в план». Зелёная полоса — зубы с невыполненными позициями плана.
        {visitId ? ' Сохранённая формула попадёт в запись этого приёма.' : ''}
      </span>
      {editable && (
        <div className={s.visitStep}>
          <Button
            variant="primary"
            disabled={!dirty || save.isPending}
            onClick={() =>
              save.mutate(undefined, {
                onSuccess: () => {
                  setTeeth(null);
                  toast.notify('Формула сохранена.');
                },
                onError: toast.fail,
              })
            }
          >
            Сохранить формулу
          </Button>
          {dirty && (
            <Button variant="ghost" onClick={() => setTeeth(null)}>
              Отменить изменения
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}
