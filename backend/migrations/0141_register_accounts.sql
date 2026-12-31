-- Решение 29.12.2026: касс несколько, у каждой свой счёт в «Финансах». Иначе наличные не сверить с её Z-отчётом.
ALTER TABLE fin_account
    ADD COLUMN register_id uuid UNIQUE,
    ADD CONSTRAINT fin_account_register FOREIGN KEY (clinic_id, register_id) REFERENCES cash_register (clinic_id, id),
    DROP CONSTRAINT fin_account_clinic_id_name_key;
-- Имя счёта кассы берётся из кабинета, поэтому после переименования кабинетов может совпасть со старым.
CREATE UNIQUE INDEX fin_account_name_uq ON fin_account (clinic_id, name) WHERE register_id IS NULL;
DROP INDEX fin_account_takings_uq;
CREATE UNIQUE INDEX fin_account_transit_uq ON fin_account (clinic_id) WHERE kind = 'transit';

-- Прежняя касса была одна: её счёт достаётся той же кассе, что и смены (0140).
UPDATE fin_account a SET register_id = (
    SELECT c.id FROM cash_register c JOIN room r ON r.id = c.room_id
     WHERE c.clinic_id = a.clinic_id ORDER BY r.sort_order, r.name LIMIT 1)
 WHERE kind = 'till';
-- Кассы в клинике нет, а на счёте могли быть операции: остаётся обычным счётом наличных.
UPDATE fin_account SET kind = 'cash' WHERE kind = 'till' AND register_id IS NULL;
ALTER TABLE fin_account ADD CONSTRAINT fin_account_till CHECK ((kind = 'till') = (register_id IS NOT NULL));

-- Счёт появляется вместе с кассой, кто бы её ни завёл.
CREATE FUNCTION cash_register_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO fin_account (clinic_id, name, kind, sort_order, register_id)
    SELECT NEW.clinic_id, 'Касса: ' || name, 'till', 1, NEW.id FROM room WHERE id = NEW.room_id
    ON CONFLICT (register_id) DO NOTHING;
    RETURN NULL;
END $$;
CREATE TRIGGER cash_register_account AFTER INSERT ON cash_register FOR EACH ROW EXECUTE FUNCTION cash_register_account();
INSERT INTO fin_account (clinic_id, name, kind, sort_order, register_id)
SELECT c.clinic_id, 'Касса: ' || r.name, 'till', 1, c.id FROM cash_register c JOIN room r ON r.id = c.room_id
ON CONFLICT (register_id) DO NOTHING;

CREATE OR REPLACE FUNCTION open_books(target uuid) RETURNS void LANGUAGE sql AS $$
    INSERT INTO books (clinic_id, start_date)
    SELECT id, date_trunc('month', now() AT TIME ZONE timezone)::date FROM clinic WHERE id = target
    ON CONFLICT DO NOTHING;

    INSERT INTO fin_account (clinic_id, name, kind, sort_order) VALUES
        (target, 'Сейф', 'cash', 2), (target, 'Карты и СБП в пути', 'transit', 3), (target, 'Расчётный счёт', 'bank', 4)
    ON CONFLICT DO NOTHING;

    INSERT INTO warehouse (clinic_id, name, sort_order) VALUES (target, 'Основной склад', 0) ON CONFLICT DO NOTHING;
    INSERT INTO warehouse (clinic_id, name, sort_order)
    SELECT clinic_id, name, 1 + sort_order FROM room WHERE clinic_id = target AND is_active ORDER BY sort_order
    ON CONFLICT DO NOTHING;
$$;
