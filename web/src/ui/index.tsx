/**
 * Общие UI-примитивы. Страницы собираются только из них и своих CSS-модулей:
 * никаких inline-стилей с цветами, все цвета — из токенов (styles/tokens.css).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ComponentProps,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, type LinkProps } from 'react-router';
import { isLost } from '../data/connection';
import { ApiError } from '../data/contract';
import { formatKop } from '../domain/money';
import { maskDate, maskPhone } from '../domain/masks';
import type { Employee, Kop, MarkerCode, MarkerDef } from '../domain/types';
import s from './ui.module.css';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

type Variant = 'default' | 'primary' | 'danger' | 'ghost';
type Size = 'md' | 'lg';

const btnClass = (variant: Variant = 'default', size: Size = 'md', block?: boolean, extra?: string) =>
  cx(s.btn, variant !== 'default' && s[variant], size === 'lg' && s.lg, block && s.block, extra);

export function Button({
  variant,
  size,
  block,
  className,
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; block?: boolean }) {
  return <button type={type} className={btnClass(variant, size, block, className)} {...rest} />;
}

export function LinkButton({
  variant,
  size,
  block,
  className,
  ...rest
}: LinkProps & { variant?: Variant; size?: Size; block?: boolean }) {
  return <Link className={btnClass(variant, size, block, className)} {...rest} />;
}

export type Tone = 'neutral' | 'info' | 'ok' | 'warn' | 'danger' | 'purple' | 'teal';

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={cx(s.badge, s[`tone-${tone}`])}>{children}</span>;
}

export function Card({
  children,
  accent,
  as: As = 'section',
  className,
  ...aria
}: {
  children: ReactNode;
  accent?: boolean;
  as?: 'section' | 'div' | 'aside' | 'article';
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}) {
  return (
    <As className={cx(s.card, accent && s.cardAccent, className)} {...aria}>
      {children}
    </As>
  );
}

export function CardHead({ children }: { children: ReactNode }) {
  return <div className={s.cardHead}>{children}</div>;
}

export function Callout({
  tone = 'neutral',
  title,
  children,
  role,
}: {
  tone?: 'info' | 'ok' | 'warn' | 'danger' | 'neutral';
  title?: ReactNode;
  children?: ReactNode;
  role?: 'alert' | 'status';
}) {
  return (
    <div className={cx(s.callout, s[`callout-${tone}`])} role={role}>
      {title && <b>{title}</b>}
      {children}
    </div>
  );
}

interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
}

function useFieldIds(hint?: ReactNode, error?: ReactNode) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-err` : undefined;
  return { id, describedBy: [hintId, errorId].filter(Boolean).join(' ') || undefined, hintId, errorId };
}

function FieldShell({
  label,
  hint,
  error,
  className,
  id,
  hintId,
  errorId,
  children,
}: FieldProps & { id: string; hintId?: string; errorId?: string; children: ReactNode }) {
  return (
    <div className={cx(s.field, className)}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && (
        <span id={hintId} className={s.hint}>
          {hint}
        </span>
      )}
      {error && (
        <span id={errorId} className={s.error} role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

export function TextField({ label, hint, error, className, ...rest }: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const ids = useFieldIds(hint, error);
  return (
    <FieldShell label={label} hint={hint} error={error} className={className} {...ids}>
      <input
        id={ids.id}
        className={s.control}
        aria-invalid={error ? true : undefined}
        aria-describedby={ids.describedBy}
        {...rest}
      />
    </FieldShell>
  );
}

export function TextArea({ label, hint, error, className, ...rest }: FieldProps & ComponentProps<'textarea'>) {
  const ids = useFieldIds(hint, error);
  return (
    <FieldShell label={label} hint={hint} error={error} className={className} {...ids}>
      <textarea
        id={ids.id}
        className={s.control}
        aria-invalid={error ? true : undefined}
        aria-describedby={ids.describedBy}
        {...rest}
      />
    </FieldShell>
  );
}

export function SelectField({
  label,
  hint,
  error,
  className,
  children,
  ...rest
}: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  const ids = useFieldIds(hint, error);
  return (
    <FieldShell label={label} hint={hint} error={error} className={className} {...ids}>
      <select id={ids.id} className={s.control} aria-describedby={ids.describedBy} {...rest}>
        {children}
      </select>
    </FieldShell>
  );
}

/** Голый контрол со стилем поля — когда подпись даётся иначе (aria-label). */
export const controlClass = s.control;

