-- Блок Б: прейскурант и справочники (ПРС-01…04, АДМ-02, ДНВ-03, РАС-06, РАС-07).

-- =====================================================================
-- Разделы прейскуранта. Направление (ТЗ, раздел 1) нужно отчётам: имплантацию
-- нельзя отделить от хирургии по виду вмешательства. NULL — ещё не указано.
-- =====================================================================
ALTER TABLE service_category
    ADD COLUMN clinic_id uuid REFERENCES clinic(id),
    ADD COLUMN direction text CHECK (direction IN ('therapy', 'surgery', 'implant', 'ortho', 'hygiene'));
UPDATE service_category c SET clinic_id = coalesce(
    (SELECT s.clinic_id FROM service s WHERE s.category_id = c.id LIMIT 1),
    (SELECT id FROM clinic ORDER BY created_at LIMIT 1));
ALTER TABLE service_category ALTER COLUMN clinic_id SET NOT NULL;
CREATE UNIQUE INDEX service_category_name_uq ON service_category (clinic_id, lower(name));

-- =====================================================================
-- Услуга: черновик → действует → архив.
-- Файл клиники приходит без цен, кодов и длительности. Такие строки хранятся черновиком
-- с пустыми полями, а не с выдуманными значениями, и в запись и план не попадают.
-- Действующую цену при включении проверяет сервис.
-- =====================================================================
ALTER TABLE service
    ALTER COLUMN code DROP NOT NULL,
    ALTER COLUMN default_minutes DROP NOT NULL,
    ALTER COLUMN default_minutes DROP DEFAULT,
    ALTER COLUMN is_active SET DEFAULT false,
    DROP CONSTRAINT service_default_minutes_check,
    ADD COLUMN ids_kind     text CHECK (ids_kind IN ('therapy', 'endo', 'ortho', 'surgery', 'hygiene')),
    ADD COLUMN specialty_id uuid REFERENCES specialty(id),  -- если не следует из вида вмешательства
    ADD COLUMN sort_order   integer NOT NULL DEFAULT 0,
    ADD COLUMN archived_at  timestamptz,
    ADD COLUMN version      integer NOT NULL DEFAULT 1,     -- оптимистическая блокировка
    ADD COLUMN created_at   timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN updated_at   timestamptz NOT NULL DEFAULT now();

-- Вид вмешательства раньше не хранился: такие услуги нужно проверить и включить заново.
UPDATE service SET is_active = false;

ALTER TABLE service
    -- 0 минут — услуга внутри визита (анестезия), сама по себе время не занимает.
    ADD CONSTRAINT service_default_minutes_check CHECK (default_minutes BETWEEN 0 AND 480),
    ADD CONSTRAINT service_active_complete
        CHECK (NOT is_active OR (code IS NOT NULL AND default_minutes IS NOT NULL AND ids_kind IS NOT NULL AND archived_at IS NULL));

ALTER TABLE service DROP CONSTRAINT service_clinic_id_code_key;
CREATE UNIQUE INDEX service_code_uq ON service (clinic_id, lower(code));
-- Импорт сопоставляет строки без кода по названию, поэтому оно тоже уникально.
CREATE UNIQUE INDEX service_name_uq ON service (clinic_id, lower(name)) WHERE archived_at IS NULL;

CREATE TRIGGER service_no_delete BEFORE DELETE ON service FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- ПРС-02: прошедшие цены не переписываются. Сегодняшнюю и будущую можно исправить,
-- удалить — только ещё не вступившую. День считается по часам клиники.
-- =====================================================================
CREATE FUNCTION service_price_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    today date;
BEGIN
    SELECT (now() AT TIME ZONE c.timezone)::date INTO today
      FROM service s JOIN clinic c ON c.id = s.clinic_id WHERE s.id = OLD.service_id;
    IF TG_OP = 'DELETE' THEN
        IF OLD.valid_from <= today THEN
            RAISE EXCEPTION 'price already in force cannot be deleted' USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;
    IF OLD.valid_from < today OR NEW.valid_from <> OLD.valid_from OR NEW.service_id <> OLD.service_id THEN
        RAISE EXCEPTION 'price history is immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER service_price_history BEFORE UPDATE OR DELETE ON service_price
    FOR EACH ROW EXECUTE FUNCTION service_price_history();

-- =====================================================================
-- Причины отмен и переносов (РАС-06), источники записи (РАС-07).
-- Значения взяты из действующего веб-клиента. Не удаляются и не переименовываются:
-- на них ссылается история визитов, ненужное выключается.
-- =====================================================================
ALTER TABLE cancel_reason
    ADD COLUMN for_cancel     boolean NOT NULL DEFAULT true,
    ADD COLUMN for_reschedule boolean NOT NULL DEFAULT true,
    ADD COLUMN sort_order     smallint NOT NULL DEFAULT 0,
    ADD CONSTRAINT cancel_reason_used CHECK (for_cancel OR for_reschedule);
CREATE UNIQUE INDEX cancel_reason_name_uq ON cancel_reason (lower(name));

INSERT INTO cancel_reason (code, name, for_cancel, for_reschedule, sort_order) VALUES
    ('patient_request', 'Просьба пациента',          true,  true,  1),
    ('patient_ill',     'Болезнь пациента',          true,  false, 2),
    ('doctor_ill',      'Болезнь врача',             true,  true,  3),
    ('roster_change',   'Изменение графика клиники', false, true,  4),
    ('booking_error',   'Ошибка записи',             true,  true,  5),
    ('other',           'Другое',                    true,  true,  100)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE lead_source ADD COLUMN sort_order smallint NOT NULL DEFAULT 0;
UPDATE lead_source SET sort_order = CASE code WHEN 'call' THEN 1 WHEN 'site' THEN 2 WHEN 'mobile' THEN 3 WHEN 'walk_in' THEN 4 ELSE 50 END;
CREATE UNIQUE INDEX lead_source_name_uq ON lead_source (lower(name));

CREATE TRIGGER cancel_reason_no_delete BEFORE DELETE ON cancel_reason FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER lead_source_no_delete BEFORE DELETE ON lead_source FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- МКБ-10 не заполняется миграцией: коды загружает управляющая из официального файла НСИ Минздрава.

-- =====================================================================
-- Право раздела: «Прейскурант, шаблоны, справочники» ведёт управляющая (ТЗ, раздел 2).
-- =====================================================================
INSERT INTO role_permission (role_id, permission)
SELECT id, 'pricelist.manage' FROM role WHERE code = 'manager'
ON CONFLICT DO NOTHING;
