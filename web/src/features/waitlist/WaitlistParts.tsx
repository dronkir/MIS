import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../data/api';
import type { WaitlistItem } from '../../data/contract';
import { useDirectory, useOperationalMutation } from '../../data/queries';
import { clinicParts, formatDate, hhmm } from '../../domain/time';
import { OTHER_REASON, WAITLIST_NOTE_MAX } from '../../domain/waitlist';
import { Badge, Button, Modal, SelectField, TextArea, useToast } from '../../ui';
import s from './waitlist.module.css';

/** Что нужно пациенту и кто внёс задачу: одинаково в листе и в карточке пациента. */
export function WaitlistDetails({ w }: { w: WaitlistItem }) {
  return (
    <>
      {w.complaint && <div>{w.complaint}</div>}
      {w.cancelledVisit && (
        <>
          {!w.complaint && <div>{w.cancelledVisit.title}</div>}
          <div className={s.muted}>Отменён визит {formatDate(w.cancelledVisit.start)}</div>
        </>
      )}
      {w.note && <div className={`${s.muted} ${s.note}`}>{w.note}</div>}
      <div className={s.muted}>
        Добавил(а) {w.createdBy}, {formatDate(w.createdAt)}
      </div>
    </>
  );
}

/** Чем закончилась закрытая задача. */
export function WaitlistOutcome({ w }: { w: WaitlistItem }) {
  if (!w.closed) return <Badge tone="info">Ждёт записи</Badge>;
  const { at, by, reason, comment, visit } = w.closed;
  return (
    <>
      <Badge tone={w.status === 'booked' ? 'ok' : 'neutral'}>{w.status === 'booked' ? 'Записан на визит' : 'Снят с листа'}</Badge>
      {visit && (
        <div>
          <Link to={`/schedule?date=${clinicParts(visit.start).date}&visit=${visit.appointmentId}`}>
            {formatDate(visit.start)}, {hhmm(visit.start)}
          </Link>{' '}
          · {visit.title}
        </div>
      )}
      {reason && <div>{reason}</div>}
      {comment && <div className={`${s.muted} ${s.note}`}>{comment}</div>}
      <div className={s.muted}>
        Закрыл(а) {by}, {formatDate(at)}
      </div>
    </>
  );
}

/** Снять с листа: причина из справочника и подробный комментарий. */
export function RemoveModal({ w, onClose }: { w: WaitlistItem; onClose: () => void }) {
  const toast = useToast();
  const reasons = useDirectory().data?.waitlistRemoveReasons ?? [];
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const remove = useOperationalMutation(() => api.removeFromWaitlist(w.id, reason, comment.trim() || undefined));
  const needsComment = reason === OTHER_REASON;
  return (
    <Modal open title="Снять с листа ожидания" onClose={onClose}>
      <p>
        {w.patientName}: {[w.taskType, w.specialty, formatDate(w.date)].filter(Boolean).join(', ')}. Задача уйдёт в закрытые и останется в карточке пациента.
      </p>
      <SelectField label="Причина *" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus>
        <option value="">— выберите —</option>
        {reasons.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </SelectField>
      <TextArea
        label={needsComment ? 'Комментарий *' : 'Комментарий'}
        className={s.wide}
        rows={5}
        maxLength={WAITLIST_NOTE_MAX}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        hint={needsComment ? 'Для причины «Другое» напишите, что случилось.' : 'Что сказал пациент, сколько раз звонили, когда вернуться к разговору.'}
      />
      <div className={s.formActions}>
        <Button
          variant="danger"
          disabled={!reason || (needsComment && !comment.trim()) || remove.isPending}
          onClick={() =>
            remove.mutate(undefined, {
              onSuccess: () => {
                toast.notify(`${w.patientName}: снят с листа ожидания.`);
                onClose();
              },
              onError: toast.fail,
            })
          }
        >
          Снять с листа
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Отмена
        </Button>
      </div>
    </Modal>
  );
}
