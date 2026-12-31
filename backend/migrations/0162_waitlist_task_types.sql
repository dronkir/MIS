-- Решение 30.12.2026: у задачи листа ожидания есть тип, причина снятия выбирается из справочника,
-- комментарий к снятию хранится отдельно. Правила те же, что у причин отмены (0030): не удаляются
-- и не переименовываются, ненужное выключается.
CREATE TABLE waitlist_task_type (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code        text NOT NULL UNIQUE,
    name        text NOT NULL CHECK (btrim(name) <> ''),
    is_active   boolean NOT NULL DEFAULT true,
    sort_order  smallint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX waitlist_task_type_name_uq ON waitlist_task_type (lower(name));
CREATE TRIGGER waitlist_task_type_no_delete BEFORE DELETE ON waitlist_task_type FOR EACH ROW EXECUTE FUNCTION forbid_change();

INSERT INTO waitlist_task_type (code, name, sort_order) VALUES
    ('first_visit',     'Первичный приём',             1),
    ('continue',        'Продолжение лечения',         2),
    ('cancelled_visit', 'Перенос отменённого визита',  3),
    ('hygiene',         'Профосмотр и гигиена',        4),
    ('call_back',       'Перезвонить пациенту',        5),
    ('other',           'Другое',                      100);

CREATE TABLE waitlist_remove_reason (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code        text NOT NULL UNIQUE,
    name        text NOT NULL CHECK (btrim(name) <> ''),
    is_active   boolean NOT NULL DEFAULT true,
    sort_order  smallint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX waitlist_remove_reason_name_uq ON waitlist_remove_reason (lower(name));
CREATE TRIGGER waitlist_remove_reason_no_delete BEFORE DELETE ON waitlist_remove_reason FOR EACH ROW EXECUTE FUNCTION forbid_change();

INSERT INTO waitlist_remove_reason (code, name, sort_order) VALUES
    ('booked_himself', 'Записался сам',               1),
    ('changed_mind',   'Передумал',                   2),
    ('no_answer',      'Не дозвонились',              3),
    ('other_clinic',   'Лечится в другой клинике',    4),
    ('no_slot',        'Не подошло время или врач',   5),
    ('duplicate',      'Ошибка или дубль',            6),
    ('other',          'Другое',                      100);

-- У прежних строк типа нет, а причина снятия написана словами в remove_reason. Их не переписываем.
ALTER TABLE waitlist_entry
    ADD COLUMN task_type_id     uuid REFERENCES waitlist_task_type(id),
    ADD COLUMN remove_reason_id uuid REFERENCES waitlist_remove_reason(id),
    ADD COLUMN remove_comment   text,
    ADD CONSTRAINT waitlist_remove_details CHECK (status = 'removed' OR num_nonnulls(remove_reason_id, remove_comment) = 0);
COMMENT ON COLUMN waitlist_entry.task_type_id IS 'Пусто только у строк, внесённых до 30.12.2026';
COMMENT ON COLUMN waitlist_entry.remove_reason IS 'Название причины на момент снятия; до 30.12.2026 — свободный текст';

-- Лист в карточке пациента: открытые и закрытые вместе.
CREATE INDEX waitlist_history_idx ON waitlist_entry (patient_id, created_at DESC);
