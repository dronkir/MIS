import { useState } from 'react';
import { ASK, ASK_ORDER, askedFieldError, type ContractField, isPassportField, maskPassport } from '../../domain/arrival';
import type { KioskData } from '../../domain/kiosk';
import { InputScreen } from './InputScreen';
import s from './kiosk.module.css';

/** Шаг 1 администратора («Данные для договора»), только недостающее. ИНН нужен для вычета, его спросит администратор. */
export function DataSteps({ missing, minor, busy, error, onDone, onLeave }: { missing: ContractField[]; minor: boolean; busy: boolean; error?: string; onDone: (d: KioskData) => void; onLeave: () => void }) {
  const fields = ASK_ORDER.filter((f) => missing.includes(f) || f === 'email');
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
          pad={field === 'email' ? 'en' : isPassportField(field, minor) ? 'digits' : 'ru'}
          mask={isPassportField(field, minor) ? maskPassport : undefined}
          initial={data[field]}
          optional={field === 'email'}
          busy={busy}
          check={(v) => (v || field === 'email' ? askedFieldError(field, v, minor) : 'Заполните поле или нажмите «Заполню у администратора»')}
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
