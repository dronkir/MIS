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
  ],
  // Решение владельца 22.12: ассистент ничего не меняет — только смотрит. Начать приём, план, формулу,
  // ИДС, анкету и дневник ведёт врач.
  assistant: ['schedule.view', 'doctor.day', 'patient.view', 'patient.medical.view', 'plan.view'],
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
  ],
};

export const ROLE_LABEL: Record<RoleCode, string> = {
  admin: 'Администратор',
  doctor: 'Врач',
  assistant: 'Ассистент',
  manager: 'Управляющий',
};
