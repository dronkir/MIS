-- Решение 29.12.2026: у записи листа ожидания одна дата вместо периода.
-- Прежний конец периода остаётся в старых строках, новые его не заполняют.
ALTER TABLE waitlist_entry RENAME COLUMN period_from TO wanted_on;
ALTER TABLE waitlist_entry ALTER COLUMN period_to DROP NOT NULL;
COMMENT ON COLUMN waitlist_entry.wanted_on IS 'День, на который нужна запись';
COMMENT ON COLUMN waitlist_entry.period_to IS 'Не используется с 29.12.2026: конец периода у старых записей';

-- Решение 29.12.2026: доступ оператора КЦ к пациенту как у управляющей.
-- Приход, оплата, возврат и медицинские сведения оператору по-прежнему закрыты.
INSERT INTO role_permission (role_id, permission)
SELECT r.id, p FROM role r, unnest(ARRAY['patient.card.view', 'patient.edit', 'plan.view']) AS p WHERE r.code = 'operator'
ON CONFLICT DO NOTHING;
