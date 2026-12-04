-- Проверка инвариантов схемы на живом PostgreSQL. Запуск: psql -v ON_ERROR_STOP=1 -f invariants.sql
-- Каждый блок обязан либо пройти, либо поймать ожидаемую ошибку.
BEGIN;

INSERT INTO clinic (id, name, legal_name, inn, address)
VALUES ('00000000-0000-0000-0000-0000000000c1', 'Тест', 'ООО Тест', '7700000000', 'Москва');
INSERT INTO room (id, clinic_id, code, name) VALUES
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', '1', 'Кабинет 1'),
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c1', '2', 'Кабинет 2');
INSERT INTO employee (id, clinic_id, last_name, first_name, is_doctor) VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000c1', 'Иванов', 'Иван', true),
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000c1', 'Петров', 'Пётр', true);
INSERT INTO patient (id, clinic_id, last_name, first_name, birth_date, phone) VALUES
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c1', 'Сидорова', 'Анна', '1990-01-01', '+79990000001'),
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000c1', 'Смирнов', 'Олег', '1985-05-05', '+79990000002');

INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1',
   '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1',
   '[2027-02-08 10:00+03, 2027-02-08 11:00+03)');

-- 1. РАС-04: тот же кабинет, пересекающееся время — должно упасть
DO $$ BEGIN
  INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2',
     '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1',
     '[2027-02-08 10:45+03, 2027-02-08 11:15+03)');
  RAISE EXCEPTION 'FAIL: room overlap accepted';
EXCEPTION WHEN exclusion_violation THEN RAISE NOTICE 'OK 1: room overlap rejected';
END $$;

-- 2. РАС-04: тот же врач в другом кабинете — должно упасть
DO $$ BEGIN
  INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2',
     '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a2',
     '[2027-02-08 10:30+03, 2027-02-08 10:45+03)');
  RAISE EXCEPTION 'FAIL: doctor overlap accepted';
EXCEPTION WHEN exclusion_violation THEN RAISE NOTICE 'OK 2: doctor overlap rejected';
END $$;

-- 3. Смежный слот (конец = начало) — разрешён
INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2',
   '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1',
   '[2027-02-08 11:00+03, 2027-02-08 11:30+03)');
DO $$ BEGIN RAISE NOTICE 'OK 3: adjacent slot accepted'; END $$;

-- 4. Отменённая запись освобождает слот
UPDATE appointment SET status = 'cancelled' WHERE period = '[2027-02-08 10:00+03, 2027-02-08 11:00+03)';
INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2',
   '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a1',
   '[2027-02-08 10:00+03, 2027-02-08 10:30+03)');
DO $$ BEGIN RAISE NOTICE 'OK 4: cancelled slot is reusable'; END $$;

-- 5. АДМ-03: журнал действий нельзя изменить
INSERT INTO audit_log (action, entity) VALUES ('view', 'patient');
DO $$ BEGIN
  UPDATE audit_log SET action = 'x';
  RAISE EXCEPTION 'FAIL: audit_log updated';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE 'FAIL%' THEN RAISE; END IF;
  RAISE NOTICE 'OK 5: audit_log is append-only';
END $$;

-- 6. НФ-12: пациента нельзя удалить физически
DO $$ BEGIN
  DELETE FROM patient WHERE id = '00000000-0000-0000-0000-0000000000e1';
  RAISE EXCEPTION 'FAIL: patient deleted';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE 'FAIL%' THEN RAISE; END IF;
  RAISE NOTICE 'OK 6: patient physical delete forbidden';
END $$;

-- 7. ПЛН-01: второй активный план — ошибка
INSERT INTO treatment_plan (clinic_id, patient_id, doctor_id) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1');
DO $$ BEGIN
  INSERT INTO treatment_plan (clinic_id, patient_id, doctor_id) VALUES
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1');
  RAISE EXCEPTION 'FAIL: second active plan accepted';
EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'OK 7: one active plan per patient';
END $$;

-- 8. ПАЦ-02: триграммный поиск использует индекс-выражение
DO $$ DECLARE n int; BEGIN
  SELECT count(*) INTO n FROM patient WHERE search_text LIKE '%сидор%' AND deleted_at IS NULL;
  IF n <> 1 THEN RAISE EXCEPTION 'FAIL: search returned %', n; END IF;
  RAISE NOTICE 'OK 8: patient search by part of name';
END $$;

ROLLBACK;
