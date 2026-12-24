-- Проверка инвариантов схемы на живом PostgreSQL. Запуск: psql -v ON_ERROR_STOP=1 -f invariants.sql
-- Каждый блок обязан либо пройти, либо поймать ожидаемую ошибку.
BEGIN;

INSERT INTO clinic (id, name, legal_name, inn, address)
VALUES ('00000000-0000-0000-0000-0000000000c1', 'Тест', 'ООО Тест', '7700000000', 'Москва');
INSERT INTO room (id, clinic_id, code, name) VALUES
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', '1', 'Кабинет 1'),
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000c1', '2', 'Кабинет 2');
INSERT INTO employee (id, clinic_id, last_name, first_name, position, is_doctor) VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000c1', 'Иванов', 'Иван', 'doctor', true),
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000c1', 'Петров', 'Пётр', 'doctor', true);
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
UPDATE appointment SET status = 'cancelled', cancelled_at = now(), cancel_reason_id = (SELECT id FROM cancel_reason WHERE code = 'other')
 WHERE period = '[2027-02-08 10:00+03, 2027-02-08 11:00+03)';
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

-- 7. ПЛН-05: у пациента может быть несколько незавершённых лечений; название обязательно
INSERT INTO treatment_plan (clinic_id, patient_id, doctor_id, title) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', 'Лечение 26');
INSERT INTO treatment_plan (id, clinic_id, patient_id, doctor_id, title) VALUES
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d2', 'Протезирование 16');
DO $$ BEGIN
  INSERT INTO treatment_plan (clinic_id, patient_id, doctor_id, title) VALUES
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', '  ');
  RAISE EXCEPTION 'FAIL: plan without title accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 7: several active plans, title required';
END $$;

-- 8. ПАЦ-02: триграммный поиск использует индекс-выражение
DO $$ DECLARE n int; BEGIN
  SELECT count(*) INTO n FROM patient WHERE search_text LIKE '%сидор%' AND deleted_at IS NULL;
  IF n <> 1 THEN RAISE EXCEPTION 'FAIL: search returned %', n; END IF;
  RAISE NOTICE 'OK 8: patient search by part of name';
END $$;

-- 9. Составные услуги: состав без цены, пустой строки быть не может, снимок в плане независим от прейскуранта
INSERT INTO service_category (id, clinic_id, name) VALUES ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000c1', 'Кариес');
INSERT INTO service (id, clinic_id, category_id, code, name) VALUES
  ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1', 'К-005', 'Лечение кариеса «под ключ»');
INSERT INTO service_component (service_id, position, name) VALUES
  ('00000000-0000-0000-0000-0000000000f2', 1, 'Анестезия'),
  ('00000000-0000-0000-0000-0000000000f2', 2, 'Пломба');
DO $$ BEGIN
  INSERT INTO service_component (service_id, position, name) VALUES ('00000000-0000-0000-0000-0000000000f2', 3, '  ');
  RAISE EXCEPTION 'FAIL: empty component accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 9a: empty component rejected';
END $$;
DO $$ DECLARE plan uuid; stage uuid; inc text[]; BEGIN
  SELECT id INTO plan FROM treatment_plan WHERE patient_id = '00000000-0000-0000-0000-0000000000e1' AND title = 'Лечение 26';
  INSERT INTO treatment_plan_stage (plan_id, position, title) VALUES (plan, 99, 'Этап') RETURNING id INTO stage;
  INSERT INTO treatment_plan_item (stage_id, service_id, tooth, unit_price_kop, includes)
    SELECT stage, '00000000-0000-0000-0000-0000000000f2', 26, 550000, array_agg(name ORDER BY position)
    FROM service_component WHERE service_id = '00000000-0000-0000-0000-0000000000f2';
  UPDATE service_component SET name = 'Изменено в прейскуранте' WHERE position = 1;
  SELECT includes INTO inc FROM treatment_plan_item WHERE stage_id = stage;
  IF inc <> ARRAY['Анестезия', 'Пломба'] THEN RAISE EXCEPTION 'FAIL: plan snapshot changed: %', inc; END IF;
  RAISE NOTICE 'OK 9b: plan item keeps composition snapshot';
