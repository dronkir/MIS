import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { router } from './app/routes';
import { SessionProvider } from './app/session';
import { DATA_SOURCE } from './data/api';
import { isLost } from './data/connection';
import './styles/tokens.css';
import './styles/base.css';
import { DEVICE_PATH } from './domain/device';
import { Loading, ToastProvider } from './ui';

const DevicePage = lazy(() => import('./features/devices/DevicePage').then((m) => ({ default: m.DevicePage })));
/** Телевизор в холле работает без сотрудника, поэтому экран входа ему не нужен. */
const isDevice = DATA_SOURCE === 'api' && window.location.pathname === DEVICE_PATH;

const queryClient = new QueryClient({
  defaultOptions: {
    // Повтор нужен только при обрыве связи: отказ сервера («нет прав», «не подключён») он не исправит.
    queries: { retry: (count, e) => count < 1 && isLost(e), refetchOnWindowFocus: true, networkMode: 'always' },
    // Без этого операция, начатая без сети, молча ждала бы её и выполнилась позже сама: для записи и оплаты это недопустимо.
    mutations: { networkMode: 'always' },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {isDevice ? (
        <Suspense fallback={<Loading />}>
          <DevicePage />
        </Suspense>
      ) : (
        <SessionProvider>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </SessionProvider>
      )}
    </QueryClientProvider>
  </StrictMode>,
);
