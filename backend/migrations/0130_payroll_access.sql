-- Право раздела «Зарплата»: схемы оплаты и расчёт за месяц видит только управляющая.
-- Таблицы раздела появятся вместе с сервером, когда логику утвердят на вёрстке.
INSERT INTO role_permission (role_id, permission)
SELECT id, 'payroll.manage' FROM role WHERE code = 'manager'
ON CONFLICT DO NOTHING;