END $$;

-- 10. ПЛН-05: приём без плана и с планом другого пациента невозможен; услуга — только из плана приёма
DO $$ DECLARE appt uuid; BEGIN
  SELECT id INTO appt FROM appointment LIMIT 1;
  INSERT INTO encounter (clinic_id, appointment_id, patient_id, doctor_id)
    VALUES ('00000000-0000-0000-0000-0000000000c1', appt, '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1');
  RAISE EXCEPTION 'FAIL: encounter without plan accepted';
EXCEPTION WHEN not_null_violation THEN RAISE NOTICE 'OK 10a: encounter requires plan';
END $$;
DO $$ DECLARE appt uuid; plan uuid; BEGIN
  INSERT INTO treatment_plan (clinic_id, patient_id, doctor_id, title)
    VALUES ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000d1', 'Чужой план')
    RETURNING id INTO plan;
  SELECT id INTO appt FROM appointment LIMIT 1;
  INSERT INTO encounter (clinic_id, appointment_id, patient_id, doctor_id, plan_id)
    VALUES ('00000000-0000-0000-0000-0000000000c1', appt, '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', plan);
  RAISE EXCEPTION 'FAIL: plan of another patient accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 10b: encounter plan belongs to the patient';
END $$;
DO $$ DECLARE appt uuid; enc uuid; plan uuid; other_item uuid; BEGIN
  SELECT id INTO appt FROM appointment LIMIT 1;
  SELECT id INTO plan FROM treatment_plan WHERE title = 'Лечение 26';
  INSERT INTO encounter (clinic_id, appointment_id, patient_id, doctor_id, plan_id)
    VALUES ('00000000-0000-0000-0000-0000000000c1', appt, '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', plan)
    RETURNING id INTO enc;
  -- позиция из второго плана того же пациента
  INSERT INTO treatment_plan_stage (plan_id, position, title) VALUES ('00000000-0000-0000-0000-0000000000b2', 1, 'Ортопедия');
  INSERT INTO treatment_plan_item (stage_id, service_id, unit_price_kop)
    VALUES ((SELECT id FROM treatment_plan_stage WHERE plan_id = '00000000-0000-0000-0000-0000000000b2'), '00000000-0000-0000-0000-0000000000f2', 100)
    RETURNING id INTO other_item;
  INSERT INTO rendered_service (clinic_id, encounter_id, patient_id, doctor_id, service_id, plan_item_id, unit_price_kop)
    VALUES ('00000000-0000-0000-0000-0000000000c1', enc, '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f2', other_item, 100);
  RAISE EXCEPTION 'FAIL: service from another plan accepted';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 10c: rendered service only from encounter plan';
END $$;

-- 11. ПЛН-06: оказать можно только согласованную позицию плана приёма; экстренный приём — исключение
DO $$ DECLARE enc uuid; item uuid; BEGIN
  SELECT id INTO enc FROM encounter WHERE plan_id = (SELECT id FROM treatment_plan WHERE title = 'Лечение 26') LIMIT 1;
  IF enc IS NULL THEN
    INSERT INTO encounter (clinic_id, appointment_id, patient_id, doctor_id, plan_id)
      VALUES ('00000000-0000-0000-0000-0000000000c1', (SELECT id FROM appointment LIMIT 1), '00000000-0000-0000-0000-0000000000e1',
              '00000000-0000-0000-0000-0000000000d1', (SELECT id FROM treatment_plan WHERE title = 'Лечение 26'))
      RETURNING id INTO enc;
  END IF;
  SELECT it.id INTO item FROM treatment_plan_item it JOIN treatment_plan_stage st ON st.id = it.stage_id
   WHERE st.plan_id = (SELECT id FROM treatment_plan WHERE title = 'Лечение 26') LIMIT 1;
  BEGIN
    INSERT INTO rendered_service (clinic_id, encounter_id, patient_id, doctor_id, service_id, plan_item_id, unit_price_kop)
      VALUES ('00000000-0000-0000-0000-0000000000c1', enc, '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f2', item, 550000);
    RAISE EXCEPTION 'FAIL: unagreed plan item rendered';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 11a: unagreed plan item rejected';
  END;
  UPDATE treatment_plan_item SET agreed_at = now() WHERE id = item;
  INSERT INTO rendered_service (clinic_id, encounter_id, patient_id, doctor_id, service_id, plan_item_id, unit_price_kop)
    VALUES ('00000000-0000-0000-0000-0000000000c1', enc, '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f2', item, 550000);
  RAISE NOTICE 'OK 11b: agreed plan item rendered';
