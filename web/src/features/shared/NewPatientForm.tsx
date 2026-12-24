import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import { ApiError } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { checkBirthDate, phoneError } from '../../domain/masks';
import { Button, Callout, MaskedDateField, PhoneField, TextField, useToast } from '../../ui';
import s from './NewPatientForm.module.css';

const EMPTY = { lastName: '', firstName: '', middleName: '', phone: '', birth: '' };

/** Новая карточка по минимуму данных с проверкой на дубль. onDone получает созданного или найденного пациента. */
export function NewPatientForm({ onDone }: { onDone: (patientId: string) => void }) {
  const toast = useToast();
  const { today } = useSession();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [dup, setDup] = useState<{ patientId: string; name: string; birthDate: string; reason?: 'phone' | 'person' } | null>(null);
  const createPatient = useOperationalMutation(api.createPatient);

  const save = (force = false) => {
    const birth = checkBirthDate(form.birth, today);
    const birthDate = 'iso' in birth ? birth.iso : null;
    const errs: Record<string, string> = {};
    if (!form.lastName.trim()) errs.lastName = 'Укажите фамилию';
    if (!form.firstName.trim()) errs.firstName = 'Укажите имя';
    const pe = phoneError(form.phone);
    if (pe) errs.phone = pe;
    if ('error' in birth) errs.birth = birth.error;
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    createPatient.mutate(
      { lastName: form.lastName.trim(), firstName: form.firstName.trim(), middleName: form.middleName.trim(), phone: form.phone.trim(), birthDate: birthDate!, force },
      {
        onSuccess: (p) => {
          toast.notify('Карточка создана. Паспорт и остальные данные — при первом визите.');
          setForm(EMPTY);
          setDup(null);
          onDone(p.id);
        },
        onError: (e) => {
          if (e instanceof ApiError && e.code === 'POSSIBLE_DUPLICATE') setDup(e.details as typeof dup);
          else toast.fail(e);
        },
      },
    );
  };

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <>
      <div className={s.newGrid}>
        <TextField label="Фамилия *" value={form.lastName} onChange={set('lastName')} error={errors.lastName} autoComplete="off" />
        <TextField label="Имя *" value={form.firstName} onChange={set('firstName')} error={errors.firstName} autoComplete="off" />
        <TextField label="Отчество" value={form.middleName} onChange={set('middleName')} autoComplete="off" />
        <PhoneField label="Телефон *" value={form.phone} onValue={(v) => setForm((f) => ({ ...f, phone: v }))} error={errors.phone} />
        <MaskedDateField label="Дата рождения *" value={form.birth} onValue={(v) => setForm((f) => ({ ...f, birth: v }))} error={errors.birth} />
      </div>
      {dup && (
        <Callout tone="warn" role="alert" title="Возможный дубль">
          <span>
            {dup.reason === 'person' ? 'Такое ФИО и дата рождения уже есть у пациента' : 'Этот телефон уже есть у пациента'} <b>{dup.name}, {dup.birthDate}</b>.
          </span>
          <span className={s.dupActions}>
            <Button
              onClick={() => {
                setDup(null);
                onDone(dup.patientId);
              }}
            >
              Выбрать этого пациента
            </Button>
            <Button variant="ghost" onClick={() => save(true)}>
              Всё равно создать нового
            </Button>
          </span>
        </Callout>
      )}
      <div className={s.newActions}>
        <Button onClick={() => save(false)} disabled={createPatient.isPending}>
          Создать карточку
        </Button>
        <span className={s.muted}>Паспорт, адрес, ИНН заполняются при первом визите.</span>
      </div>
    </>
  );
}
