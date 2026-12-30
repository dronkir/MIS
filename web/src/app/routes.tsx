import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, createMemoryRouter, Navigate, type RouteObject } from 'react-router';
import type { Permission } from '../domain/types';
import { Forbidden, NotFound, PlaceholderPage } from '../features/misc/StubPages';
import { DATA_SOURCE } from '../data/api';
import { Loading } from '../ui';
import { AppShell } from './AppShell';
import { installChunkReloadHandler, takePathBeforeReload } from './chunkReload';
import { RouteError } from './RouteError';
import { useSession } from './session';

// TL-3: экраны грузятся по требованию, чтобы стартовый бандл не тянул весь клиент.
const ArrivalPage = lazy(() => import('../features/arrival/ArrivalPage').then((m) => ({ default: m.ArrivalPage })));
const BoardPage = lazy(() => import('../features/board/BoardPage').then((m) => ({ default: m.BoardPage })));
const KioskPage = lazy(() => import('../features/kiosk/KioskPage').then((m) => ({ default: m.KioskPage })));
const CabinetPage = lazy(() => import('../features/cabinet/CabinetPage').then((m) => ({ default: m.CabinetPage })));
const AppPage = lazy(() => import('../features/app/AppPage').then((m) => ({ default: m.AppPage })));
const BookingPage = lazy(() => import('../features/booking/BookingPage').then((m) => ({ default: m.BookingPage })));
const BookingWizard = lazy(() => import('../features/booking/BookingWizard').then((m) => ({ default: m.BookingWizard })));
const DevicePage = lazy(() => import('../features/devices/DevicePage').then((m) => ({ default: m.DevicePage })));
const DevicesPage = lazy(() => import('../features/devices/DevicesPage').then((m) => ({ default: m.DevicesPage })));
const DoctorDayPage = lazy(() => import('../features/doctor-day/DoctorDayPage').then((m) => ({ default: m.DoctorDayPage })));
const RecallsPage = lazy(() => import('../features/misc/RecallsPage').then((m) => ({ default: m.RecallsPage })));
const PatientCardPage = lazy(() => import('../features/patients/PatientCardPage').then((m) => ({ default: m.PatientCardPage })));
const PatientsPage = lazy(() => import('../features/patients/PatientsPage').then((m) => ({ default: m.PatientsPage })));
const CashboxPage = lazy(() => import('../features/payment/CashboxPage').then((m) => ({ default: m.CashboxPage })));
const FinancePage = lazy(() => import('../features/finance/FinancePage').then((m) => ({ default: m.FinancePage })));
const MaterialsPage = lazy(() => import('../features/materials/MaterialsPage').then((m) => ({ default: m.MaterialsPage })));
const StaffPage = lazy(() => import('../features/staff/StaffPage').then((m) => ({ default: m.StaffPage })));
const PayrollPage = lazy(() => import('../features/payroll/PayrollPage').then((m) => ({ default: m.PayrollPage })));
const RosterPage = lazy(() => import('../features/roster/RosterPage').then((m) => ({ default: m.RosterPage })));
const PaymentPage = lazy(() => import('../features/payment/PaymentPage').then((m) => ({ default: m.PaymentPage })));
const PricelistPage = lazy(() => import('../features/pricelist/PricelistPage').then((m) => ({ default: m.PricelistPage })));
const PlanPage = lazy(() => import('../features/plan/PlanPage').then((m) => ({ default: m.PlanPage })));
const SignedEstimatePage = lazy(() => import('../features/plan/SignedEstimatePage').then((m) => ({ default: m.SignedEstimatePage })));
const RemindersPage = lazy(() => import('../features/reminders/RemindersPage').then((m) => ({ default: m.RemindersPage })));
const ReportsPage = lazy(() => import('../features/reports/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const SchedulePage = lazy(() => import('../features/schedule/SchedulePage').then((m) => ({ default: m.SchedulePage })));
const WaitlistPage = lazy(() => import('../features/waitlist/WaitlistPage').then((m) => ({ default: m.WaitlistPage })));
const VisitPage = lazy(() => import('../features/visit/VisitPage').then((m) => ({ default: m.VisitPage })));

/** Клиент прячет недоступные экраны; сервер всё равно проверяет право на каждом запросе. */
function Guard({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { can } = useSession();
  return can(permission) ? children : <Forbidden />;
}

/** Оператор КЦ записывает по телефону пошагово. У тех, кто встречает пациентов в клинике, остаётся форма на одном экране. */
function Booking() {
  const { can } = useSession();
  return can('appointment.arrive') ? <BookingPage /> : <BookingWizard />;
}

function Home() {
  const { can } = useSession();
  return <Navigate to={can('doctor.day') ? '/my-day' : can('schedule.view') ? '/schedule' : can('materials.manage') ? '/materials' : '/payroll'} replace />;
}

const g = (permission: Permission, el: ReactNode) => <Guard permission={permission}>{el}</Guard>;

const routes: RouteObject[] = [
  // Табло для пациентов: без меню и рабочих данных, поэтому вне каркаса.
  { path: 'board', element: g('appointment.arrive', <Suspense fallback={<Loading />}><BoardPage /></Suspense>), errorElement: <RouteError /> },
  // Экран телевизора. На сервере он открывается раньше входа сотрудника (main.tsx), здесь — для демо.
  { path: 'device', element: <Suspense fallback={<Loading />}><DevicePage /></Suspense>, errorElement: <RouteError /> },
  // Киоск: пока демо, вход для устройства появится вместе с сервером.
  ...(DATA_SOURCE === 'demo' ? [{ path: 'kiosk', element: g('appointment.arrive', <Suspense fallback={<Loading />}><KioskPage /></Suspense>), errorElement: <RouteError /> }] : []),
  // Приложение пациента собирается отдельно (mobile/). На стенде оно показано в рамке телефона.
  ...(DATA_SOURCE === 'demo' ? [{ path: 'app', element: <Suspense fallback={<Loading />}><AppPage /></Suspense>, errorElement: <RouteError /> }] : []),
  // Кабинет пациента живёт на сайте клиники отдельной сборкой. Здесь он только в демо, чтобы проверить связь с расписанием.
  ...(DATA_SOURCE === 'demo' ? [{ path: 'cabinet', element: <Suspense fallback={<Loading />}><CabinetPage /></Suspense>, errorElement: <RouteError /> }] : []),
  {
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Home /> },
      { path: 'schedule', element: g('schedule.view', <SchedulePage />) },
      { path: 'booking', element: g('appointment.create', <Booking />) },
      { path: 'arrival/:appointmentId', element: g('appointment.arrive', <ArrivalPage />) },
      { path: 'patients', element: g('patient.view', <PatientsPage />) },
      { path: 'patients/:patientId', element: g('patient.view', <PatientCardPage />) },
      { path: 'my-day', element: g('doctor.day', <DoctorDayPage />) },
      { path: 'visits/:appointmentId', element: g('patient.medical.view', <VisitPage />) },
      { path: 'plans/:planId', element: g('plan.view', <PlanPage />) },
      { path: 'plans/:planId/signed/:revision', element: g('plan.view', <SignedEstimatePage />) },
      { path: 'cashbox', element: g('payment.create', <CashboxPage />) },
      { path: 'payment/:appointmentId', element: g('payment.create', <PaymentPage />) },
      { path: 'finance/:tab?', element: g('finance.manage', <FinancePage />) },
      { path: 'materials/:tab?/:docId?', element: g('materials.manage', <MaterialsPage />) },
      { path: 'staff/:tab?', element: g('staff.manage', <StaffPage />) },
      { path: 'payroll/:tab?', element: g('payroll.view', <PayrollPage />) },
      { path: 'pricelist/:tab?', element: g('appointment.create', <PricelistPage />) },
      { path: 'roster/:month?', element: g('roster.edit', <RosterPage />) },
      { path: 'waitlist', element: g('appointment.create', <WaitlistPage />) },
      { path: 'recalls', element: g('appointment.manage', <RecallsPage />) },
      { path: 'settings/devices', element: g('staff.manage', <DevicesPage />) },
      { path: 'settings/reminders', element: g('settings.notifications', <RemindersPage />) },
      { path: 'reports/:name?', element: g('report.view', <ReportsPage />) },
      {
        path: 'templates',
        element: <PlaceholderPage title="Мои шаблоны" text="Редактор шаблонов дневника готовим. Сейчас шаблоны вставляются из меню «Мои шаблоны» на экране приёма." />,
      },
      { path: '*', element: <NotFound /> },
    ],
  },
];

/** Ошибка экрана показывается внутри каркаса: меню остаётся, можно уйти на другой экран. */
function withScreenErrors(list: RouteObject[]): RouteObject[] {
  return list.map((r) => (r.element && r.children ? { ...r, children: r.children.map((c) => ({ errorElement: <RouteError />, ...c }) as RouteObject) } : r));
}

/**
 * Демо-стенд публикуется как статическая страница в песочнице без адресной строки:
 * там маршрутизация в памяти (VITE_ROUTER=memory). В бою — обычные URL.
 */
export const router =
  import.meta.env.VITE_ROUTER === 'memory'
    ? createMemoryRouter(withScreenErrors(routes), { initialEntries: [takePathBeforeReload() ?? '/'] })
    : createBrowserRouter(withScreenErrors(routes));

installChunkReloadHandler(() => router.state.location.pathname);
