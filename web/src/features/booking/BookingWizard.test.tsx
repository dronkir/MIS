import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import { SessionProvider } from '../../app/session';
import { BookingWizard } from './BookingWizard';

const open = (query: string) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/booking${query}`]}>
          <BookingWizard />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
const doctor = () => screen.findByLabelText<HTMLSelectElement>('Врач', {}, { timeout: 5000 });
const service = () => screen.getByLabelText<HTMLSelectElement>('Услуга *');
const names = (el: HTMLSelectElement) => [...el.options].map((o) => o.textContent!);

afterEach(cleanup);

it('выбор врача оставляет только его услуги, выбор услуги — только её врачей', async () => {
  open('?patient=p-ershov');
  const all = names(await doctor()).length;
  expect(all).toBe(5);
  fireEvent.change(await doctor(), { target: { value: 'd-zhukova' } });
  expect(names(service()).some((x) => x.startsWith('Установка имплантата'))).toBe(false);
  expect(names(service()).some((x) => x.startsWith('Удаление одного зуба'))).toBe(true);
  fireEvent.change(await doctor(), { target: { value: '' } });
  fireEvent.change(service(), { target: { value: 'k-18' } });
  expect(names(await doctor())).toEqual(['Любой, кто оказывает услугу', 'Новиков Д. Р., хирург']);
});

it('клик по времени в расписании сразу подставляет врача этой смены', async () => {
  open(`?patient=p-ershov&room=r2&start=${encodeURIComponent('2027-02-24T10:00:00+03:00')}`);
  await doctor();
  await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Врач').value).toBe('d-zhukova'), { timeout: 5000 });
});