END $$;

-- 12. ПЛН-07: «без лечения» — только консультация, она проходит без подписи плана
DO $$ DECLARE enc uuid; plan uuid; stage uuid; cons_item uuid; treat_item uuid; usr uuid; BEGIN
  INSERT INTO service (id, clinic_id, category_id, code, name, is_consultation) VALUES
    ('00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1', 'К-001', 'Консультация', true);
  INSERT INTO treatment_plan (clinic_id, patient_id, doctor_id, title)
    VALUES ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000d2', 'Отказ') RETURNING id INTO plan;
  INSERT INTO treatment_plan_stage (plan_id, position, title) VALUES (plan, 1, 'Этап 1') RETURNING id INTO stage;
  INSERT INTO treatment_plan_item (stage_id, service_id, unit_price_kop) VALUES (stage, '00000000-0000-0000-0000-0000000000f3', 150000) RETURNING id INTO cons_item;
  INSERT INTO treatment_plan_item (stage_id, service_id, unit_price_kop, agreed_at) VALUES (stage, '00000000-0000-0000-0000-0000000000f2', 550000, now()) RETURNING id INTO treat_item;
  INSERT INTO appointment (id, clinic_id, patient_id, doctor_id, room_id, period) VALUES
    ('00000000-0000-0000-0000-0000000000a9', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2',
     '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000a2', '[2027-02-09 10:00+03, 2027-02-09 11:00+03)');
  SELECT id INTO usr FROM app_user LIMIT 1;
  IF usr IS NULL THEN
    INSERT INTO app_user (employee_id, login, password_hash) VALUES ('00000000-0000-0000-0000-0000000000d2', 'doc-test', 'x') RETURNING id INTO usr;
  END IF;
  INSERT INTO encounter (clinic_id, appointment_id, patient_id, doctor_id, plan_id, treatment_declined_at, treatment_declined_by)
    VALUES ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000a9', '00000000-0000-0000-0000-0000000000e2',
            '00000000-0000-0000-0000-0000000000d2', plan, now(), usr) RETURNING id INTO enc;
  INSERT INTO rendered_service (clinic_id, encounter_id, patient_id, doctor_id, service_id, plan_item_id, unit_price_kop)
    VALUES ('00000000-0000-0000-0000-0000000000c1', enc, '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000f3', cons_item, 150000);
  RAISE NOTICE 'OK 12a: consultation without signature when treatment declined';
  BEGIN
    INSERT INTO rendered_service (clinic_id, encounter_id, patient_id, doctor_id, service_id, plan_item_id, unit_price_kop)
      VALUES ('00000000-0000-0000-0000-0000000000c1', enc, '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000f2', treat_item, 550000);
    RAISE EXCEPTION 'FAIL: treatment rendered after decline';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 12b: treatment rejected after decline';
  END;
END $$;

