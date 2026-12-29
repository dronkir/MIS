import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { changeErrors, type PersonProfile, SECRET_FIELDS, type VisitPrep } from '../../domain/app';
import { ASK, ASK_ORDER, askedFieldError, type ContractField, type ContractForm, isPassportField, maskPassport } from '../../domain/arrival';
import type { CabinetInfo, CabinetPerson } from '../../domain/cabinet';
import { formatDate } from '../../domain/time';
import { Badge, Button, Callout, Card, Loading, Segmented, TextField } from '../../ui';
import { BackButton, Problem } from '../cabinet/shared';
import { APP_SCOPE, useApp } from './client';
import { ConsentGate } from './Prep';
import s from './app.module.css';

const LABEL: Record<ContractField, string> = {
  sex: 'Пол',
  passport: 'Паспорт',
  passportIssued: 'Кем и когда выдан',
  address: 'Адрес регистрации',
  repName: 'Родитель или представитель',
  repDoc: 'Паспорт представителя',
  email: 'Электронная почта',
  inn: 'ИНН',
};
const fieldsOf = (minor: boolean): ContractField[] => [...ASK_ORDER.filter((f) => minor || (f !== 'repName' && f !== 'repDoc')), 'inn'];
const optional = (f: ContractField) => f === 'email' || f === 'inn';
const show = (f: ContractField, v: string) => (f === 'sex' ? (v === 'Ж' ? 'Женский' : 'Мужской') : v);
/** Чего не хватает для договора. Почта и ИНН необязательны. */
export const missingOf = (p: PersonProfile) => fieldsOf(p.minor).filter((f) => !optional(f) && !p.fields[f]);

export function useProfile(person: CabinetPerson) {
  const { api } = useApp();
  return useQuery({ queryKey: [APP_SCOPE, 'profile', person.id], queryFn: () => api.profile(person.id), retry: false });
}

/** «Мои данные»: посмотреть, что записано в карточке, дополнить или исправить. */
export function MyData({ info, person, onBack, onHealth }: { info: CabinetInfo; person: CabinetPerson; onBack: () => void; onHealth: (prep: VisitPrep) => void }) {
  const { api } = useApp();
  const profile = useProfile(person);
  const prep = useQuery({ queryKey: [APP_SCOPE, 'prep', person.id], queryFn: () => api.prep(person.id) });
  const [editing, setEditing] = useState(false);
  const [sent, setSent] = useState(false);
  // Согласие уже дали на этом экране: на каждую правку заново не спрашиваем.
  const [agreed, setAgreed] = useState(false);
  const p = profile.data;
  if (!p) {
    return (
      <>
        <BackButton onClick={onBack}>Назад</BackButton>
        {profile.error ? <Problem error={profile.error} onRetry={() => void profile.refetch()} /> : <Loading what="Загружаем данные" />}
      </>
    );
  }
  if (editing) {
    return (
      <ConsentGate needed={p.consent && !agreed} onBack={() => setEditing(false)}>
        <EditForm
          person={person}
          profile={p}
          onBack={() => setEditing(false)}
          onSent={() => {
            setEditing(false);
            setSent(true);
            setAgreed(true);
          }}
        />
      </ConsentGate>
    );
  }
  const missing = missingOf(p);
  const { status, filledAt } = p.health;
  return (
    <>
      <BackButton onClick={onBack}>Назад</BackButton>
      <h1>{person.child ? 'Данные ребёнка' : 'Мои данные'}</h1>
      {sent && (
        <Callout tone="ok" role="status">
          <b>Данные отправлены. Администратор сверит их с паспортом, когда вы придёте.</b>
        </Callout>
      )}
      <Card aria-labelledby="who">
        <h2 id="who">{p.fullName}</h2>
        <dl className={s.facts}>
          <dt>Дата рождения</dt>
          <dd>{formatDate(p.birthDate)}</dd>
          <dt>Телефон в карточке</dt>
          <dd>{p.phone}</dd>
        </dl>
        <p className={s.muted}>Имя, дату рождения и телефон меняет администратор по паспорту: {info.clinicPhone}</p>
      </Card>
      <Card aria-labelledby="contract">
        <h2 id="contract">Для договора</h2>
        {missing.length > 0 && <p className={s.muted}>Заполните заранее, и в клинике оформление займёт меньше времени.</p>}
        <dl className={s.facts}>
          {fieldsOf(p.minor).map((f) => (
            <div key={f}>
              <dt>{f === 'passport' && p.minor ? 'Документ ребёнка' : LABEL[f]}</dt>
              <dd className={p.fields[f] ? undefined : optional(f) ? s.none : s.need}>
                {p.fields[f] ? show(f, p.fields[f]) : optional(f) ? 'Не указано, необязательно' : 'Не заполнено'} {p.pending.includes(f) && <Badge tone="warn">На проверке</Badge>}
              </dd>
            </div>
          ))}
        </dl>
        <Button
          variant={missing.length > 0 ? 'primary' : undefined}
          size="lg"
          block
          onClick={() => {
            setSent(false);
            setEditing(true);
          }}
        >
          {missing.length > 0 ? 'Заполнить данные' : 'Изменить данные'}
        </Button>
      </Card>
      <Card aria-labelledby="health">
        <h2 id="health">Анкета здоровья</h2>
        <p>
          {status === 'ok' ? `Заполнена${filledAt ? ` ${formatDate(filledAt)}` : ''}. Если здоровье изменилось, скажите врачу.` : status === 'expired' ? 'Прошло больше года, нужно заполнить заново.' : 'Ещё не заполнена.'}
        </p>
        {status !== 'ok' &&
          (prep.data ? (
            <Button variant="primary" size="lg" block onClick={() => onHealth(prep.data!)}>
              Заполнить анкету
            </Button>
          ) : (
            prep.data === null && <p className={s.muted}>Её можно заполнить, когда вы запишетесь на приём: врачу нужны свежие ответы.</p>
          ))}
      </Card>
    </>
  );
}

