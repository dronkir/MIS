import { useRef, useState } from 'react';
import { api } from '../../data/api';
import { useDiaryTemplates, useOperationalMutation } from '../../data/queries';
import type { DiaryField, DiaryTemplate, Encounter } from '../../domain/types';
import { Button, Modal, TextField, useToast } from '../../ui';
import s from './visit.module.css';

const LABEL: Record<DiaryField, string> = { complaints: 'Жалобы', anamnesis: 'Анамнез', objective: 'Объективно', treatment: 'Лечение', recommendations: 'Рекомендации' };
const FIELDS = Object.keys(LABEL) as DiaryField[];

/** Текст шаблона дописывается к набранному, а не заменяет его. */
export function applyTexts(e: Encounter, texts: DiaryTemplate['texts']): Encounter {
  const next = { ...e };
  for (const k of FIELDS) if (texts[k]) next[k] = [e[k], texts[k]].filter(Boolean).join('\n');
  return next;
}

export function DiaryTemplates({
  snippets,
  encounter,
  onEdit,
}: {
  snippets: { title: string; field: string; text: string }[];
  encounter: Encounter;
  onEdit: (fn: (e: Encounter) => Encounter) => void;
}) {
  const toast = useToast();
  const own = useDiaryTemplates(true).data ?? [];
  const [saving, setSaving] = useState(false);
  const remove = useOperationalMutation((id: string) => api.deleteDiaryTemplate(id));
  const menu = useRef<HTMLDetailsElement>(null);
  const apply = (texts: DiaryTemplate['texts']) => {
    onEdit((e) => applyTexts(e, texts));
    menu.current?.removeAttribute('open');
  };
  const filled = FIELDS.filter((k) => encounter[k].trim());

  return (
    <>
      <details ref={menu} className={s.snippets}>
        <summary>Мои шаблоны ▾</summary>
        <ul>
          {own.map((t) => (
            <li key={t.id}>
              <button type="button" onClick={() => apply(t.texts)}>
                {t.title}
                <span className={s.muted}>
                  {FIELDS.filter((k) => t.texts[k])
                    .map((k) => LABEL[k])
                    .join(', ')}
                </span>
              </button>
              <button type="button" className={s.templateX} aria-label={`Удалить шаблон «${t.title}»`} onClick={() => remove.mutate(t.id, { onError: toast.fail })}>
                ×
              </button>
            </li>
          ))}
          {snippets.map((sn) => (
            <li key={sn.title}>
              <button type="button" onClick={() => apply({ [sn.field]: sn.text })}>
                {sn.title}
              </button>
            </li>
          ))}
          <li className={s.templateNew}>
            <button type="button" disabled={filled.length === 0} onClick={() => {
                menu.current?.removeAttribute('open');
                setSaving(true);
              }}>
              <b>+ Сохранить дневник как шаблон</b>
              {filled.length === 0 && <span className={s.muted}>Сначала заполните хотя бы одно поле</span>}
            </button>
          </li>
        </ul>
      </details>
      <Modal open={saving} title="Сохранить дневник как шаблон" onClose={() => setSaving(false)}>
        {saving && <SaveForm encounter={encounter} filled={filled} onDone={() => setSaving(false)} />}
      </Modal>
    </>
  );
}

function SaveForm({ encounter, filled, onDone }: { encounter: Encounter; filled: DiaryField[]; onDone: () => void }) {
  const toast = useToast();
  const [title, setTitle] = useState('');
  // Жалобы и анамнез у каждого пациента свои, поэтому по умолчанию в шаблон не идут.
  const [fields, setFields] = useState<DiaryField[]>(() => {
    const common = filled.filter((k) => k !== 'complaints' && k !== 'anamnesis');
    return common.length > 0 ? common : filled;
  });
  const save = useOperationalMutation(() => api.saveDiaryTemplate(title, Object.fromEntries(fields.map((k) => [k, encounter[k]]))));
  return (
    <form
      className={s.form}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined, {
          onSuccess: () => {
            toast.notify('Шаблон сохранён. Он в списке «Мои шаблоны», виден только вам.');
            onDone();
          },
          onError: toast.fail,
        });
      }}
    >
      <TextField label="Название шаблона *" placeholder="Например: Кариес дентина" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
      <fieldset>
        <legend>Что сохранить</legend>
        {filled.map((k) => (
          <div key={k}>
            <label>
              <input type="checkbox" checked={fields.includes(k)} onChange={(e) => setFields((x) => (e.target.checked ? [...x, k] : x.filter((f) => f !== k)))} /> {LABEL[k]}
            </label>
          </div>
        ))}
      </fieldset>
      <span className={s.muted}>Проверьте, что в тексте нет сведений об этом пациенте: шаблон подставится другим.</span>
      <div className={s.formActions}>
        <Button type="submit" variant="primary" disabled={!title.trim() || fields.length === 0 || save.isPending}>
          Сохранить шаблон
        </Button>
        <Button onClick={onDone}>Отмена</Button>
      </div>
    </form>
  );
}
