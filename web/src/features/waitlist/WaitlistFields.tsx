import { useSession } from '../../app/session';
import type { CancelToWaitlist } from '../../data/contract';
import { useDirectory } from '../../data/queries';
import { SelectField, TextField } from '../../ui';

export interface WaitlistDraft {
  specialty: string;
  doctorId: string;
  date: string;
  note: string;
}

export const draftProblems = (d: WaitlistDraft, today: string) =>
  [!d.specialty && 'Укажите специализацию.', !d.date && 'Укажите дату.', d.date && d.date < today && 'Эта дата уже прошла: укажите сегодняшнюю или будущую.'].filter(Boolean) as string[];

export const draftToInput = (d: WaitlistDraft): CancelToWaitlist => ({
  specialty: d.specialty,
  doctorId: d.doctorId || undefined,
  date: d.date,
  note: d.note.trim() || undefined,
});

/** К кому и когда записать: общие поля формы листа ожидания и отмены визита. */
export function WaitlistFields({ value, onChange }: { value: WaitlistDraft; onChange: (patch: Partial<WaitlistDraft>) => void }) {
  const { today } = useSession();
  const employees = (useDirectory().data?.employees ?? []).filter((e) => !e.dismissed);
  return (
    <>
      <SelectField label="Специализация *" value={value.specialty} onChange={(e) => onChange({ specialty: e.target.value, doctorId: '' })}>
        <option value="">— выберите —</option>
        {[...new Set(employees.map((e) => e.specialty))].map((sp) => (
          <option key={sp}>{sp}</option>
        ))}
      </SelectField>
      <SelectField
        label="Врач"
        value={value.doctorId}
        onChange={(e) => onChange({ doctorId: e.target.value })}
        disabled={!value.specialty}
        hint="Пусто — любой врач специализации: так пациент дождётся быстрее."
      >
        <option value="">Любой врач</option>
        {employees
          .filter((e) => e.specialty === value.specialty)
          .map((e) => (
            <option key={e.id} value={e.id}>
              {e.fullName}
            </option>
          ))}
      </SelectField>
      <TextField label="Дата *" type="date" value={value.date} min={today} onChange={(e) => onChange({ date: e.target.value })} hint="На какой день нужна запись." />
      <TextField label="Комментарий" value={value.note} onChange={(e) => onChange({ note: e.target.value })} placeholder="Например: только после 18:00" />
    </>
  );
}
