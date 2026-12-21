import type { PlanBrief, VisitTreatment } from '../../data/contract';
import { formatKop } from '../../domain/money';
import type { Employee } from '../../domain/types';
import { Badge, TextField } from '../../ui';
import s from './doctorDay.module.css';

/** Выбор в форме: план по id или «новое лечение». */
export type TreatmentPick = { kind: 'plan'; planId: string } | { kind: 'new' } | undefined;

export interface NewTreatmentDraft {
  title: string;
  urgent: boolean;
}

const STATUS: Record<PlanBrief['status'], { label: string; tone: 'neutral' | 'info' | 'purple' | 'warn' }> = {
  draft: { label: 'Черновик, не согласован', tone: 'warn' },
  agreed: { label: 'Согласован', tone: 'info' },
  in_progress: { label: 'В работе', tone: 'purple' },
  completed: { label: 'Завершён', tone: 'neutral' },
  cancelled: { label: 'Отменён', tone: 'neutral' },
};

/**
 * ПЛН-05: начальный выбор. Запись уже привязана к плану — он. Один незавершённый план своего врача — он.
 * Несколько планов или чужой план — врач выбирает явно, чтобы услуги не ушли не в ту смету.
 */
export function defaultPick(plans: PlanBrief[], linkedPlanId: string | undefined, doctorId: string): TreatmentPick {
  if (linkedPlanId && plans.some((p) => p.id === linkedPlanId)) return { kind: 'plan', planId: linkedPlanId };
  if (plans.length === 0) return { kind: 'new' };
  if (plans.length === 1 && plans[0].doctorId === doctorId) return { kind: 'plan', planId: plans[0].id };
  return undefined;
}

export function toVisitTreatment(pick: TreatmentPick, draft: NewTreatmentDraft): VisitTreatment | undefined {
  if (!pick) return undefined;
  if (pick.kind === 'plan') return pick;
  return { kind: 'new', title: draft.title, urgent: draft.urgent };
}

export function TreatmentChoice({
  plans,
  employees,
  visitDoctorId,
  linkedPlanId,
  pick,
  onPick,
  draft,
  onDraft,
  titleError,
}: {
  plans: PlanBrief[];
  employees: Employee[];
  visitDoctorId: string;
  linkedPlanId?: string;
  pick: TreatmentPick;
  onPick: (p: TreatmentPick) => void;
  draft: NewTreatmentDraft;
  onDraft: (d: NewTreatmentDraft) => void;
  titleError?: string;
}) {
  const isNew = pick?.kind === 'new';
  return (
    <fieldset className={s.treatment}>
      <legend>Лечение *</legend>
      {plans.length === 0 && <span className={s.muted}>Незавершённых планов у пациента нет: начинаем новое лечение.</span>}
      {plans.map((p) => {
        const doctor = employees.find((e) => e.id === p.doctorId);
        const st = STATUS[p.status];
        const checked = pick?.kind === 'plan' && pick.planId === p.id;
        return (
          <label key={p.id} className={`${s.option} ${checked ? s.optionOn : ''}`}>
            <input type="radio" name="treatment" checked={checked} onChange={() => onPick({ kind: 'plan', planId: p.id })} />
            <span className={s.optionBody}>
              <b>
                В рамках лечения: № {p.number} · {p.title}
              </b>
              <span className={s.muted}>
                {doctor?.shortName ?? 'врач не указан'} · выполнено {p.doneCount} из {p.itemCount} · {formatKop(p.totalKop)}
              </span>
              <span className={s.optionBadges}>
                <Badge tone={st.tone}>{st.label}</Badge>
                {p.id === linkedPlanId && <Badge tone="teal">Запись по этому плану</Badge>}
                {p.doctorId !== visitDoctorId && <Badge tone="warn">План другого врача</Badge>}
              </span>
            </span>
          </label>
        );
      })}
      <label className={`${s.option} ${isNew ? s.optionOn : ''}`}>
        <input type="radio" name="treatment" checked={isNew} onChange={() => onPick({ kind: 'new' })} />
        <span className={s.optionBody}>
          <b>Новое лечение</b>
          <span className={s.muted}>{draft.urgent ? 'Сначала помощь, план соберётся из оказанного при закрытии приёма.' : 'Первым шагом сформируете план лечения и смету, потом перейдёте к приёму.'}</span>
        </span>
      </label>
      {isNew && (
        <div className={s.newPlan}>
          <TextField label="Название лечения *" placeholder="Например: Лечение 36, Протезирование 14–16" value={draft.title} onChange={(e) => onDraft({ ...draft, title: e.target.value })} error={titleError} />
          <label className={s.check}>
            <input type="checkbox" checked={draft.urgent} onChange={(e) => onDraft({ ...draft, urgent: e.target.checked })} />
            Острая боль: помочь сразу, план сформировать по итогам приёма
          </label>
        </div>
      )}
    </fieldset>
  );
}
