import { ROLE_LABEL } from '../../domain/permissions';
import { ROLE_ACCESS, type AccessInput, type Position } from '../../domain/staff';
import type { RoleCode } from '../../domain/types';
import { Callout, TextField } from '../../ui';
import shared from '../shared/backoffice.module.css';
import s from './staff.module.css';

/** Логин и роли. Ролей может быть несколько, права складываются. */
export function AccessFields({ value, position, onChange, autoFocus }: { value: AccessInput; position: Position; onChange: (v: AccessInput) => void; autoFocus?: boolean }) {
  const toggle = (r: RoleCode, on: boolean) => onChange({ ...value, roles: on ? [...value.roles, r] : value.roles.filter((x) => x !== r) });
  return (
    <>
      <div className={shared.grid}>
        <TextField label="Логин *" autoFocus={autoFocus} value={value.login} onChange={(e) => onChange({ ...value, login: e.target.value })} autoComplete="off" spellCheck={false} hint="Личный, на одного человека." />
      </div>
      <fieldset className={s.roles}>
        <legend>Роли *</legend>
        {(Object.keys(ROLE_LABEL) as RoleCode[]).map((r) => (
          <label key={r} className={s.role}>
            <input type="checkbox" checked={value.roles.includes(r)} disabled={r === 'doctor' && position !== 'doctor'} onChange={(e) => toggle(r, e.target.checked)} />
            <span>
              {ROLE_LABEL[r]}
              <span className={shared.muted}>{r === 'doctor' && position !== 'doctor' ? 'только для сотрудника с должностью «Врач»' : ROLE_ACCESS[r]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {value.roles.includes('manager') && position !== 'manager' && (
        <Callout tone="warn">Роль «Управляющий» открывает финансы, закупочные цены и этот раздел.</Callout>
      )}
      {(value.roles.includes('accountant') || value.roles.includes('owner')) && (
        <Callout tone="warn">Эта роль открывает зарплату всех сотрудников. Один человек может подтвердить расчёт только один раз, поэтому для проверки нужны три разных входа.</Callout>
      )}
    </>
  );
}
