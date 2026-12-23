-- ПЛН-06 и ЗФ-05 (решение владельца 21.12.2026).
--
-- 1. В приёме можно оказать только позицию плана, которую пациент согласовал (подписал смету
--    или изменение сметы). Позиция, добавленная после подписи, ждёт подписи изменения —
--    остальные позиции плана при этом остаются доступными.
--    Исключение — экстренный приём без согласия (ч. 9 ст. 20 323-ФЗ), причина фиксируется в приёме.
-- 2. Зубная формула заполняется на этапе плана лечения; в приёме — только просмотр.
--    Снимок формулы привязывается к плану, а в идущем приёме — ещё и к приёму.

ALTER TABLE treatment_plan_item
    ADD COLUMN agreed_at timestamptz;          -- NULL — пациент ещё не подписал эту позицию

ALTER TABLE encounter
    ADD COLUMN emergency_reason text CHECK (emergency_reason IS NULL OR length(btrim(emergency_reason)) >= 10);

ALTER TABLE dental_chart
    ADD COLUMN plan_id uuid REFERENCES treatment_plan(id);
CREATE INDEX dental_chart_patient_idx ON dental_chart (patient_id, created_at DESC);

CREATE OR REPLACE FUNCTION plan_first_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    plan_patient uuid;
    enc_plan uuid;
    enc_emergency text;
    item_plan uuid;
    item_agreed timestamptz;
BEGIN
    IF TG_TABLE_NAME IN ('encounter', 'appointment') THEN
        IF NEW.plan_id IS NULL THEN RETURN NEW; END IF;
        SELECT patient_id INTO plan_patient FROM treatment_plan WHERE id = NEW.plan_id;
        IF plan_patient IS DISTINCT FROM NEW.patient_id THEN
            RAISE EXCEPTION 'plan % belongs to another patient', NEW.plan_id USING ERRCODE = 'check_violation';
        END IF;
    ELSIF TG_TABLE_NAME = 'rendered_service' THEN
        SELECT plan_id, emergency_reason INTO enc_plan, enc_emergency FROM encounter WHERE id = NEW.encounter_id;
        SELECT st.plan_id, it.agreed_at INTO item_plan, item_agreed
          FROM treatment_plan_item it JOIN treatment_plan_stage st ON st.id = it.stage_id
         WHERE it.id = NEW.plan_item_id;
        IF item_plan IS DISTINCT FROM enc_plan THEN
            RAISE EXCEPTION 'rendered service must come from the encounter plan' USING ERRCODE = 'check_violation';
        END IF;
        IF item_agreed IS NULL AND enc_emergency IS NULL THEN
            RAISE EXCEPTION 'plan item is not agreed by the patient' USING ERRCODE = 'check_violation';
        END IF;
    ELSIF TG_TABLE_NAME = 'dental_chart' THEN
        IF NEW.plan_id IS NULL THEN RETURN NEW; END IF;
        SELECT patient_id INTO plan_patient FROM treatment_plan WHERE id = NEW.plan_id;
        IF plan_patient IS DISTINCT FROM NEW.patient_id THEN
            RAISE EXCEPTION 'chart plan belongs to another patient' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER dental_chart_plan_first BEFORE INSERT OR UPDATE OF plan_id, patient_id ON dental_chart
    FOR EACH ROW EXECUTE FUNCTION plan_first_check();
