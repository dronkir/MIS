import { useEffect, useRef, useState } from 'react';
import { api } from '../../data/api';
import { useDirectory, useNotificationLog, useOperationalMutation, useReminderSettings } from '../../data/queries';
import { renderTemplate, RULE_MAX, settingsError, smsSegments, unknownVars, varsFor } from '../../domain/sms';
import { formatDate, hhmm } from '../../domain/time';
import type { NotificationLogEntry, ReminderSettings } from '../../domain/types';
import { Badge, Button, Callout, Card, controlClass, ErrorState, Loading, PageHeader, Table, TextArea, useToast, type Tone } from '../../ui';
import s from './reminders.module.css';

const LOG_STATUS: Record<NotificationLogEntry['status'], { label: string; tone: Tone }> = {
  confirmed: { label: 'Подтвердил', tone: 'ok' },
  cancel_request: { label: 'Запрос на отмену', tone: 'warn' },
  queued: { label: 'В очереди', tone: 'neutral' },
  sent: { label: 'Отправлено, нет ответа', tone: 'neutral' },
  delivered: { label: 'Доставлено, нет ответа', tone: 'neutral' },
  failed: { label: 'Не доставлено', tone: 'danger' },
  opted_out: { label: 'Нет согласия', tone: 'neutral' },
};

const CHANNEL = { sms: 'SMS', telegram: 'Telegram' } as const;
const SAMPLE = { '{имя}': 'Елена', '{дата}': '08.02', '{время}': '11:00', '{врач}': 'Орлова Т. А.', '{адрес}': '' };

