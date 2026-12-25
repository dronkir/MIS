-- Блок Д «План и приём» (ПЛН-01…07, ЗФ-01…05, ДНВ-01…07).
--
-- 1. Правила «сначала план» держат внешние ключи, а не триггеры: прежний триггер обходился шестью
--    способами (docs/reviews, ревью архитектора 21.12, п. 2.1).
-- 2. Подписанная смета хранится снимком и не меняется (п. 2.2).
-- 3. Черновик дневника живёт в приёме, версии появляются при закрытии и неизменны (ДНВ-04).

-- =====================================================================
-- Зубы. Услуга может относиться к нескольким зубам: мост 14–16, протез.
-- =====================================================================
CREATE FUNCTION fdi_teeth_ok(t smallint[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT coalesce(bool_and(x IS NOT NULL AND x / 10 BETWEEN 1 AND 4 AND x % 10 BETWEEN 1 AND 8), true)
       AND count(*) = count(DISTINCT x)
      FROM unnest(t) AS x
$$;

-- ЗФ-02. Коды и названия совпадают с web/src/domain/dental.ts (backend/test/dental-match-web.test.ts).
ALTER TABLE tooth_status ADD COLUMN sort_order smallint NOT NULL DEFAULT 0;
INSERT INTO tooth_status (code, name, sort_order) VALUES
    ('H',  'здоров',             1),
    ('C',  'кариес',             2),
    ('P',  'пломба',             3),
    ('Pt', 'пульпит',            4),
    ('Pd', 'периодонтит',        5),
    ('Cr', 'коронка',            6),
    ('Vk', 'вкладка',            7),
    ('I',  'имплант',            8),
    ('R',  'корень',             9),
    ('O',  'отсутствует',       10),
    ('U',  'подлежит удалению', 11)
ON CONFLICT (code) DO NOTHING;

DROP TRIGGER encounter_plan_first ON encounter;
DROP TRIGGER appointment_plan_first ON appointment;
DROP TRIGGER rendered_service_plan_first ON rendered_service;
DROP TRIGGER dental_chart_plan_first ON dental_chart;
DROP FUNCTION plan_first_check();

-- =====================================================================
-- План
-- =====================================================================
CREATE SEQUENCE treatment_plan_number_seq;
ALTER TABLE treatment_plan
    ADD COLUMN number     integer NOT NULL DEFAULT nextval('treatment_plan_number_seq'),
    ADD COLUMN created_by uuid REFERENCES app_user(id),
    -- Меняется при каждой правке состава. Подписать можно только то, что видно на экране.
    ADD COLUMN version    integer NOT NULL DEFAULT 1,
    -- Когда подписан, хранит первая версия сметы.
    DROP COLUMN agreed_at,
    DROP COLUMN price_date,
    ADD CONSTRAINT treatment_plan_number_uq UNIQUE (clinic_id, number),
    ADD CONSTRAINT treatment_plan_patient_uq UNIQUE (id, patient_id);
ALTER SEQUENCE treatment_plan_number_seq OWNED BY treatment_plan.number;
CREATE TRIGGER treatment_plan_no_delete BEFORE DELETE ON treatment_plan FOR EACH ROW EXECUTE FUNCTION forbid_change();

ALTER TABLE treatment_plan_stage
    ADD CONSTRAINT treatment_plan_stage_title CHECK (btrim(title) <> ''),
    ADD CONSTRAINT treatment_plan_stage_title_uq UNIQUE (plan_id, title),
    ADD CONSTRAINT treatment_plan_stage_plan_uq UNIQUE (id, plan_id);

-- Подписанная смета: то, что пациент держал в руках. Первая подпись — версия 1, подпись изменения — следующая.
CREATE TABLE treatment_plan_revision (
    plan_id     uuid NOT NULL REFERENCES treatment_plan(id),
    revision    integer NOT NULL CHECK (revision > 0),
    -- {"title", "doctor", "stages": [{"title", "items": [{"id","code","name","tooth","includes","priceKop"}]}]}
    content     jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
    total_kop   bigint NOT NULL CHECK (total_kop >= 0),
    signed_at   timestamptz NOT NULL DEFAULT now(),
    -- Врач, который отметил подпись пациента под бумажной сметой.
    recorded_by uuid NOT NULL REFERENCES app_user(id),
    PRIMARY KEY (plan_id, revision)
);
CREATE TRIGGER treatment_plan_revision_no_change BEFORE UPDATE OR DELETE ON treatment_plan_revision
    FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Позиция плана: снимок услуги целиком (ПЛН-03). Название, код и вид вмешательства в прейскуранте
-- могут поменяться, подписанная позиция — нет.
ALTER TABLE treatment_plan_item
    ADD COLUMN seq             bigint GENERATED ALWAYS AS IDENTITY,  -- порядок добавления
    ADD COLUMN plan_id         uuid,
    ADD COLUMN code            text,
    ADD COLUMN name            text,
    ADD COLUMN ids_kind        text CHECK (ids_kind IN ('therapy', 'endo', 'ortho', 'surgery', 'hygiene')),
    ADD COLUMN is_consultation boolean NOT NULL DEFAULT false,
    ADD COLUMN teeth           smallint[] NOT NULL DEFAULT '{}',
    ADD COLUMN created_at      timestamptz NOT NULL DEFAULT now(),
    -- Версия сметы, в которой пациент подписал позицию. NULL — ещё не подписал.
    ADD COLUMN agreed_revision integer;
UPDATE treatment_plan_item i SET
    plan_id = (SELECT st.plan_id FROM treatment_plan_stage st WHERE st.id = i.stage_id),
    teeth = CASE WHEN i.tooth IS NULL THEN '{}' ELSE ARRAY[i.tooth] END,
    (code, name, ids_kind, is_consultation) =
        (SELECT coalesce(s.code, '—'), s.name, coalesce(s.ids_kind, 'therapy'), s.is_consultation FROM service s WHERE s.id = i.service_id);
ALTER TABLE treatment_plan_item
    DROP COLUMN tooth,
    DROP COLUMN agreed_at,
    DROP COLUMN quantity,                      -- две одинаковые услуги — две позиции: выполняются порознь
    ALTER COLUMN plan_id SET NOT NULL,
    ALTER COLUMN code SET NOT NULL,
    ALTER COLUMN name SET NOT NULL,
    ALTER COLUMN ids_kind SET NOT NULL,
    ALTER COLUMN is_consultation DROP DEFAULT,
    DROP CONSTRAINT treatment_plan_item_stage_id_fkey,
    ADD CONSTRAINT treatment_plan_item_stage_fk FOREIGN KEY (stage_id, plan_id) REFERENCES treatment_plan_stage (id, plan_id),
    ADD CONSTRAINT treatment_plan_item_agreed_fk FOREIGN KEY (plan_id, agreed_revision) REFERENCES treatment_plan_revision (plan_id, revision),
    ADD CONSTRAINT treatment_plan_item_teeth CHECK (fdi_teeth_ok(teeth)),
    ADD CONSTRAINT treatment_plan_item_plan_uq UNIQUE (id, plan_id, service_id);
CREATE INDEX treatment_plan_item_plan_idx ON treatment_plan_item (plan_id, seq);

CREATE FUNCTION treatment_plan_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - 'agreed_revision' - 'status') <> (to_jsonb(OLD) - 'agreed_revision' - 'status')
       OR (OLD.agreed_revision IS NOT NULL AND NEW.agreed_revision IS DISTINCT FROM OLD.agreed_revision)
       OR (OLD.status <> 'planned' AND NEW.status <> OLD.status) THEN
        RAISE EXCEPTION 'plan item is a snapshot: add a new one' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER treatment_plan_item_guard BEFORE UPDATE ON treatment_plan_item
    FOR EACH ROW EXECUTE FUNCTION treatment_plan_item_guard();
CREATE TRIGGER treatment_plan_item_no_delete BEFORE DELETE ON treatment_plan_item FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Приём
-- =====================================================================
ALTER TABLE appointment
    ADD CONSTRAINT appointment_patient_uq UNIQUE (id, patient_id),
    DROP CONSTRAINT appointment_plan_id_fkey,
    ADD CONSTRAINT appointment_plan_fk FOREIGN KEY (plan_id, patient_id) REFERENCES treatment_plan (id, patient_id);

ALTER TABLE encounter
    ADD COLUMN draft          jsonb,           -- несохранённый в версию дневник; после закрытия пуст
    ADD COLUMN draft_saved_at timestamptz,
    DROP CONSTRAINT encounter_plan_id_fkey,
    DROP CONSTRAINT encounter_appointment_id_fkey,
    ADD CONSTRAINT encounter_plan_fk FOREIGN KEY (plan_id, patient_id) REFERENCES treatment_plan (id, patient_id),
    ADD CONSTRAINT encounter_appointment_fk FOREIGN KEY (appointment_id, patient_id) REFERENCES appointment (id, patient_id),
    ADD CONSTRAINT encounter_plan_uq UNIQUE (id, plan_id),
    ADD CONSTRAINT encounter_patient_uq UNIQUE (id, patient_id),
    ADD CONSTRAINT encounter_draft CHECK ((draft IS NULL) = (draft_saved_at IS NULL)),
    ADD CONSTRAINT encounter_closed CHECK ((status = 'closed') = (closed_at IS NOT NULL)
        AND (status = 'open' OR (draft IS NULL AND current_version > 0)));

ALTER TABLE treatment_plan_item
    DROP CONSTRAINT treatment_plan_item_added_in_encounter_id_fkey,
    ADD CONSTRAINT treatment_plan_item_added_fk FOREIGN KEY (added_in_encounter_id, plan_id) REFERENCES encounter (id, plan_id);

-- Приём только по незакрытому плану; основания приёма (план, пациент, экстренность) задним числом не меняются.
CREATE FUNCTION encounter_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM 1 FROM treatment_plan WHERE id = NEW.plan_id AND status IN ('completed', 'cancelled') FOR SHARE;
        IF FOUND THEN RAISE EXCEPTION 'treatment plan is closed' USING ERRCODE = 'check_violation'; END IF;
        RETURN NEW;
    END IF;
    IF (NEW.appointment_id, NEW.patient_id, NEW.doctor_id, NEW.plan_id, NEW.emergency_reason)
           IS DISTINCT FROM (OLD.appointment_id, OLD.patient_id, OLD.doctor_id, OLD.plan_id, OLD.emergency_reason)
       OR (OLD.treatment_declined_at IS NOT NULL AND NEW.treatment_declined_at IS DISTINCT FROM OLD.treatment_declined_at)
       OR (OLD.status = 'closed' AND (NEW.status <> 'closed' OR NEW.closed_at <> OLD.closed_at
           OR NEW.treatment_declined_at IS DISTINCT FROM OLD.treatment_declined_at)) THEN
        RAISE EXCEPTION 'encounter basis is immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER encounter_guard BEFORE INSERT OR UPDATE ON encounter FOR EACH ROW EXECUTE FUNCTION encounter_guard();

CREATE FUNCTION treatment_plan_close_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM encounter WHERE plan_id = NEW.id AND status = 'open') THEN
        RAISE EXCEPTION 'treatment plan has an open encounter' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER treatment_plan_close_guard BEFORE UPDATE OF status ON treatment_plan
    FOR EACH ROW WHEN (NEW.status IN ('completed', 'cancelled')) EXECUTE FUNCTION treatment_plan_close_guard();

