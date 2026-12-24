import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { router } from './app/routes';
import { SessionProvider } from './app/session';
import { ApiError } from './data/contract';
import './styles/tokens.css';
import './styles/base.css';
import { ToastProvider } from './ui';

const queryClient = new QueryClient({
  defaultOptions: {
    // Повтор нужен только при обрыве связи: отказ сервера («нет прав», «не подключён») он не исправит.
    queries: { retry: (count, e) => count < 1 && !(e instanceof ApiError && e.code !== 'OFFLINE'), refetchOnWindowFocus: true },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </SessionProvider>
    </QueryClientProvider>
  </StrictMode>,
);
