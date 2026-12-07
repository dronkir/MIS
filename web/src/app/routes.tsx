import type { ReactNode } from 'react';
import { createBrowserRouter, Navigate } from 'react-router';
import type { Permission } from '../domain/types';
import { ArrivalPage } from '../features/arrival/ArrivalPage';
import { BookingPage } from '../features/booking/BookingPage';
import { DoctorDayPage } from '../features/doctor-day/DoctorDayPage';
import { Forbidden, NotFound, PlaceholderPage } from '../features/misc/StubPages';
import { RecallsPage } from '../features/misc/RecallsPage';
import { PatientCardPage } from '../features/patients/PatientCardPage';
import { PatientsPage } from '../features/patients/PatientsPage';
import { CashboxPage } from '../features/payment/CashboxPage';
import { PaymentPage } from '../features/payment/PaymentPage';
import { PlanPage } from '../features/plan/PlanPage';
import { RemindersPage } from '../features/reminders/RemindersPage';
import { SchedulePage } from '../features/schedule/SchedulePage';
import { VisitPage } from '../features/visit/VisitPage';
import { AppShell } from './AppShell';
import { useSession } from './session';

/** Клиент прячет недоступные экраны; сервер всё равно проверяет право на каждом запросе. */
function Guard({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { can } = useSession();
  return can(permission) ? children : <Forbidden />;
}

function Home() {
  const { can } = useSession();
  return <Navigate to={can('doctor.day') ? '/my-day' : '/schedule'} replace />;
}

const g = (permission: Permission, el: ReactNode) => <Guard permission={permission}>{el}</Guard>;

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      { index: true, element: <Home /> },
      { path: 'schedule', element: g('schedule.view', <SchedulePage />) },
      { path: 'booking', element: g('appointment.create', <BookingPage />) },
      { path: 'arrival/:appointmentId', element: g('appointment.manage', <ArrivalPage />) },
      { path: 'patients', element: g('patient.view', <PatientsPage />) },
      { path: 'patients/:patientId', element: g('patient.view', <PatientCardPage />) },
      { path: 'my-day', element: g('doctor.day', <DoctorDayPage />) },
      { path: 'visits/:appointmentId', element: g('patient.medical.view', <VisitPage />) },
      { path: 'plans/:planId', element: g('plan.view', <PlanPage />) },
      { path: 'cashbox', element: g('payment.create', <CashboxPage />) },
      { path: 'payment/:appointmentId', element: g('payment.create', <PaymentPage />) },
      { path: 'recalls', element: g('appointment.manage', <RecallsPage />) },
      { path: 'settings/reminders', element: g('settings.notifications', <RemindersPage />) },
      {
        path: 'reports',
        element: <PlaceholderPage title="Отчёты" text="Отчёты ОТЧ-01…06 — следующий раунд дизайна (см. «Следующий раунд» на холсте макетов)." />,
      },
      {
        path: 'templates',
        element: <PlaceholderPage title="Мои шаблоны" text="Редактор шаблонов дневника (ДНВ-02) — следующий раунд дизайна. Сейчас шаблоны вставляются из меню «Мои шаблоны» на экране приёма." />,
      },
      { path: '*', element: <NotFound /> },
    ],
  },
]);