ALTER TABLE encounter_version ADD COLUMN recall_weeks smallint CHECK (recall_weeks BETWEEN 1 AND 104);

-- Диагноз печатается с тем названием, с которым поставлен. Основной или сопутствующий, врач на экране
-- пока не указывает, поэтому вид остаётся пустым, а не «основной» по умолчанию.
ALTER TABLE encounter_diagnosis
    ADD COLUMN position smallint NOT NULL DEFAULT 1,
    ADD COLUMN title    text,
    ALTER COLUMN kind DROP NOT NULL,
    ALTER COLUMN kind DROP DEFAULT,
    DROP CONSTRAINT encounter_diagnosis_tooth_check,
    ADD CONSTRAINT encounter_diagnosis_tooth CHECK (tooth IS NULL OR fdi_teeth_ok(ARRAY[tooth]));
UPDATE encounter_diagnosis d SET title = (SELECT i.title FROM icd10 i WHERE i.code = d.icd10_code);
ALTER TABLE encounter_diagnosis
    ALTER COLUMN position DROP DEFAULT,
    ALTER COLUMN title SET NOT NULL,
    ADD CONSTRAINT encounter_diagnosis_position_uq UNIQUE (encounter_version_id, position);
CREATE TRIGGER encounter_diagnosis_no_change BEFORE UPDATE OR DELETE ON encounter_diagnosis
    FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Оказанные услуги. Название, зубы и состав — в позиции плана: она неизменна.
