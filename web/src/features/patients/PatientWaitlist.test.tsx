import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionProvider } from '../../app/session';
import { PatientCardPage } from './PatientCardPage';

const open = (id: string, tab: string) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/patients/${id}?tab=${tab}`]}>
          <Routes>
            <Route path="/patients/:patientId" element={<PatientCardPage />} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
afterEach(cleanup);

describe('Карточка пациента: лист ожидания и каналы связи', () => {
  it('видна история; новая задача вносится без поиска пациента и сразу появляется', async () => {
    open('p-smirnova', 'waitlist');
    expect(await screen.findByText('Записался сам', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText('Пациента нет в листе ожидания.')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Добавить в лист ожидания' })[0]);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByLabelText(/Пациент: часть ФИО/)).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Добавить' }));
    expect(dialog.getByText('Укажите тип задачи.')).toBeInTheDocument();
    const set = (label: string, value: string) => fireEvent.change(dialog.getByLabelText(label), { target: { value } });
    set('Тип задачи *', 'Продолжение лечения');
    set('Специализация *', 'терапевт');
    set('Дата *', '2027-02-15');
    set('Комментарий', 'Только утром');
    fireEvent.click(dialog.getByRole('button', { name: 'Добавить' }));
    const table = await screen.findByRole('table', { name: 'Открытые задачи пациента' });
    await waitFor(() => expect(within(table).getByText('Только утром')).toBeInTheDocument());
  });

  it('отказ от напоминаний и отсутствие согласия различаются', async () => {
    open('p-medvedeva', 'data');
    expect(await screen.findByText('Пациент отказался', {}, { timeout: 5000 })).toBeInTheDocument();
    cleanup();
    open('p-lebedev', 'data');
    expect(await screen.findByText('Согласия нет, не отправляем', {}, { timeout: 5000 })).toBeInTheDocument();
  });
});
