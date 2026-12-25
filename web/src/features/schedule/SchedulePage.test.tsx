import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

describe('Подтверждение записи', () => {
  it('врач видит статус, но подтвердить не может', async () => {
    sessionStorage.setItem('minimis.demo.role', 'doctor');
    open('');
    fireEvent.click(await screen.findByRole('button', { name: /Волкова/ }, { timeout: 5000 }));
    await screen.findByLabelText('Выбранный визит');
    expect(screen.queryByRole('button', { name: /^(Подтвердить|Пациент придёт|Снять подтверждение)/ })).toBeNull();
    sessionStorage.clear();
  });

  it('список обзвона идёт по времени, подтверждённый уходит из списка, следующий занимает место', async () => {
    open('');
    const listed = () => screen.getAllByRole('button', { name: /^Подтвердил: / }).map((b) => b.getAttribute('aria-label')!.slice(-5));
    const first = await screen.findByRole('button', { name: /^Подтвердил: Попова/ }, { timeout: 5000 });
    expect(listed()).toEqual([...listed()].sort());
    expect(listed()).toHaveLength(3);
    fireEvent.click(first);
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Подтвердил: Попова/ })).toBeNull());
    expect(listed()).toHaveLength(3);
  });
});
