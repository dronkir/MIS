import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { SessionProvider } from '../../app/session';
import { RecallsPage } from './RecallsPage';

it('просьба отменить завтрашний визит видна сегодня и решается отсюда', async () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter>
          <RecallsPage />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
  const table = await screen.findByRole('table', { name: /попросили отменить визит/ }, { timeout: 5000 });
  const row = within(table).getByRole('row', { name: /Григорьев/ });
  expect(row).toHaveTextContent('18:00');
  fireEvent.click(within(row).getByRole('button', { name: 'Пациент придёт' }));
  await waitFor(() => expect(screen.queryByRole('row', { name: /Григорьев/ })).not.toBeInTheDocument(), { timeout: 5000 });
});
