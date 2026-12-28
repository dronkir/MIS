-- Блок Л «Экраны в холле» (ТБЛ-01…08): приглашение в кабинет и вход устройства без сотрудника.

-- =====================================================================
-- Приглашение на табло. called_seq — версия визита в момент вызова: растёт с каждым приглашением,
-- по нему табло понимает, что пора подать сигнал.
-- =====================================================================
ALTER TABLE appointment
    ADD COLUMN called_at  timestamptz,
    ADD COLUMN called_seq integer,
    ADD CONSTRAINT appointment_called_check
        CHECK ((called_at IS NULL) = (called_seq IS NULL) AND (called_at IS NULL OR status = 'arrived'));
-- В кабинет приглашён кто-то один.
CREATE UNIQUE INDEX appointment_called_room_idx ON appointment (room_id) WHERE called_at IS NOT NULL;

-- =====================================================================
-- Телевизор или планшет в холле. Токен знает только браузер устройства, код действует один раз и недолго.
-- Подключить заново — новый код для той же строки: прежний токен перестаёт действовать.
-- =====================================================================
CREATE TABLE device (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id        uuid NOT NULL REFERENCES clinic(id),
    kind             text NOT NULL CHECK (kind IN ('board', 'kiosk')),
    name             text NOT NULL CHECK (btrim(name) <> ''),
    code_hash        bytea,
    code_expires_at  timestamptz,
    code_failures    smallint NOT NULL DEFAULT 0,      -- неверные коды, введённые, пока этот ждал
    token_hash       bytea UNIQUE,
    created_by       uuid NOT NULL REFERENCES app_user(id),
    created_at       timestamptz NOT NULL DEFAULT now(),
    connected_at     timestamptz,
    last_seen_at     timestamptz,
    revoked_by       uuid REFERENCES app_user(id),
    revoked_at       timestamptz,
    CHECK ((code_hash IS NULL) = (code_expires_at IS NULL)),
    CHECK ((token_hash IS NULL) OR (connected_at IS NOT NULL AND last_seen_at IS NOT NULL)),
    CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
    -- Отключённое устройство не может войти ни прежним токеном, ни забытым кодом.
    CHECK (revoked_at IS NULL OR (token_hash IS NULL AND code_hash IS NULL))
);
CREATE INDEX device_clinic_idx ON device (clinic_id) WHERE revoked_at IS NULL;
CREATE TRIGGER device_no_delete BEFORE DELETE ON device FOR EACH ROW EXECUTE FUNCTION forbid_change();
