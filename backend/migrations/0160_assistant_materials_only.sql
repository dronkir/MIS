-- Решение 30.12.2026: ассистент ведёт только материалы и видит закупочные цены.
-- Приёмы, пациенты, касса и график у него закрыты: приход, документы и наличные ведёт врач, график — управляющая.
DELETE FROM role_permission p
USING role r
WHERE r.id = p.role_id
  AND r.code = 'assistant'
  AND p.permission NOT IN ('materials.manage', 'materials.cost.view', 'report.view');

INSERT INTO role_permission (role_id, permission)
SELECT id, 'materials.cost.view' FROM role WHERE code = 'assistant'
ON CONFLICT DO NOTHING;

-- Согласования заказов больше нет: те, что его ждали, сразу ждут поставку.
UPDATE material_order SET status = 'approved', decided_by = created_by, decided_at = now() WHERE status = 'review';
