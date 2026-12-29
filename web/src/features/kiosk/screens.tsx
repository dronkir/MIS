import { type ReactNode, useEffect, useRef, useState } from 'react';
import s from './kiosk.module.css';

/** Экран-сообщение: одна мысль и кнопки под ней. */
export function Message({ mark, title, text, children }: { mark?: 'ok'; title: string; text: string; children: ReactNode }) {
  return (
    <div className={`${s.step} ${s.center}`} role="status">
      {mark && (
        <span className={s.mark} aria-hidden>
          ✓
        </span>
      )}
      <h1>{title}</h1>
      <p className={s.lead}>{text}</p>
      {children}
    </div>
  );
}

export function useCountdown(from: number, onEnd: () => void) {
  const [left, setLeft] = useState(from);
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    const t = setInterval(() => setLeft((x) => x - 1), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (left <= 0) end.current();
  }, [left]);
  return Math.max(left, 0);
}