function EditForm({ person, profile, onBack, onSent }: { person: CabinetPerson; profile: PersonProfile; onBack: () => void; onSent: () => void }) {
  const { api } = useApp();
  const qc = useQueryClient();
  // Набор полей и прежние значения фиксируем при открытии. Закрытые номера в поле не подставляем.
  const [{ minor, was, fields }] = useState(() => ({
    minor: profile.minor,
    was: Object.fromEntries(Object.entries(profile.fields).map(([k, v]) => [k, SECRET_FIELDS.includes(k as ContractField) ? '' : v])) as ContractForm,
    fields: fieldsOf(profile.minor).filter((f) => f !== 'sex' || !profile.fields.sex),
  }));
  const [data, setData] = useState(was);
  const [tried, setTried] = useState(false);
  const changed = Object.fromEntries(fields.filter((f) => data[f].trim() && data[f].trim() !== was[f]).map((f) => [f, data[f].trim()])) as Partial<ContractForm>;
  const send = useMutation({
    mutationFn: () => api.changeData(person.id, changed, true),
    onSuccess: async () => {
      await qc.invalidateQueries();
      onSent();
    },
  });
  const linked = changeErrors(changed);
  const errorOf = (f: ContractField) => {
    if (changed[f]) return askedFieldError(f, changed[f], minor);
    if (linked[f]) return linked[f];
    if (!data[f].trim() && was[f]) return optional(f) ? 'Чтобы удалить, позвоните в клинику' : 'Заполните поле';
    return undefined;
  };
  const nothing = Object.keys(changed).length === 0;
  const set = (f: ContractField, v: string) => {
    setTried(false);
    setData((d) => {
      const next = { ...d, [f]: v };
      // Другой документ или другой представитель: прежняя запись к нему не относится.
      if (f === 'passport' && !d.passport && d.passportIssued === was.passportIssued) next.passportIssued = '';
      return next;
    });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!send.isPending && !nothing && !fields.some(errorOf)) send.mutate();
  };
  return (
    <>
      <BackButton onClick={onBack}>Назад</BackButton>
      <h1>Изменить данные</h1>
      <p className={s.muted}>{person.name} Новые данные попадут в карточку, когда администратор сверит их с паспортом.</p>
      <Card>
        <form className={s.fields} noValidate onSubmit={submit}>
          {fields.map((f) => {
            if (f === 'sex') {
              return (
                <Segmented
                  key={f}
                  legend={minor ? 'Пол ребёнка' : 'Пол'}
                  large
                  value={data.sex}
                  onChange={(v) => set('sex', v)}
                  options={[
                    { value: 'Ж', label: 'Женский' },
                    { value: 'М', label: 'Мужской' },
                  ]}
                />
              );
            }
            const digits = isPassportField(f, minor);
            const secret = SECRET_FIELDS.includes(f) && profile.fields[f];
            return (
              <TextField
                key={f}
                label={(minor && ASK[f].childTitle) || ASK[f].title}
                hint={secret ? `Сейчас ${secret}. Заполните, только если номер изменился` : ASK[f].hint}
                placeholder={f === 'passport' && minor ? undefined : ASK[f].placeholder}
                inputMode={f === 'email' ? 'email' : digits || f === 'inn' ? 'numeric' : undefined}
                autoComplete={f === 'email' ? 'email' : 'off'}
                maxLength={300}
                value={data[f]}
                onChange={(e) => set(f, digits ? maskPassport(e.target.value) : f === 'inn' ? e.target.value.replace(/\D/g, '').slice(0, 12) : e.target.value)}
                error={tried ? errorOf(f) : undefined}
              />
            );
          })}
          {tried && nothing && !fields.some(errorOf) && (
            <span className={s.error} role="alert">
              Вы ничего не изменили
            </span>
          )}
          {send.error && <Problem error={send.error} />}
          <Button type="submit" variant="primary" size="lg" block disabled={send.isPending}>
            {send.isPending ? 'Отправляем…' : 'Отправить в клинику'}
          </Button>
        </form>
      </Card>
    </>
  );
}
