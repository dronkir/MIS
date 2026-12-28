-- Блок К «Кабинет пациента на сайте» (ЛК-01…06): вход по коду из SMS, записи от имени пациента.
-- Пациент не пользователь системы: там, где раньше обязательно стоял сотрудник, теперь может быть пусто.

ALTER TABLE appointment_history
    DROP CONSTRAINT appointment_history_channel_check,
    ADD CONSTRAINT appointment_history_channel_check
        CHECK (channel IN ('staff', 'telegram', 'sms', 'link', 'kiosk', 'mobile', 'site', 'system'));

-- NULL — пациент сам, через сайт.
ALTER TABLE patient_complaint ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE patient_guardian ALTER COLUMN created_by DROP NOT NULL;

-- Согласие, данное галочкой на сайте при подтверждённом номере. Бумажного договора не заменяет.
ALTER TABLE patient_document
    DROP CONSTRAINT patient_document_signature_kind_check,
    ADD CONSTRAINT patient_document_signature_kind_check
        CHECK (signature_kind IN ('paper', 'pep_kiosk', 'pep_app', 'site'));

-- =====================================================================
-- Что можно записать с сайта. Названия и подсказки — в коде (cabinet.rules.ts),
-- здесь клиника связывает их с услугами своего прейскуранта: cli/cabinet.ts.
-- =====================================================================
CREATE TABLE cabinet_offer (
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    code        text NOT NULL,
    service_id  uuid NOT NULL REFERENCES service(id),
    PRIMARY KEY (clinic_id, code)
);

-- =====================================================================
-- Код из SMS. Строки не удаляются: по ним считаются пределы, и они хранят, когда дано согласие на ПДн.
-- =====================================================================
CREATE TABLE cabinet_code (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    phone       text NOT NULL,
    code_hash   bytea NOT NULL,
    attempts    smallint NOT NULL DEFAULT 0,
    ip          inet,
    consent_at  timestamptz NOT NULL DEFAULT now(),
    created_at  timestamptz NOT NULL DEFAULT now(),
    used_at     timestamptz
);
CREATE INDEX cabinet_code_phone_idx ON cabinet_code (clinic_id, phone, created_at DESC);
CREATE INDEX cabinet_code_recent_idx ON cabinet_code (clinic_id, created_at DESC);
CREATE TRIGGER cabinet_code_no_delete BEFORE DELETE ON cabinet_code FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE TABLE cabinet_session (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id       uuid NOT NULL REFERENCES clinic(id),
    phone           text NOT NULL,
    token_hash      bytea NOT NULL UNIQUE,         -- токен знает только браузер пациента
    failed_identify smallint NOT NULL DEFAULT 0,   -- неверные даты рождения
    ip              inet,
    created_at      timestamptz NOT NULL DEFAULT now(),
    last_seen_at    timestamptz NOT NULL DEFAULT now(),
    revoked_at      timestamptz
);
CREATE INDEX cabinet_session_phone_idx ON cabinet_session (clinic_id, phone, created_at DESC);

-- Чьи записи открыты в этом сеансе: подтвердил дату рождения или завёл карточку сам.
CREATE TABLE cabinet_session_person (
    session_id  uuid NOT NULL REFERENCES cabinet_session(id),
    patient_id  uuid NOT NULL REFERENCES patient(id),
    is_new      boolean NOT NULL,                  -- карточка заведена с сайта
    added_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (session_id, patient_id)
);
