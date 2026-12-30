import { useState } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { PatientPatch } from '../../data/contract';
import { useOperationalMutation } from '../../data/queries';
import { contractErrors, contractForm, isMinor } from '../../domain/arrival';
import { checkBirthDate, maskPhone, phoneError } from '../../domain/masks';
import { formatDate } from '../../domain/time';
import type { Patient } from '../../domain/types';
import { Button, MaskedDateField, PhoneField, SelectField, TextField, useToast } from '../../ui';
import s from './patient.module.css';

const PLAIN = ['lastName', 'firstName', 'middleName', 'phone', 'passport', 'passportIssued', 'address', 'email', 'inn'] as const;

const formOf = (p: Patient) => ({
  ...contractForm(p),
  lastName: p.lastName,
  firstName: p.firstName,
  middleName: p.middleName,
  phone: maskPhone(p.phone),
  birth: formatDate(p.birthDate),
});

/** Правка карточки. Паспорт и адрес здесь не обязательны: их требует только оформление прихода. */
export function PatientEditForm({ patient, onClose }: { patient: Patient; onClose: () => void }) {
  const { today } = useSession();
  const toast = useToast();
  const [initial] = useState(() => formOf(patient));
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const update = useOperationalMutation((patch: PatientPatch) => api.updatePatient(patient.id, patch));

  const birth = checkBirthDate(form.birth, today);
  const minor = isMinor('iso' in birth ? birth.iso : patient.birthDate, today);
  const withRepresentative = minor || Boolean(initial.repName);

  const save = () => {
    const repName = form.repName.trim();
    const repDoc = form.repDoc.trim();
    const { email, inn } = contractErrors({ ...form, email: form.email.trim(), inn: form.inn.trim() }, false);
    const errs = {
      lastName: form.lastName.trim() ? undefined : 'Укажите фамилию',
      firstName: form.firstName.trim() ? undefined : 'Укажите имя',
      phone: phoneError(form.phone) ?? undefined,
      birth: 'error' in birth ? birth.error : undefined,
      email,
      inn,
      repName: repDoc && !repName ? 'Укажите ФИО представителя' : undefined,
      repDoc: repName && !repDoc ? 'Укажите документ представителя' : undefined,
    };
    setErrors(errs);
    if (Object.values(errs).some(Boolean) || !('iso' in birth)) return;

    // Отправляем только изменённое: чужую правку соседнего поля не затираем.
    const patch: PatientPatch = {};
    for (const k of PLAIN) if (form[k].trim() !== initial[k]) patch[k] = form[k].trim();
    if (birth.iso !== patient.birthDate) patch.birthDate = birth.iso;
    if (form.sex !== initial.sex) patch.sex = form.sex as Patient['sex'];
    if (repName !== initial.repName || repDoc !== initial.repDoc) patch.representative = repName ? { fullName: repName, document: repDoc } : null;
    if (Object.keys(patch).length === 0) return onClose();
    update.mutate(patch, {
      onSuccess: () => {
        toast.notify('Данные пациента сохранены.');
        onClose();
      },
      onError: toast.fail,
    });
  };

  const change = (k: keyof typeof form, value: string) => {
    setForm((f) => ({ ...f, [k]: value }));
    setErrors((e) => ({ ...e, [k]: undefined }));
  };
  const field = (k: keyof typeof form) => ({
    value: form[k],
    error: errors[k],
    onChange: (e: { target: { value: string } }) => change(k, e.target.value),
    autoComplete: 'off',
  });

  return (
    <form
      className={s.stack}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className={s.editGrid}>
        <TextField label="Фамилия *" {...field('lastName')} autoFocus />
        <TextField label="Имя *" {...field('firstName')} />
        <TextField label="Отчество" {...field('middleName')} />
        <MaskedDateField label="Дата рождения *" value={form.birth} onValue={(v) => change('birth', v)} error={errors.birth} />
        <SelectField label="Пол" value={form.sex} onChange={field('sex').onChange}>
          <option value="">Не указан</option>
          <option value="Ж">Женский</option>
          <option value="М">Мужской</option>
        </SelectField>
        <PhoneField label="Телефон *" value={form.phone} onValue={(v) => change('phone', v)} error={errors.phone} />
        <TextField label="E-mail" type="email" {...field('email')} />
        <TextField label="Паспорт: серия и номер" {...field('passport')} />
        <TextField label="Кем и когда выдан" {...field('passportIssued')} />
        <TextField label="Адрес регистрации" {...field('address')} />
        <TextField label="ИНН" inputMode="numeric" {...field('inn')} />
        {withRepresentative && (
          <>
            <TextField label="Законный представитель: ФИО" {...field('repName')} />
            <TextField label="Документ представителя" {...field('repDoc')} />
          </>
        )}
      </div>
      <div className={s.actions}>
        <Button type="submit" variant="primary" disabled={update.isPending}>
          Сохранить
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Отмена
        </Button>
      </div>
    </form>
  );
}
