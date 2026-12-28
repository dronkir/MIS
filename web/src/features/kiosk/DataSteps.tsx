import { useState } from 'react';
import { contractErrors, type ContractField, type ContractForm } from '../../domain/arrival';
import type { KioskData } from '../../domain/kiosk';
import { InputScreen } from './InputScreen';
import s from './kiosk.module.css';

type Field = Exclude<ContractField, 'inn'>;
const ORDER: Field[] = ['sex', 'passport', 'passportIssued', 'address', 'repName', 'repDoc', 'email'];
const EMPTY: ContractForm = { passport: '', passportIssued: '', address: '', email: '', inn: '', sex: '', repName: '', repDoc: '' };

const maskPassport = (raw: string) => {
  const d = raw.replace(/\D/g, '').slice(0, 10);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join(' ');
};

const ASK: Record<Exclude<Field, 'sex'>, { title: string; childTitle?: string; hint?: string; placeholder?: string }> = {
  passport: { title: 'Серия и номер паспорта', childTitle: 'Свидетельство о рождении или паспорт ребёнка: серия и номер', placeholder: '00 00 000000' },
  passportIssued: { title: 'Кем и когда выдан паспорт', childTitle: 'Кем и когда выдан документ ребёнка', hint: 'Как в документе. Можно сокращать' },
  address: { title: 'Адрес регистрации', hint: 'Город, улица, дом, квартира' },
  repName: { title: 'Фамилия, имя и отчество родителя', hint: 'Или другого законного представителя' },
  repDoc: { title: 'Паспорт родителя: серия и номер', placeholder: '00 00 000000' },
  email: { title: 'Электронная почта для чека', hint: 'Необязательно. Можно пропустить', placeholder: 'name@mail.ru' },
};

/** Шаг 1 администратора («Данные для договора»), только недостающее. ИНН нужен для вычета, его спросит администратор. */
export function DataSteps({ missing, minor, busy, error, onDone, onLeave }: { missing: ContractField[]; minor: boolean; busy: boolean; error?: string; onDone: (d: KioskData) => void; onLeave: () => void }) {
  const fields = ORDER.filter((f) => missing.includes(f) || f === 'email');
  const [at, setAt] = useState(0);
  const [data, setData] = useState<KioskData>({});
  const field = fields[at];
  const next = (value: string) => {
    const all = { ...data, [field]: value };
    setData(all);
    if (at + 1 < fields.length) setAt(at + 1);
    else onDone(all);
  };
  const back = at > 0 ? () => setAt(at - 1) : undefined;

  return (
    <>
      <Progress at={at} of={fields.length} what="Данные для договора" />
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
      {field === 'sex' ? (
        <div className={s.step}>
          <div className={s.ask}>
            <h1>{minor ? 'Пол ребёнка' : 'Ваш пол'}</h1>
            <p className={s.hint}>Нужен для медицинской карты</p>
          </div>
          <div className={s.choices}>
            <button type="button" className={s.choice} onClick={() => next('Ж')}>
              Женский
            </button>
            <button type="button" className={s.choice} onClick={() => next('М')}>
              Мужской
            </button>
          </div>
        </div>
      ) : (
        <InputScreen
          key={field}
          title={(minor && ASK[field].childTitle) || ASK[field].title}
          hint={ASK[field].hint}
          placeholder={field === 'passport' && minor ? undefined : ASK[field].placeholder}
          // В свидетельстве о рождении серия с буквами, поэтому там обычная клавиатура.
          pad={field === 'email' ? 'en' : field === 'repDoc' || (field === 'passport' && !minor) ? 'digits' : 'ru'}
          mask={field === 'repDoc' || (field === 'passport' && !minor) ? maskPassport : undefined}
          initial={data[field]}
          optional={field === 'email'}
          busy={busy}
          check={(v) => {
            if ((field === 'repDoc' || (field === 'passport' && !minor)) && v.replace(/\D/g, '').length !== 10) return 'В серии и номере 10 цифр';
            return v ? contractErrors({ ...EMPTY, [field]: v }, minor)[field] : 'Заполните поле или нажмите «Заполню у администратора»';
          }}
          onBack={back}
          onNext={next}
        />
      )}
      <button type="button" className={s.link} onClick={onLeave}>
        Заполню у администратора
      </button>
    </>
  );
}

export function Progress({ at, of, what }: { at: number; of: number; what: string }) {
  return (
    <div className={s.progress}>
      <span>
        {what}: {at + 1} из {of}
      </span>
      <progress max={of} value={at + 1} aria-label={what} />
    </div>
  );
}