export function RemindersPage() {
  const settings = useReminderSettings();
  const log = useNotificationLog();
  const dir = useDirectory();
  const toast = useToast();
  const [draft, setDraft] = useState<ReminderSettings | null>(null);
  const [editing, setEditing] = useState(0);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const save = useOperationalMutation((x: ReminderSettings) => api.saveReminderSettings(x));

  useEffect(() => {
    if (settings.data && !draft) setDraft(settings.data);
  }, [settings.data, draft]);

  if (settings.isLoading || !draft) return settings.error ? <ErrorState error={settings.error} /> : <Loading />;

  const rule = draft.rules[editing];
  const setRule = (i: number, patch: Partial<ReminderSettings['rules'][number]>) =>
    setDraft((d) => d && { ...d, rules: d.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const preview = renderTemplate(rule.template, { ...SAMPLE, '{адрес}': dir.data?.clinicAddress ?? '' });
  const seg = smsSegments(preview);
  const vars = varsFor(rule.code);
  const bad = unknownVars(rule.template, vars);
  const error = settingsError(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings.data);

  const insertVar = (v: string) => {
    const el = textRef.current;
    const pos = el?.selectionStart ?? rule.template.length;
    setRule(editing, { template: rule.template.slice(0, pos) + v + rule.template.slice(el?.selectionEnd ?? pos) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(pos + v.length, pos + v.length);
    });
  };

  return (
    <>
      <PageHeader
        title="Настройки / Напоминания пациентам"
        meta={<Badge tone="info">Доступно управляющему</Badge>}
        actions={
          <Button
            variant="primary"
            disabled={!dirty || Boolean(error) || save.isPending}
            onClick={() => save.mutate(draft, { onSuccess: () => toast.notify('Настройки напоминаний сохранены.'), onError: toast.fail })}
          >
            Сохранить
          </Button>
        }
      />
      {dirty && error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}
      {!draft.smsProvider && (
        <Callout tone="warn" title="Напоминания пациентам не уходят">
          <span>SMS-шлюз не подключён. Настройки можно подготовить заранее. Пока его нет, обзванивайте пациентов из раздела «Позвонить».</span>
        </Callout>
      )}
      <div className={s.layout}>
        <div className={s.main}>
          <Card aria-labelledby="rules-title">
            <h2 id="rules-title">Правила отправки</h2>
            <ul className={s.rules}>
              {draft.rules.map((r, i) => (
                <li key={r.code} className={s.rule}>
                  <input type="checkbox" checked={r.enabled} aria-label={`Включено: ${r.name}`} onChange={(e) => setRule(i, { enabled: e.target.checked })} />
                  <span className={s.ruleName}>
                    <b>{r.name}</b>
                    <span className={s.muted}>{r.hint}</span>
                  </span>
                  <label className={s.ruleValue}>
                    {r.unit}
                    <input className={controlClass} type="number" min={1} max={RULE_MAX[r.code]} value={r.value} onChange={(e) => setRule(i, { value: Number(e.target.value) })} />
                  </label>
                  <Button className={editing === i ? 'is-selected' : undefined} aria-pressed={editing === i} onClick={() => setEditing(i)}>
                    Шаблон
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
          <div className={s.two}>
            <Card aria-labelledby="quiet-title">
              <h2 id="quiet-title">Тихие часы</h2>
              <div className={s.quiet}>
                Не отправлять с
                <input className={controlClass} type="time" aria-label="Тихие часы: с" value={draft.quietFrom} onChange={(e) => setDraft({ ...draft, quietFrom: e.target.value })} />
                до
                <input className={controlClass} type="time" aria-label="Тихие часы: до" value={draft.quietTo} onChange={(e) => setDraft({ ...draft, quietTo: e.target.value })} />
              </div>
              <span className={s.muted}>Напоминание, которое попадает в тихие часы, уходит в первое разрешённое время, но не позже начала визита.</span>
            </Card>
            <Card aria-labelledby="ch-title">
              <h2 id="ch-title">Каналы</h2>
              <ul className={s.channels}>
                <li>SMS. Шлюз: {draft.smsProvider ?? 'не подключён'}.</li>
              </ul>
              <span className={s.muted}>
                Просьба отменить визит видна в «Требует действия» и «Позвонить», пока сотрудник её не решит. Сам визит не отменяется.
              </span>
            </Card>
          </div>
          <Card aria-labelledby="log-title">
            <h2 id="log-title">Журнал отправки</h2>
            {log.isLoading ? (
              <Loading />
            ) : (
              <Table caption="Журнал отправки напоминаний">
                <thead>
                  <tr>
                    <th>Время</th>
                    <th>Пациент</th>
                    <th>Тип</th>
                    <th>Канал</th>
                    <th>Статус</th>
                  </tr>
                </thead>
                <tbody>
                  {(log.data ?? []).map((l) => (
                    <tr key={l.id}>
                      <td>
                        {formatDate(l.at).slice(0, 5)} {hhmm(l.at)}
                      </td>
                      <td>{l.patientName}</td>
                      <td>{l.kind}</td>
                      <td>{l.channel ? CHANNEL[l.channel] : '—'}</td>
                      <td>
                        <Badge tone={LOG_STATUS[l.status].tone}>{LOG_STATUS[l.status].label}</Badge>
                        {l.error && <span className={s.muted}>{l.error}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </div>

        <aside className={s.aside}>
          <Card accent aria-labelledby="tpl-title">
            <h2 id="tpl-title">Шаблон: {rule.name.toLowerCase()}</h2>
            <TextArea ref={textRef} label="Текст" rows={5} value={rule.template} onChange={(e) => setRule(editing, { template: e.target.value })} error={bad.length ? `Неизвестные подстановки: ${bad.join(', ')}` : undefined} />
            <div className={s.vars} role="group" aria-label="Вставить подстановку">
              {vars.map((v) => (
                <Button key={v} variant="ghost" onClick={() => insertVar(v)}>
                  {v}
                </Button>
              ))}
            </div>
            <span className={s.muted}>Подстановки диагноза и услуг нет намеренно: врачебная тайна.</span>
            <h3>Как увидит пациент</h3>
            <div className={s.sms}>{preview}</div>
            <span className={seg.segments > 1 ? s.warn : s.muted}>
              SMS: {seg.length} символов, {seg.segments} {seg.segments === 1 ? 'сегмент' : 'сегмента'} ({seg.encoding}).
              {seg.segments > 1 && ' Каждый сегмент оплачивается отдельно — сократите текст до 70 символов, если важна цена.'}
            </span>
            {!dir.data?.clinicAddress || dir.data.clinicAddress.startsWith('[') ? (
              <Callout tone="warn">Адрес клиники не заполнен в справочнике: в сообщении будет заглушка.</Callout>
            ) : null}
          </Card>
        </aside>
      </div>
    </>
  );
}
