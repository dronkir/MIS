-- ПЛН-05 «Сначала план лечения» (решение владельца 21.12.2026).
--
-- Приём всегда идёт в рамках лечения. При «Начать приём» врач выбирает:
--   • «в рамках лечения» — один из незавершённых планов пациента;
--   • «новое лечение»   — создаётся план-черновик, и первый шаг приёма — его формирование.
-- Острая боль и экстренный приём: план-черновик создаётся сразу, позиции — из оказанного при закрытии.
--
-- Следствия для схемы:
-- 1. У пациента может быть несколько незавершённых планов (терапия у одного врача, ортопедия у другого),
--    поэтому прежний инвариант ПЛН-01 «один активный план» снимается. Планы различаются названием.
-- 2. Приём (encounter) и запись (appointment) ссылаются на план. У приёма план обязателен.
-- 3. Оказанная услуга всегда — позиция плана этого приёма. Услуга сверх сметы сначала
--    становится позицией плана с пометкой added_in_encounter_id (нужна подпись пациента под изменением).

DROP INDEX IF EXISTS treatment_plan_one_active;

ALTER TABLE treatment_plan
    ADD COLUMN title text NOT NULL DEFAULT 'План лечения' CHECK (btrim(title) <> '');
ALTER TABLE treatment_plan ALTER COLUMN title DROP DEFAULT;
CREATE INDEX treatment_plan_patient_active_idx ON treatment_plan (patient_id)
    WHERE status IN ('draft', 'agreed', 'in_progress');

-- Запись может быть заранее привязана к лечению (администратор записывает «на 2-й этап эндо 26»).
ALTER TABLE appointment ADD COLUMN plan_id uuid REFERENCES treatment_plan(id);

-- Приём без плана не существует. До этой миграции приёмов в бою нет (запуск 06.02.2027).
ALTER TABLE encounter ADD COLUMN plan_id uuid NOT NULL REFERENCES treatment_plan(id);
CREATE INDEX encounter_plan_idx ON encounter (plan_id);

ALTER TABLE treatment_plan_item
    ADD COLUMN added_in_encounter_id uuid REFERENCES encounter(id);

-- Оказанная услуга — всегда позиция плана.
ALTER TABLE rendered_service ALTER COLUMN plan_item_id SET NOT NULL;

-- План приёма и записи — того же пациента; оказанная услуга — из плана своего приёма.
CREATE FUNCTION plan_first_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    plan_patient uuid;
    enc_plan uuid;
    item_plan uuid;
BEGIN
    IF TG_TABLE_NAME IN ('encounter', 'appointment') THEN
        IF NEW.plan_id IS NULL THEN RETURN NEW; END IF;
        SELECT patient_id INTO plan_patient FROM treatment_plan WHERE id = NEW.plan_id;
        IF plan_patient IS DISTINCT FROM NEW.patient_id THEN
            RAISE EXCEPTION 'plan % belongs to another patient', NEW.plan_id USING ERRCODE = 'check_violation';
        END IF;
    ELSIF TG_TABLE_NAME = 'rendered_service' THEN
        SELECT plan_id INTO enc_plan FROM encounter WHERE id = NEW.encounter_id;
        SELECT st.plan_id INTO item_plan
          FROM treatment_plan_item it JOIN treatment_plan_stage st ON st.id = it.stage_id
         WHERE it.id = NEW.plan_item_id;
        IF item_plan IS DISTINCT FROM enc_plan THEN
            RAISE EXCEPTION 'rendered service must come from the encounter plan' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER encounter_plan_first BEFORE INSERT OR UPDATE OF plan_id, patient_id ON encounter
    FOR EACH ROW EXECUTE FUNCTION plan_first_check();
CREATE TRIGGER appointment_plan_first BEFORE INSERT OR UPDATE OF plan_id, patient_id ON appointment
    FOR EACH ROW EXECUTE FUNCTION plan_first_check();
CREATE TRIGGER rendered_service_plan_first BEFORE INSERT OR UPDATE OF plan_item_id, encounter_id ON rendered_service
    FOR EACH ROW EXECUTE FUNCTION plan_first_check();
