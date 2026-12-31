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
    'appointment.arrive',
    'patient.view',
    'patient.contacts.view',
    'patient.card.view',
    'patient.edit',
    'plan.view',
    'payment.create',
    'report.view',
  ],
  // Решение 24.12: оператор КЦ записывает, создаёт пациента, смотрит его данные, отменяет и переносит визиты.
  // Решение 29.12: доступ к пациенту как у управляющей — полная карточка, правка данных, планы лечения.
  // Приход, деньги и медицинские сведения оператору по-прежнему закрыты.
  operator: ['schedule.view', 'appointment.create', 'appointment.manage', 'patient.view', 'patient.contacts.view', 'patient.card.view', 'patient.edit', 'plan.view'],
  // Решение 30.12: телефон, почту и адрес пациента врач не видит, ФИО, возраст и анкета остаются.
  // Решение 29.12: администраторов в клинике не будет. Приход и документы пациента оформляет врач.
  doctor: [
    'schedule.view',
    'doctor.day',
    'appointment.arrive',
    'appointment.start',
    'patient.view',
    'patient.card.view',
    'patient.edit',
    'patient.medical.view',
    'consent.ids.sign',
    'encounter.edit',
    'plan.view',
    'plan.edit',
    'health_form.edit',
    // Решение 30.12: врач принимает оплату прямо в приёме, в том числе наличные, и ведёт смену своей кассы.
    'payment.create',
    'report.view',
    'report.own.view',
  ],
  // Решение 30.12: ассистент ведёт только материалы, с закупочными ценами. Приёмы, пациенты, касса и график у него закрыты:
  // приход, документы и наличные ведёт врач, график — управляющая. Сверка цен для оплаты остаётся у управляющей.
  assistant: ['materials.manage', 'materials.cost.view', 'report.view'],
  manager: [
    'schedule.view',
    'appointment.create',
    'appointment.manage',
    'appointment.arrive',
    'patient.view',
    'patient.contacts.view',
    'patient.card.view',
    'patient.edit',
    'plan.view',
    // Решение 30.12: план ушедшего или заболевшего врача передаёт другому врачу управляющая.
    'plan.transfer',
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
    'payroll.view',
    'payroll.manage',
    'roster.edit',
    'roster.manage',
    'pricelist.manage',
  ],
  // Решение 29.12: зарплату проверяют управляющий, бухгалтер и руководитель. Остальные разделы этим двум ролям пока не открыты.
  accountant: ['payroll.view', 'payroll.check'],
  owner: ['payroll.view', 'payroll.approve'],
};

export const ROLE_LABEL: Record<RoleCode, string> = {
  admin: 'Администратор',
  operator: 'Оператор КЦ',
  doctor: 'Врач',
  assistant: 'Ассистент',
  manager: 'Управляющий',
  accountant: 'Бухгалтер',
  owner: 'Руководитель',
};
