import { useState } from 'react';
import { api } from '../../data/api';
import { useDirectory, useOperationalMutation, useRevenuePlan } from '../../data/queries';
import { formatKop, kopToInput, parseRub } from '../../domain/money';
import { formatMonth } from '../../domain/time';
import type { Employee, RevenuePlanLine } from '../../domain/types';
import { Button, Callout, ErrorState, Loading, Modal, TextField, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

const CLINIC = '';

/** ОТЧ-05: план выручки на месяц по клинике и по каждому врачу. Пустое поле — плана нет. */
export function PlanModal({ month, onClose }: { month: string; onClose: () => void }) {
  const plan = useRevenuePlan(month);
  const directory = useDirectory();
  const error = plan.error ?? directory.error;
  return (
    <Modal open title={`План выручки: ${formatMonth(`${month}-01`)}`} onClose={onClose}>
      {error ? <ErrorState error={error} /> : plan.data && directory.data ? <PlanForm month={month} lines={plan.data} doctors={directory.data.employees.filter((d) => !d.dismissed || plan.data.some((l) => l.doctorId === d.id))} onClose={onClose} /> : <Loading />}
    </Modal>
  );
}

function PlanForm({ month, lines, doctors, onClose }: { month: string; lines: RevenuePlanLine[]; doctors: Employee[]; onClose: () => void }) {
  const toast = useToast();
  const save = useOperationalMutation((x: RevenuePlanLine[]) => api.saveRevenuePlan(month, x));
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.doctorId ?? CLINIC, kopToInput(l.amountKop)])));
  const fields = [{ id: CLINIC, label: 'Клиника, ₽' }, ...doctors.map((d) => ({ id: d.id, label: `${d.shortName}, ₽` }))];
  const kop = (id: string) => parseRub(values[id] ?? '');
  const bad = (id: string) => Boolean((values[id] ?? '').trim()) && kop(id) === 0;
  const doctorsSum = doctors.reduce((n, d) => n + kop(d.id), 0);
  const submit = () =>
    save.mutate(
      fields.filter((f) => kop(f.id) > 0).map((f) => ({ doctorId: f.id || undefined, amountKop: kop(f.id) })),
      {
        onSuccess: () => {
          toast.notify('План сохранён.');
          onClose();
        },
        onError: toast.fail,
      },
    );
  return (
    <>
      <div className={s.grid}>
        {fields.map((f) => (
          <TextField
            key={f.id}
            label={f.label}
            inputMode="decimal"
            value={values[f.id] ?? ''}
            error={bad(f.id) ? 'Укажите сумму больше нуля или оставьте поле пустым.' : undefined}
            onChange={(e) => setValues((v) => ({ ...v, [f.id]: e.target.value }))}
          />
        ))}
      </div>
      {doctorsSum > 0 && doctorsSum !== kop(CLINIC) && (
        <Callout tone="warn">
          Планы врачей в сумме: {formatKop(doctorsSum)}. План клиники: {formatKop(kop(CLINIC))}. Сохранить можно, но цифры не сойдутся.
        </Callout>
      )}
      <div className={s.formActions}>
        <Button variant="primary" disabled={save.isPending || fields.some((f) => bad(f.id))} onClick={submit}>
          Сохранить план
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Отмена
        </Button>
      </div>
    </>
  );
}
