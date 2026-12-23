-- ПЛН-07 и роли (решения владельца 22.12.2026).
--
-- 1. План подписывается только целиком (подписи по этапам нет).
-- 2. Пациент не подписывает план или отказался от лечения — врач отмечает «Продолжить без лечения».
--    В таком приёме можно оказать только консультацию; подпись плана для неё не нужна.
--    Лечение в таком приёме не оказывается, даже по ранее подписанному плану.
-- 3. Устного согласия на добавления нет: всё сверх подписанного — только через подпись изменения (ПЛН-06).
-- 4. Ассистент ничего не меняет (права только на просмотр) — это настройка role_permission, не схема.

ALTER TABLE service
    ADD COLUMN is_consultation boolean NOT NULL DEFAULT false;

ALTER TABLE encounter
    ADD COLUMN treatment_declined_at timestamptz,
    ADD COLUMN treatment_declined_by uuid REFERENCES app_user(id),
    ADD CONSTRAINT encounter_declined_by CHECK ((treatment_declined_at IS NULL) = (treatment_declined_by IS NULL));

CREATE OR REPLACE FUNCTION plan_first_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    plan_patient uuid;
    enc_plan uuid;
    enc_emergency text;
    enc_declined timestamptz;
    item_plan uuid;
    item_agreed timestamptz;
    consult boolean;
BEGIN
    IF TG_TABLE_NAME IN ('encounter', 'appointment') THEN
        IF NEW.plan_id IS NULL THEN RETURN NEW; END IF;
        SELECT patient_id INTO plan_patient FROM treatment_plan WHERE id = NEW.plan_id;
        IF plan_patient IS DISTINCT FROM NEW.patient_id THEN
            RAISE EXCEPTION 'plan % belongs to another patient', NEW.plan_id USING ERRCODE = 'check_violation';
        END IF;
    ELSIF TG_TABLE_NAME = 'rendered_service' THEN
        SELECT plan_id, emergency_reason, treatment_declined_at INTO enc_plan, enc_emergency, enc_declined
          FROM encounter WHERE id = NEW.encounter_id;
        SELECT st.plan_id, it.agreed_at INTO item_plan, item_agreed
          FROM treatment_plan_item it JOIN treatment_plan_stage st ON st.id = it.stage_id
         WHERE it.id = NEW.plan_item_id;
        SELECT is_consultation INTO consult FROM service WHERE id = NEW.service_id;
        IF item_plan IS DISTINCT FROM enc_plan THEN
            RAISE EXCEPTION 'rendered service must come from the encounter plan' USING ERRCODE = 'check_violation';
        END IF;
        IF enc_declined IS NOT NULL AND NOT consult THEN
            RAISE EXCEPTION 'treatment declined: only consultation can be rendered' USING ERRCODE = 'check_violation';
        END IF;
        IF item_agreed IS NULL AND enc_emergency IS NULL AND NOT (enc_declined IS NOT NULL AND consult) THEN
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
