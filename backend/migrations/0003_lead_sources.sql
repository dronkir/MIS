-- Источники записи (решение клиники 21.12.2026): добавлено «Мобильное приложение», «Мессенджер» убран.
--
-- Справочник заполняется здесь, чтобы у веба и бэкенда был один список кодов.
-- «Мессенджер» не удаляется, а выключается: на него могут ссылаться patient.source_id
-- и appointment.source_id, история и отчёты по старым записям должны сохраниться.
-- Требование к API: в форме записи показывать и принимать только источники с is_active = true.

INSERT INTO lead_source (code, name, is_active) VALUES
    ('call',    'Звонок',               true),
    ('site',    'Сайт',                 true),
    ('mobile',  'Мобильное приложение', true),
    ('walk_in', 'Лично',                true)
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, is_active = true;

UPDATE lead_source SET is_active = false WHERE code = 'messenger';
