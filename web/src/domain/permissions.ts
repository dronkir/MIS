import type { Permission, RoleCode } from './types';

/**
 * Матрица прав по ролям для демо-режима. В бою права приходят из `/auth/me`
 * (role_permission), клиент только прячет недоступное — проверка остаётся на сервере.
 */
export const ROLE_PERMISSIONS: Record<RoleCode, Permission[]> = {
  admin: [
    'schedule.view',
    'appointment.create',
    'appointment.manage',
    'patient.view',
    'patient.edit',
    'plan.view',
    'payment.create',
    'report.view',
  ],
  doctor: [
    'schedule.view',
    'doctor.day',
    'appointment.start',
    'patient.view',
    'patient.medical.view',
    'consent.ids.sign',
    'encounter.edit',
    'plan.view',
    'plan.edit',
    'health_form.edit',
    'report.view',
    'report.own.view',
  ],
  // Решение владельца 22.12: в расписании, приёме и карточке ассистент ничего не меняет — только смотрит. Начать приём, план, формулу,
  // ИДС, анкету и дневник ведёт врач.
  // Решение 23.12: в разделе «Материалы» ассистент работает (заказы, приёмка, перемещения), но без закупочных цен.
  assistant: ['schedule.view', 'doctor.day', 'patient.view', 'patient.medical.view', 'plan.view', 'materials.manage', 'report.view'],
  manager: [
    'schedule.view',
    'appointment.create',
    'appointment.manage',
    'patient.view',
    'patient.edit',
    'plan.view',
    'payment.create',
    'refund.create',
    'discount.approve',
    'settings.notifications',
    'finance.manage',
    'materials.manage',
    'materials.cost.view',
    'report.view',
    'report.clinic.view',
    'staff.manage',
    'roster.manage',
  ],
};

export const ROLE_LABEL: Record<RoleCode, string> = {
  admin: 'Администратор',
  doctor: 'Врач',
  assistant: 'Ассистент',
  manager: 'Управляющий',
};