/** Выбор одного варианта: radio-группа, выглядит как сегменты. Работает стрелками с клавиатуры. */
export function Segmented<T extends string>({
  legend,
  options,
  value,
  onChange,
  large,
  hideLegend,
}: {
  legend: string;
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  large?: boolean;
  hideLegend?: boolean;
}) {
  const name = useId();
  return (
    <fieldset className={cx(s.segmented, large && s.segmentedLg)}>
      <legend className={hideLegend ? 'visually-hidden' : s.hint}>{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className={s.segment}>
          <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** Вкладки по WAI-ARIA: стрелки влево/вправо, Home/End, roving tabindex. */
export function Tabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
  idPrefix,
}: {
  label: string;
  tabs: { value: T; label: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  idPrefix: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent, i: number) => {
    const last = tabs.length - 1;
    const next = e.key === 'ArrowRight' ? (i === last ? 0 : i + 1) : e.key === 'ArrowLeft' ? (i === 0 ? last : i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : null;
    if (next === null) return;
    e.preventDefault();
    onChange(tabs[next].value);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className={s.tablist}>
      {tabs.map((t, i) => (
        <button
          key={t.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          role="tab"
          type="button"
          id={`${idPrefix}-tab-${t.value}`}
          aria-controls={`${idPrefix}-panel`}
          aria-selected={value === t.value}
          tabIndex={value === t.value ? 0 : -1}
          className={s.tab}
          onClick={() => onChange(t.value)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ idPrefix, value, children }: { idPrefix: string; value: string; children: ReactNode }) {
  return (
    <div role="tabpanel" id={`${idPrefix}-panel`} aria-labelledby={`${idPrefix}-tab-${value}`} tabIndex={0}>
      {children}
    </div>
  );
}

/** Постоянное объяснение правила: читают один раз, поэтому на экране только знак вопроса с темой. */
export function Rules({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className={s.rules}>
      <summary>{title}</summary>
      <div>{children}</div>
    </details>
  );
}

export function Table({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className={s.tableWrap}>
      <table className={s.table}>
        <caption className="visually-hidden">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

export const numClass = s.num;

export function PageHeader({
  title,
  back,
  meta,
  actions,
}: {
  title: ReactNode;
  back?: { to: string; label: string };
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className={s.pageHeader}>
      {back && (
        <Link to={back.to} className={s.back}>
          ‹ {back.label}
        </Link>
      )}
      <h1>{title}</h1>
      {meta}
      {actions && <div className={s.pageHeaderActions}>{actions}</div>}
    </header>
  );
}

export function Steps({ label, steps, current }: { label: string; steps: string[]; current: number }) {
  return (
    <ol aria-label={label} className={s.steps}>
      {steps.map((st, i) => (
        <li key={st} className={cx(s.step, i < current && s.stepDone, i === current && s.stepCurrent)} aria-current={i === current ? 'step' : undefined}>
          {i < current ? '✓ ' : ''}
          {st}
        </li>
      ))}
    </ol>
  );
}

export function Kpi({ label, value, tone }: { label: string; value: ReactNode; tone?: 'ok' | 'warn' }) {
  return (
    <div className={s.kpi}>
      <span className={s.kpiLabel}>{label}</span>
      <span className={cx(s.kpiValue, tone === 'ok' && s.kpiOk, tone === 'warn' && s.kpiWarn)}>
        {value}
      </span>
    </div>
  );
}

/** Значение, которое «успокаивается» через delay мс: для поиска на сервере без запроса на каждую букву. */
export function useDebounced<T>(value: T, delay = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return v;
}

export function Money({ kop }: { kop: Kop }) {
  return <span className={s.num}>{formatKop(kop)}</span>;
}

export function Loading({ what = 'Загрузка' }: { what?: string }) {
  return (
    <div className={s.state} role="status">
      {what}…
    </div>
  );
}

/** «Повторить» есть только там, где повтор поможет: при обрыве связи, а не при отказе в доступе. */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const qc = useQueryClient();
  const retryable = isLost(error) || !(error instanceof ApiError);
  const message = error instanceof ApiError ? error.message : 'Не удалось загрузить данные. Проверьте связь с сервером клиники.';
  return (
    <div className={s.state} role="alert">
      <p>{message}</p>
      {retryable && <Button onClick={onRetry ?? (() => void qc.invalidateQueries())}>Повторить</Button>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className={s.state}>{children}</div>;
}

export function ChipRow({ children }: { children: ReactNode }) {
  return <div className={s.chipRow}>{children}</div>;
}

/** Медпредупреждение: текст только при праве, иначе — сам факт (ПАЦ-04). */
export function MedicalBanner({ alerts, hasAlert, note }: { alerts: string[]; hasAlert: boolean; note?: string }) {
  if (!hasAlert) return null;
  return (
    <div className={s.medBanner} role="note" aria-label="Медпредупреждение">
      {alerts.length > 0 ? (
        alerts.map((a) => (
          <span key={a} className={s.medChip}>
            {a}
          </span>
        ))
      ) : (
        <span>Есть медпредупреждение</span>
      )}
      {note && <span>{note}</span>}
    </div>
  );
}

/* ---------- Тосты ---------- */

interface Toast {
  id: number;
  text: string;
  error?: boolean;
}

const ToastCtx = createContext<{ notify: (text: string) => void; fail: (e: unknown) => void }>({
  notify: () => undefined,
  fail: () => undefined,
});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const push = useCallback((text: string, error?: boolean) => {
    const id = ++seq.current;
    setToasts((t) => [...t, { id, text, error }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 9000 : 5000);
  }, []);
  const value = useMemo(
    () => ({
      notify: (text: string) => push(text),
      fail: (e: unknown) => push(e instanceof ApiError ? e.message : 'Операция не выполнена. Попробуйте ещё раз.', true),
    }),
    [push],
  );
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className={s.toasts} aria-live="polite" aria-atomic="false">
        {toasts.map((t) => (
          <div key={t.id} className={cx(s.toast, t.error && s.toastError)} role={t.error ? 'alert' : 'status'}>
            <span>{t.text}</span>
            <button type="button" aria-label="Закрыть уведомление" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

/** Телефон с маской «+7 ___ ___-__-__» (замечание 10). */
export function PhoneField({
  value,
  onValue,
  ...rest
}: FieldProps & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: string; onValue: (v: string) => void }) {
  return (
    <TextField
      type="tel"
      inputMode="tel"
      autoComplete="off"
      placeholder="+7 ___ ___-__-__"
      maxLength={16}
      value={value}
      onChange={(e) => onValue(maskPhone(e.target.value))}
      {...rest}
    />
  );
}

/** Дата с маской «ДД.ММ.ГГГГ»: точки ставятся сами (замечание 10). */
export function MaskedDateField({
  value,
  onValue,
  ...rest
}: FieldProps & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: string; onValue: (v: string) => void }) {
  return (
    <TextField
      inputMode="numeric"
      autoComplete="off"
      placeholder="ДД.ММ.ГГГГ"
      maxLength={10}
      value={value}
      onChange={(e) => onValue(maskDate(e.target.value))}
      {...rest}
    />
  );
}

/**
 * Модальное окно на нативном <dialog>. С `blocking` его не закрыть ни Esc, ни кликом мимо:
 * только кнопкой внутри (замечание 7 — обязательный текст для оператора).
 */
export function Modal({
  open,
  title,
  children,
  onClose,
  blocking,
}: {
  open: boolean;
  title: ReactNode;
  children: ReactNode;
  onClose?: () => void;
  blocking?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      if (typeof d.showModal === 'function') d.showModal();
      else d.setAttribute('open', '');
    } else if (!open && d.open) {
      if (typeof d.close === 'function') d.close();
      else d.removeAttribute('open');
    }
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={s.modal}
      aria-labelledby={titleId}
      aria-modal="true"
      onCancel={(e) => {
        e.preventDefault();
        if (!blocking) onClose?.();
      }}
      onClick={(e) => {
        if (!blocking && e.target === e.currentTarget) onClose?.();
      }}
    >
      {open && (
        <div className={s.modalBody}>
          <h2 id={titleId}>{title}</h2>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** Маркеры пациента (замечание 6). `max` — сколько показать, остальные «+N». */
export function MarkerChips({
  codes,
  defs,
  max,
  compact,
}: {
  codes: MarkerCode[];
  defs: MarkerDef[];
  max?: number;
  compact?: boolean;
}) {
  const list = codes.map((c) => defs.find((d) => d.code === c)).filter((d): d is MarkerDef => Boolean(d));
  if (list.length === 0) return null;
  const shown = max ? list.slice(0, max) : list;
  const rest = list.length - shown.length;
  return (
    <span className={cx(s.markers, compact && s.markersCompact)} aria-label={`Маркеры: ${list.map((d) => d.label).join(', ')}`}>
      {shown.map((d) => (
        <span key={d.code} className={cx(s.marker, s[`tone-${d.tone}`])} title={d.label} aria-hidden="true">
          {compact ? d.short : d.label}
        </span>
      ))}
      {rest > 0 && (
        <span className={cx(s.marker, s['tone-neutral'])} title={list.slice(shown.length).map((d) => d.label).join(', ')} aria-hidden="true">
          +{rest}
        </span>
      )}
    </span>
  );
}

/** Стаж по году начала практики: «16 лет». */
export function experienceText(since: number | undefined, today: string): string {
  if (!since) return 'стаж не указан';
  const n = Number(today.slice(0, 4)) - since;
  const mod10 = n % 10;
  const mod100 = n % 100;
  const word = mod10 === 1 && mod100 !== 11 ? 'год' : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 'года' : 'лет';
  return `стаж ${n} ${word}`;
}

/** ФИО врача, по клику — карточка: специализация, стаж, описание (замечания 2–3). */
export function DoctorName({ doctor, today, strong = true, full }: { doctor: Employee | undefined; today: string; strong?: boolean; full?: boolean }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  if (!doctor) return <span>—</span>;
  return (
    <span className={s.doctorWrap} ref={wrap}>
      <button
        type="button"
        className={cx(s.doctorBtn, strong && s.doctorStrong)}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {full ? doctor.fullName : doctor.shortName}
      </button>
      {open && (
        <span id={panelId} role="dialog" aria-label={`Врач ${doctor.fullName}`} className={s.doctorPanel} onClick={(e) => e.stopPropagation()}>
          <b className={s.doctorPanelName}>{doctor.fullName}</b>
          <span className={s.doctorPanelMeta}>
            {doctor.specialty} · {experienceText(doctor.practiceSince, today)}
            {doctor.practiceSince ? ` (с ${doctor.practiceSince} г.)` : ''}
            {doctor.accreditationYear ? ` · аккредитация ${doctor.accreditationYear} г.` : ''}
          </span>
          {doctor.bio && <span>{doctor.bio}</span>}
        </span>
      )}
    </span>
  );
}