-- =====================================================================
ALTER TABLE rendered_service ADD COLUMN plan_id uuid;
UPDATE rendered_service r SET plan_id = (SELECT e.plan_id FROM encounter e WHERE e.id = r.encounter_id);
ALTER TABLE rendered_service
    ALTER COLUMN plan_id SET NOT NULL,
    DROP COLUMN tooth,
    DROP COLUMN includes,
    DROP CONSTRAINT rendered_service_encounter_id_fkey,
    DROP CONSTRAINT rendered_service_plan_item_id_fkey,
    ADD CONSTRAINT rendered_service_encounter_plan_fk FOREIGN KEY (encounter_id, plan_id) REFERENCES encounter (id, plan_id),
    ADD CONSTRAINT rendered_service_encounter_patient_fk FOREIGN KEY (encounter_id, patient_id) REFERENCES encounter (id, patient_id),
    ADD CONSTRAINT rendered_service_item_fk FOREIGN KEY (plan_item_id, plan_id, service_id) REFERENCES treatment_plan_item (id, plan_id, service_id);
-- Позицию плана оказывают один раз.
CREATE UNIQUE INDEX rendered_service_item_once ON rendered_service (plan_item_id) WHERE cancelled_at IS NULL;
CREATE INDEX rendered_service_encounter_idx ON rendered_service (encounter_id);

