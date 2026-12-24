import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionProvider } from '../../app/session';
import { WaitlistPage } from './WaitlistPage';

const open = (query = '') =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/waitlist${query}`]}>
          <WaitlistPage />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
const surnames = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((r) => r.querySelector('a')!.textContent!.split(' ')[0]);

afterEach(cleanup);

describe('Лист ожидания: сортировка', () => {
  it('по умолчанию по дате; тема, специализация и врач — по алфавиту, внутри группы по дате', async () => {
    open();
    expect(await screen.findByLabelText('По дате', {}, { timeout: 5000 })).toBeChecked();
    expect(surnames()).toEqual(['Орлов', 'Павлов', 'Борисов', 'Ершов', 'Егорова', 'Крылова']);

    // Егорова без темы — в конце.
    fireEvent.click(screen.getByLabelText('По теме (жалобе)'));
    expect(surnames()).toEqual(['Борисов', 'Ершов', 'Орлов', 'Крылова', 'Павлов', 'Егорова']);

    // ортопед, терапевт, хирург
    fireEvent.click(screen.getByLabelText('По специализации'));
    expect(surnames()).toEqual(['Егорова', 'Борисов', 'Ершов', 'Орлов', 'Павлов', 'Крылова']);

    // Белов, Жукова, Новиков, Орлова, затем «Любой врач»
    fireEvent.click(screen.getByLabelText('По врачу'));
    expect(surnames()).toEqual(['Егорова', 'Крылова', 'Орлов', 'Борисов', 'Павлов', 'Ершов']);
  });

  it('берёт сортировку из адреса, неизвестное значение — по дате', async () => {
    open('?sort=doctor');
    expect(await screen.findByLabelText('По врачу', {}, { timeout: 5000 })).toBeChecked();
    cleanup();
    open('?sort=urgency');
    expect(await screen.findByLabelText('По дате', {}, { timeout: 5000 })).toBeChecked();
  });
});
