import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Keyboard, Keypad } from './Keyboard';
import s from './kiosk.module.css';

/** Один вопрос на экран: заголовок, крупное поле и клавиатура под ним. */
export function InputScreen({
  title,
  hint,
  pad,
  mask,
  placeholder,
  check,
  initial = '',
  busy,
  optional,
  onBack,
  onNext,
}: {
  title: string;
  hint?: ReactNode;
  pad: 'digits' | 'ru' | 'en';
  mask?: (raw: string) => string;
  placeholder?: string;
  /** Текст ошибки или пусто. */
  check: (value: string) => string | undefined;
  initial?: string;
  busy?: boolean;
  optional?: boolean;
  onBack?: () => void;
  onNext: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const [tried, setTried] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  // Экранная клавиша забирает фокус и сбрасывает курсор: возвращаем его в конец, иначе следующая буква встанет в начало.
  const byKey = useRef(false);
  useEffect(() => {
    if (!byKey.current) return;
    byKey.current = false;
    input.current?.focus();
    input.current?.setSelectionRange(value.length, value.length);
  }, [value]);

  const change = (raw: string) => {
    setTried(false);
    setValue(mask ? mask(raw) : raw.slice(0, 200));
  };
  // Маска сама дописывает разделители, поэтому стираем вместе с ними до предыдущей цифры.
  const erase = () => tap(mask ? value.replace(/\D*\d\D*$/, '') : value.slice(0, -1));
  const tap = (next: string) => {
    byKey.current = true;
    change(next);
  };
  const error = check(value.trim());
  const skip = optional && !value.trim();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (error && !skip) setTried(true);
    else if (!busy) onNext(value.trim());
  };

  return (
    <form className={s.step} onSubmit={submit} noValidate>
      <div className={s.ask}>
        <h1 id="kiosk-question">{title}</h1>
        {hint && <p className={s.hint}>{hint}</p>}
        <input
          ref={input}
          className={pad === 'digits' ? `${s.input} ${s.numbers}` : s.input}
          value={value}
          onChange={(e) => change(e.target.value)}
          placeholder={placeholder}
          aria-labelledby="kiosk-question"
          aria-invalid={tried && Boolean(error)}
          aria-describedby="kiosk-error"
          inputMode="none"
          autoComplete="off"
          spellCheck={false}
        />
        <p id="kiosk-error" className={s.error} role="alert">
          {tried && error}
        </p>
      </div>
      {pad === 'digits' ? (
        <Keypad onKey={(c) => tap(value + c)} onBackspace={erase} />
      ) : (
        <Keyboard latin={pad === 'en'} capital={/(^|[\s.,/-])$/.test(value)} onKey={(c) => tap(value + c)} onBackspace={erase} />
      )}
      <div className={s.actions}>
        {onBack && (
          <button type="button" className={s.second} onClick={onBack}>
            Назад
          </button>
        )}
        <button type="submit" className={s.main} disabled={busy}>
          {skip ? 'Пропустить' : 'Далее'}
        </button>
      </div>
    </form>
  );
}