-- ПЛН-06, ПЛН-07: только подписанное; отказ от лечения — только консультация; экстренный приём — исключение.
CREATE FUNCTION rendered_service_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    e encounter;
    i treatment_plan_item;
BEGIN
    SELECT * INTO e FROM encounter WHERE id = NEW.encounter_id;
    SELECT * INTO i FROM treatment_plan_item WHERE id = NEW.plan_item_id;
    IF e.treatment_declined_at IS NOT NULL THEN
        IF NOT i.is_consultation THEN
            RAISE EXCEPTION 'treatment declined: only consultation can be rendered' USING ERRCODE = 'check_violation';
        END IF;
    ELSIF i.agreed_revision IS NULL AND e.emergency_reason IS NULL THEN
        RAISE EXCEPTION 'plan item is not agreed by the patient' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER rendered_service_guard BEFORE INSERT OR UPDATE OF encounter_id, plan_item_id ON rendered_service
    FOR EACH ROW EXECUTE FUNCTION rendered_service_guard();
CREATE TRIGGER rendered_service_no_delete BEFORE DELETE ON rendered_service FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- =====================================================================
-- Зубная формула (ЗФ-05): снимок плана, в идущем приёме — ещё и приёма
-- =====================================================================
ALTER TABLE dental_chart
    ADD COLUMN taken_at timestamptz NOT NULL DEFAULT now(),
    DROP CONSTRAINT dental_chart_plan_id_fkey,
    DROP CONSTRAINT dental_chart_encounter_id_fkey,
    ADD CONSTRAINT dental_chart_plan_fk FOREIGN KEY (plan_id, patient_id) REFERENCES treatment_plan (id, patient_id),
    ADD CONSTRAINT dental_chart_encounter_plan_fk FOREIGN KEY (encounter_id, plan_id) REFERENCES encounter (id, plan_id),
    ADD CONSTRAINT dental_chart_encounter_patient_fk FOREIGN KEY (encounter_id, patient_id) REFERENCES encounter (id, patient_id);
UPDATE dental_chart SET taken_at = created_at;
DROP INDEX dental_chart_patient_idx;
CREATE INDEX dental_chart_patient_idx ON dental_chart (patient_id, taken_at DESC);
CREATE TRIGGER dental_chart_no_delete BEFORE DELETE ON dental_chart FOR EACH ROW EXECUTE FUNCTION forbid_change();
