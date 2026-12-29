-- Решение 29.12: расчёт зарплаты проверяют управляющий, бухгалтер и руководитель.
-- Две новые роли входа. В штате это «другая должность», поэтому employee.position не меняется.
INSERT INTO role (code, name, is_system) VALUES
    ('accountant', 'Бухгалтер',    true),
    ('owner',      'Руководитель', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permission (role_id, permission)
SELECT r.id, p.permission
  FROM (VALUES
    ('manager',    'payroll.view'),
    ('accountant', 'payroll.view'),
    ('accountant', 'payroll.check'),
    ('owner',      'payroll.view'),
    ('owner',      'payroll.approve')
  ) AS p(code, permission)
  JOIN role r ON r.code = p.code
ON CONFLICT DO NOTHING;