-- 13. АДМ-03: цепочка хэшей журнала. Подмена строки в обход триггеров видна при проверке.
INSERT INTO audit_log (action, entity, summary) VALUES ('update', 'employee', 'раз'), ('update', 'employee', 'два');
DO $$ BEGIN
  IF (SELECT count(*) FROM audit_log WHERE hash IS NULL) > 0 THEN RAISE EXCEPTION 'FAIL: audit row without hash'; END IF;
  IF audit_log_first_broken() IS NOT NULL THEN RAISE EXCEPTION 'FAIL: intact audit chain reported broken'; END IF;
  RAISE NOTICE 'OK 13a: audit chain is intact';
END $$;
ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update;
UPDATE audit_log SET summary = 'подмена' WHERE summary = 'раз';
ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_update;
DO $$ BEGIN
  IF audit_log_first_broken() IS NULL THEN RAISE EXCEPTION 'FAIL: tampered audit row not detected'; END IF;
  RAISE NOTICE 'OK 13b: tampered audit row detected';
END $$;

-- 14. СОТ-02: врач — это должность, признак и должность не расходятся
DO $$ BEGIN
  UPDATE employee SET position = 'admin' WHERE id = '00000000-0000-0000-0000-0000000000d1';
  RAISE EXCEPTION 'FAIL: doctor flag and position diverged';
EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 14: doctor flag matches position';
END $$;

-- 15. ГРФ: план и причины неизменны, возврата в черновик нет, два врача не стоят в одном кабинете
DO $$
DECLARE
  c uuid := '00000000-0000-0000-0000-0000000000c1';
  d1 uuid := '00000000-0000-0000-0000-0000000000d1';
  d2 uuid := '00000000-0000-0000-0000-0000000000d2';
  r1 uuid := '00000000-0000-0000-0000-0000000000a1';
BEGIN
  INSERT INTO roster_month (clinic_id, month) VALUES (c, '2027-02-01');
  INSERT INTO roster_entry (clinic_id, month, layer, employee_id, date, kind, position, from_min, to_min, room_id)
    SELECT c, '2027-02-01', l, d1, '2027-02-08', 'work', 'doctor', 540, 900, r1 FROM unnest(ARRAY['current', 'plan']) l;
  BEGIN
    INSERT INTO roster_entry (clinic_id, month, layer, employee_id, date, kind, position, from_min, to_min, room_id)
      VALUES (c, '2027-02-01', 'current', d2, '2027-02-08', 'work', 'doctor', 840, 960, r1);
    RAISE EXCEPTION 'FAIL: two doctors in one room';
  EXCEPTION WHEN exclusion_violation THEN RAISE NOTICE 'OK 15a: room is taken by one doctor'; END;
  BEGIN
    INSERT INTO roster_entry (clinic_id, month, layer, employee_id, date, kind) VALUES (c, '2027-02-01', 'current', d1, '2027-02-08', 'sick');
    RAISE EXCEPTION 'FAIL: work and absence on the same day';
  EXCEPTION WHEN exclusion_violation THEN RAISE NOTICE 'OK 15b: absence takes the whole day'; END;
  UPDATE roster_month SET status = 'approved', approved_at = now(), approved_by = d1 WHERE clinic_id = c;
  BEGIN
    UPDATE roster_month SET status = 'draft', approved_at = NULL, approved_by = NULL WHERE clinic_id = c;
    RAISE EXCEPTION 'FAIL: approved roster returned to draft';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 15c: no way back to draft'; END;
  BEGIN
    DELETE FROM roster_entry WHERE layer = 'plan';
    RAISE EXCEPTION 'FAIL: plan deleted';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 15d: plan is immutable'; END;
  BEGIN
    INSERT INTO roster_correction (clinic_id, month, employee_id, date, after, reason, created_by) VALUES (c, '2027-02-01', d1, '2027-02-09', '{"kind":"sick"}', 'Другое', d1);
    RAISE EXCEPTION 'FAIL: reason "other" without comment';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 15e: other reason needs a comment'; END;
END $$;

