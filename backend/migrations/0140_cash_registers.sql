-- Решение 29.12.2026: кассы стоят в кабинетах врачей. У каждой своя смена, свои чеки и свой Web-сервер АТОЛ.
-- Сколько касс и в каких кабинетах, хранится здесь; меняет это команда manager register.
CREATE TABLE cash_register (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    clinic_id   uuid NOT NULL REFERENCES clinic(id),
    room_id     uuid NOT NULL UNIQUE REFERENCES room(id),
    atol_url    text CHECK (atol_url ~ '^https?://'),   -- пусто — ККТ не подключена, оплаты сохраняются без чека
    is_active   boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (clinic_id, id)
);
CREATE TRIGGER cash_register_no_delete BEFORE DELETE ON cash_register FOR EACH ROW EXECUTE FUNCTION forbid_change();

INSERT INTO cash_register (clinic_id, room_id) SELECT clinic_id, id FROM room WHERE is_active;

-- До этого касса была одна: её смены достаются первому кабинету. Номер смены остаётся сквозным по клинике.
ALTER TABLE cash_shift ADD COLUMN register_id uuid;
UPDATE cash_shift s SET register_id = (
    SELECT c.id FROM cash_register c JOIN room r ON r.id = c.room_id
     WHERE c.clinic_id = s.clinic_id ORDER BY r.sort_order, r.name LIMIT 1);
DROP INDEX cash_shift_one_open;
ALTER TABLE cash_shift
    ALTER COLUMN register_id SET NOT NULL,
    ADD CONSTRAINT cash_shift_register FOREIGN KEY (clinic_id, register_id) REFERENCES cash_register (clinic_id, id);
CREATE UNIQUE INDEX cash_shift_one_open ON cash_shift (register_id) WHERE closed_at IS NULL;

-- «Моя касса» выбирается на рабочем месте, поэтому живёт вместе со входом. Пусто — по графику.
ALTER TABLE user_session ADD COLUMN cash_register_id uuid REFERENCES cash_register(id);
