import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionProvider } from '../../app/session';
import { SchedulePage } from './SchedulePage';

const open = (query: string) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/schedule?${query}`]}>
          <SchedulePage />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
const visits = () => screen.queryAllByRole('listitem').length;

afterEach(cleanup);

describe('Неделя: выбор врача', () => {
  it('по умолчанию показывает всех врачей, и сумма по врачам равна «Все врачи»', async () => {
    open('view=week');
    await screen.findByRole('region', { name: 'Неделя по всем врачам' }, { timeout: 5000 });
    const select = screen.getByLabelText<HTMLSelectElement>('Врач');
    expect(select.value).toBe('all');
    const total = visits();
    expect(total).toBeGreaterThan(0);

    let sum = 0;
    for (const id of [...select.options].map((o) => o.value).filter((v) => v !== 'all')) {
      fireEvent.change(select, { target: { value: id } });
      await screen.findByRole('region', { name: /^Неделя врача/ });
      sum += visits();
    }
    expect(sum).toBe(total);

    fireEvent.change(select, { target: { value: 'all' } });
    await screen.findByRole('region', { name: 'Неделя по всем врачам' });
    expect(visits()).toBe(total);
  });

  it('специализация сужает «Все» до своих врачей', async () => {
    open('view=week&spec=хирург');
    await screen.findByRole('region', { name: 'Неделя, специализация: хирург' }, { timeout: 5000 });
    expect(screen.getAllByText('Жукова').length).toBeGreaterThan(0);
    expect(screen.queryByText('Орлова')).toBeNull();
  });

  it('неделя без утверждённых смен объясняет причину, а не ссылается на фильтр', async () => {
    open('view=week&date=2027-01-11');
    expect(await screen.findByText(/смен нет ни у одного врача/, {}, { timeout: 5000 })).toBeInTheDocument();
  });
});