-- 16. ПРС: незаполненная услуга не включается, прошедшая цена не меняется
DO $$ DECLARE svc uuid := '00000000-0000-0000-0000-0000000000f2'; BEGIN
  BEGIN
    UPDATE service SET is_active = true WHERE id = svc;
    RAISE EXCEPTION 'FAIL: incomplete service activated';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 16a: incomplete service stays a draft';
  END;
  INSERT INTO service_price (service_id, price_kop, valid_from) VALUES (svc, 100, current_date - 10), (svc, 200, current_date + 10);
  UPDATE service_price SET price_kop = 250 WHERE service_id = svc AND valid_from = current_date + 10;
  DELETE FROM service_price WHERE service_id = svc AND valid_from = current_date + 10;
  RAISE NOTICE 'OK 16b: scheduled price can be corrected and cancelled';
  BEGIN
    UPDATE service_price SET price_kop = 1 WHERE service_id = svc;
    RAISE EXCEPTION 'FAIL: price history rewritten';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 16c: price history is immutable';
  END;
  BEGIN
    DELETE FROM service_price WHERE service_id = svc;
    RAISE EXCEPTION 'FAIL: price in force deleted';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 16d: price in force cannot be deleted';
  END;
END $$;

-- 17. РАС-05, РАС-06, РАС-09: отметки визита согласованы со статусом, визиты и лист ожидания не удаляются
DO $$
DECLARE
  c uuid := '00000000-0000-0000-0000-0000000000c1';
  p1 uuid := '00000000-0000-0000-0000-0000000000e1';
  v uuid;
  w uuid;
  u uuid;
  sp uuid := (SELECT id FROM specialty LIMIT 1);
BEGIN
  INSERT INTO appointment (clinic_id, patient_id, doctor_id, room_id, period) VALUES
    (c, p1, '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '[2027-02-20 10:00+03, 2027-02-20 11:00+03)')
    RETURNING id INTO v;
  BEGIN
    UPDATE appointment SET status = 'cancelled', cancelled_at = now() WHERE id = v;
    RAISE EXCEPTION 'FAIL: cancelled without a reason';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 17a: cancellation needs a reason'; END;
  BEGIN
    UPDATE appointment SET status = 'confirmed' WHERE id = v;
    RAISE EXCEPTION 'FAIL: confirmed without a time';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 17b: confirmation keeps its time'; END;
  BEGIN
    DELETE FROM appointment WHERE id = v;
    RAISE EXCEPTION 'FAIL: appointment deleted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'FAIL%' THEN RAISE; END IF;
    RAISE NOTICE 'OK 17c: appointment cannot be deleted';
  END;
  INSERT INTO app_user (employee_id, login, password_hash) VALUES ('00000000-0000-0000-0000-0000000000d1', 'inv17', 'x') RETURNING id INTO u;
  INSERT INTO waitlist_entry (clinic_id, patient_id, specialty_id, period_from, period_to, created_by) VALUES (c, p1, sp, '2027-02-08', '2027-02-15', u) RETURNING id INTO w;
  BEGIN
    UPDATE waitlist_entry SET status = 'removed', removed_by = u, removed_at = now() WHERE id = w;
    RAISE EXCEPTION 'FAIL: removed from the waitlist without a reason';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 17d: removal needs a reason'; END;
  BEGIN
    UPDATE waitlist_entry SET status = 'booked' WHERE id = w;
    RAISE EXCEPTION 'FAIL: booked without an appointment';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'OK 17e: booked entry points to its appointment'; END;
  BEGIN
    DELETE FROM waitlist_entry WHERE id = w;
    RAISE EXCEPTION 'FAIL: waitlist entry deleted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'FAIL%' THEN RAISE; END IF;
    RAISE NOTICE 'OK 17f: waitlist entry cannot be deleted';
  END;
  BEGIN
    UPDATE booking_script SET text = 'x';
    RAISE EXCEPTION 'FAIL: script rewritten';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'FAIL%' THEN RAISE; END IF;
    RAISE NOTICE 'OK 17g: script versions are immutable';
  END;
END $$;

ROLLBACK;
