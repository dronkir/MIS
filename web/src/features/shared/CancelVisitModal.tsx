import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { AppointmentView, CancelToWaitlist } from '../../data/contract';
import { useDirectory, useOperationalMutation, useWaitlist } from '../../data/queries';
import { formatDate, hhmm } from '../../domain/time';
import { CANCELLED_VISIT_TYPE } from '../../domain/waitlist';
import { Button, Callout, LinkButton, Modal, SelectField, useToast } from '../../ui';
import { draftProblems, draftToInput, WaitlistFields, type WaitlistDraft } from '../waitlist/WaitlistFields';
import s from './backoffice.module.css';

/** Отмена визита с причиной. Пациента можно сразу внести в лист ожидания: данные берутся из визита. */
export function CancelVisitModal({ visit, initialReason = '', onClose }: { visit: AppointmentView; initialReason?: string; onClose: () => void }) {
  const { can, today } = useSession();
  const toast = useToast();
  const directory = useDirectory().data;
  const doctor = directory?.employees.find((e) => e.id === visit.doctorId);
  const canWait = can('appointment.create');
  const waiting = (useWaitlist(canWait).data ?? []).filter((w) => w.patientId === visit.patientId);
  const [reason, setReason] = useState(initialReason);
  const [toWaitlist, setToWaitlist] = useState(false);
  const [edits, setEdits] = useState<Partial<WaitlistDraft>>({});
  // Врач заболел или уволен — ждать именно его незачем, пока сотрудник не выберет сам.
  const draft: WaitlistDraft = {
    taskType: directory?.waitlistTaskTypes.includes(CANCELLED_VISIT_TYPE) ? CANCELLED_VISIT_TYPE : '',
    specialty: doctor?.specialty ?? '',
    doctorId: doctor && !doctor.dismissed && reason !== 'Болезнь врача' ? doctor.id : '',
    date: '',
    note: '',
    ...edits,
  };
  const duplicate = waiting.find((w) => w.specialty === draft.specialty);
  const problems = toWaitlist ? draftProblems(draft, today) : [];
  const cancel = useOperationalMutation((waitlist: CancelToWaitlist | undefined) => api.setStatus(visit.id, 'cancelled', visit.version, reason, waitlist));

  return (
    <Modal open title="Отменить визит" onClose={onClose}>
      <p>
        {visit.patientFullName}, {formatDate(visit.start)} в {hhmm(visit.start)}. Слот сразу освободится. Если пациенту просто неудобно время, предложите перенос.
      </p>
      <SelectField label="Причина отмены *" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus>
        <option value="">— выберите —</option>
        {(directory?.cancelReasons ?? []).map((r) => (
          <option key={r}>{r}</option>
        ))}
      </SelectField>
      {canWait && (
        <label className={s.checkRow}>
          <input type="checkbox" checked={toWaitlist} onChange={(e) => setToWaitlist(e.target.checked)} />
          Внести в лист ожидания
        </label>
      )}
      {toWaitlist && (
        <>
          <span className={s.muted}>Тема: {visit.title} (из отменяемого визита)</span>
          <div className={s.grid}>
            <WaitlistFields value={draft} onChange={(patch) => setEdits((e) => ({ ...e, ...patch }))} />
          </div>
          {duplicate && (
            <Callout tone="warn" title="Пациент уже в листе ожидания">
              <span>
                {duplicate.doctorName ?? 'Любой врач'}, {duplicate.specialty}, {formatDate(duplicate.date)}. Снимите отметку, чтобы просто отменить визит.
              </span>
            </Callout>
          )}
          {problems.map((p) => (
            <Callout key={p} tone="danger" role="alert">
              {p}
            </Callout>
          ))}
        </>
      )}
      <div className={s.formActions}>
        <Button
          variant="danger"
          disabled={!reason || cancel.isPending || problems.length > 0 || (toWaitlist && !!duplicate)}
          onClick={() =>
            cancel.mutate(toWaitlist ? draftToInput(draft) : undefined, {
              onSuccess: () => {
                toast.notify(toWaitlist ? 'Визит отменён, пациент внесён в лист ожидания.' : 'Визит отменён, слот освобождён.');
                onClose();
              },
              onError: toast.fail,
            })
          }
        >
          {toWaitlist ? 'Отменить и внести в лист' : 'Отменить визит'}
        </Button>
        <LinkButton to={`/booking?reschedule=${visit.id}`}>Перенести</LinkButton>
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
      </div>
    </Modal>
  );
}
