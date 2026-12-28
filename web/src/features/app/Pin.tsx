import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { PIN_LENGTH } from '../../domain/app';
import { Button } from '../../ui';
import { Problem } from '../cabinet/shared';
import { useApp } from './client';
import s from './app.module.css';

/** Код придумывают сразу после входа по SMS: сеанс долгий, а в приложении сведения о визитах к врачу. */
export function PinSetup({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const { device } = useApp();
  const [first, setFirst] = useState('');
  const [error, setError] = useState<string>();
  const [offer, setOffer] = useState(false);
  const save = async (pin: string) => {
    if (!first) {
      setError(undefined);
      return setFirst(pin);
    }
    if (pin !== first) {
      setFirst('');
      return setError('Коды не совпали. Придумайте код ещё раз.');
    }
    await device.setPin(pin);
    if ((await device.biometrics()) === 'off') setOffer(true);
    else onDone();
  };
  if (offer) {
    return (
      <div className={s.pin}>
        <h1>Входить по лицу или отпечатку?</h1>
        <p>Код тоже останется: он понадобится, если телефон вас не узнает.</p>
        <div className={s.stack}>
          <Button variant="primary" size="lg" block onClick={() => void device.setBiometrics(true).then(onDone)}>
            Включить
          </Button>
          <Button size="lg" block onClick={onDone}>
            Входить по коду
          </Button>
        </div>
      </div>
    );
  }
  return (
    <PinPad
      key={first}
      title={first ? 'Повторите код' : 'Придумайте код для входа'}
      hint={first ? undefined : 'Его спросим при каждом открытии приложения, SMS больше не понадобится'}
      error={error}
      onPin={save}
      extra={onCancel && { label: 'Отмена', onClick: onCancel }}
    />
  );
}

export function PinLock({ onUnlock, onForgot }: { onUnlock: () => void; onForgot: () => Promise<void> }) {
  const { device } = useApp();
  const [left, setLeft] = useState<number>();
  const [failed, setFailed] = useState(false);
  const [face, setFace] = useState(false);
  /** Без связи сеанс не закрыть, поэтому экран остаётся запертым, а не открывает путь к новому коду. */
  const forgot = useMutation({ mutationFn: onForgot });
  useEffect(() => {
    void device.biometrics().then((b) => setFace(b === 'on'));
    void device.pinAttemptsLeft().then(setLeft);
  }, [device]);
  const check = async (pin: string) => {
    const r = await device.checkPin(pin);
    if (r.ok) return onUnlock();
    setFailed(true);
    setLeft(r.left);
    if (r.left === 0) forgot.mutate();
  };
  if (left === undefined) return null;
  if (left === 0) {
    return (
      <div className={s.pin}>
        <h1>Войдите по SMS</h1>
        <p>Код введён неверно несколько раз. Подтвердите номер телефона и придумайте новый код.</p>
        {forgot.error && <Problem error={forgot.error} />}
        <Button variant="primary" size="lg" disabled={forgot.isPending} onClick={() => forgot.mutate()}>
          Войти по SMS
        </Button>
      </div>
    );
  }
  return (
    <>
      <PinPad
        title="Введите код"
        error={failed ? `Код не подошёл. Осталось попыток: ${left}` : undefined}
        onPin={check}
        face={face ? () => void device.askBiometrics().then((ok) => ok && onUnlock()) : undefined}
        extra={{ label: 'Не помню код', onClick: () => forgot.mutate() }}
      />
      {forgot.error && <Problem error={forgot.error} />}
    </>
  );
}

function PinPad({ title, hint, error, onPin, face, extra }: {
  title: string;
  hint?: string;
  error?: string;
  onPin: (pin: string) => Promise<void> | void;
  face?: () => void;
  extra?: { label: string; onClick: () => void };
}) {
  const [pin, setPin] = useState('');
  // Быстрые касания идут чаще, чем экран перерисовывается: считаем цифры мимо состояния.
  const typed = useRef('');
  const put = (value: string) => {
    typed.current = value;
    setPin(value);
  };
  const press = async (d: string) => {
    if (typed.current.length >= PIN_LENGTH) return;
    put(typed.current + d);
    if (typed.current.length < PIN_LENGTH) return;
    await onPin(typed.current);
    put('');
  };
  const pressRef = useRef(press);
  pressRef.current = press;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) void pressRef.current(e.key);
      else if (e.key === 'Backspace') put(typed.current.slice(0, -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className={s.pin}>
      <h1>{title}</h1>
      {hint && <p>{hint}</p>}
      <div className={s.dots} role="img" aria-label={`Введено цифр: ${pin.length} из ${PIN_LENGTH}`}>
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <span key={i} className={i < pin.length ? s.dotOn : undefined} />
        ))}
      </div>
      <p className={s.pinError} role="alert">
        {error}
      </p>
      <div className={s.keys}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" onClick={() => void press(d)}>
            {d}
          </button>
        ))}
        {face ? (
          <button type="button" className={s.keyText} onClick={face}>
            Лицо или палец
          </button>
        ) : (
          <span />
        )}
        <button type="button" onClick={() => void press('0')}>
          0
        </button>
        <button type="button" className={s.keyText} disabled={pin.length === 0} onClick={() => put(typed.current.slice(0, -1))}>
          Стереть
        </button>
      </div>
      {extra && (
        <Button variant="ghost" size="lg" onClick={extra.onClick}>
          {extra.label}
        </Button>
      )}
    </div>
  );
}
