/** Права, которые проверяет код. Какие роли их имеют, хранит role_permission (раздел 2 ТЗ). */
export const PERMISSIONS = [
  'schedule.view',
  'appointment.create',
  'appointment.manage',
  'appointment.arrive',
  'appointment.start',
  'patient.view',
  'patient.card.view',
  'patient.edit',
  'patient.medical.view',
  'health_form.edit',
  'consent.ids.sign',
  'encounter.edit',
  'plan.view',
  'plan.edit',
  'payment.create',
  'refund.create',
  'discount.approve',
  'settings.notifications',
  'doctor.day',
  'finance.manage',
  'materials.manage',
  'materials.cost.view',
  'report.view',
  'report.own.view',
  'report.clinic.view',
  'staff.manage',
  'payroll.manage',
  'roster.edit',
  'roster.manage',
  'pricelist.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = ['admin', 'operator', 'doctor', 'assistant', 'manager'] as const;
export type RoleCode = (typeof ROLES)[number];
