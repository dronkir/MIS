import { useState } from 'react';
import { useSession } from '../../app/session';
import { maskPhone } from '../../domain/masks';
import { formatDate, hhmm } from '../../domain/time';
import type { Patient, PatientSubmission, SubmissionData, SubmissionField } from '../../domain/types';
import { Badge, Button, Card, Table, TextField } from '../../ui';
import s from './arrival.module.css';

const FIELDS: [SubmissionField, string][] = [
  ['phone', 'Телефон'],
  ['passport', 'Паспорт: серия и номер'],
  ['passportIssued', 'Кем и когда выдан'],
  ['address', 'Адрес регистрации'],
  ['email', 'E-mail'],
  ['inn', 'ИНН'],
  ['sex', 'Пол'],
  ['representative', 'Законный представитель'],
];
const CHANNEL: Record<PatientSubmission['channel'], string> = { link: 'по ссылке', kiosk: 'в киоске', app: 'в приложении' };

const CONTACTS: SubmissionField[] = ['phone', 'email'];

function show(key: SubmissionField, data: SubmissionData): string {
  const v = data[key];
  if (!v) return '';
  if (typeof v === 'object') return `${v.fullName}, ${v.document}`;
  return key === 'phone' ? maskPhone(v) : v;
}

/** Пациент ввёл данные сам: сотрудник сверяет их с документами и принимает, а не набирает заново. */
export function SubmissionReview({
  patient,
  submission,
  busy,
  onReview,
}: {
  patient: Patient;
  submission: PatientSubmission;
  busy: boolean;
  onReview: (accept: SubmissionField[], note?: string) => void;
}) {
  const { can } = useSession();
  const hidden = (k: SubmissionField) => CONTACTS.includes(k) && !can('patient.contacts.view');
  const rows = FIELDS.filter(([k]) => submission.data[k] !== undefined).map(([key, label]) => ({
    key,
    label,
    hidden: hidden(key),
    now: hidden(key) ? '' : show(key, patient),
    next: hidden(key) ? '' : show(key, submission.data),
  }));
  const [accept, setAccept] = useState<SubmissionField[]>(() => rows.map((r) => r.key));
  const [note, setNote] = useState('');

  return (
    <Card accent aria-labelledby="submission-title">
      <div className={s.head}>
        <h2 id="submission-title">Пациент заполнил сам: проверьте</h2>
        <span className={s.muted}>
          {CHANNEL[submission.channel]}, {formatDate(submission.createdAt)} {hhmm(submission.createdAt)}
        </span>
      </div>
      <span className={s.muted}>Сверьте с паспортом и снимите отметку с того, что неверно. В карточку попадёт только отмеченное.</span>
      <Table caption="Данные от пациента">
        <thead>
          <tr>
            <th>Верно</th>
            <th>Поле</th>
            <th>В карточке</th>
            <th>Указал пациент</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>
                <input
                  type="checkbox"
                  aria-label={`${r.label}: верно`}
                  checked={accept.includes(r.key)}
                  onChange={(e) => setAccept((x) => (e.target.checked ? [...x, r.key] : x.filter((k) => k !== r.key)))}
                />
              </td>
              <td>{r.label}</td>
              <td>{r.hidden ? 'скрыто' : r.now || '—'}</td>
              <td>
                {r.hidden ? (
                  'Скрыто. Спросите пациента, верно ли он его ввёл'
                ) : (
                  <>
                    {r.next || 'очистить'} {r.now === r.next ? <Badge>Совпадает</Badge> : r.now ? <Badge tone="warn">Отличается</Badge> : <Badge tone="info">Новое</Badge>}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      {accept.length === 0 && <TextField label="Почему отклоняете *" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Например: данные другого человека" />}
      <div>
        <Button
          variant="primary"
          disabled={busy || (accept.length === 0 && !note.trim())}
          onClick={() => onReview(accept, note.trim() || undefined)}
        >
          {accept.length === 0 ? 'Отклонить всё' : accept.length === rows.length ? 'Всё верно, принять' : `Принять отмеченное (${accept.length} из ${rows.length})`}
        </Button>
      </div>
    </Card>
  );
}
