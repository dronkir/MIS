import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../../app/session';
import { api } from '../../data/api';
import { BookingPage } from './BookingPage';

const open = (query = '') =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/booking${query}`]}>
          <BookingPage />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
const pickService = async (text: string) => {
  const input = await screen.findByRole('combobox', { name: /^Услуга из/ }, { timeout: 5000 });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Запись администратором', () => {
  it('время и кабинет не подставлены, без них запись не уходит', async () => {
    const create = vi.spyOn(api, 'createAppointment');
    open('?patient=p-ershov');
    await pickService('кариес');
    expect(screen.getByLabelText<HTMLSelectElement>('Время').value).toBe('');
    expect(screen.getByLabelText<HTMLSelectElement>('Кабинет').value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Записать (Enter)' }));
    expect(await screen.findByText('Выберите время и кабинет.')).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it('врач другой специализации: предупреждает, предлагает время и записывает только с отметкой', async () => {
    const create = vi.spyOn(api, 'createAppointment').mockReturnValue(new Promise(() => {}));
    open(`?patient=p-ershov&room=r2&start=${encodeURIComponent('2027-02-09T10:00:00+03:00')}`);
    await pickService('кариес');
    const agree = await screen.findByRole('checkbox', { name: /Всё равно записать/ }, { timeout: 5000 });
    expect(await screen.findByText('Ближайшее подходящее время:', {}, { timeout: 5000 })).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'Записать (Enter)' });
    fireEvent.click(submit);
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(agree);
    fireEvent.click(submit);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });

  it('длительность подставляется из услуги; предложены только более короткие', async () => {
    open('?patient=p-ershov');
    await pickService('кариес');
    const names = () => screen.getAllByRole('radio').map((x) => x.closest('label')!.textContent);
    expect(screen.getByRole('radio', { name: '60 мин' })).toBeChecked();
    expect(names()).not.toContain('90 мин');
    fireEvent.click(screen.getByRole('radio', { name: 'Другая, короче' }));
    fireEvent.change(screen.getByLabelText('Минут'), { target: { value: '75' } });
    expect(screen.getByText(/^Не дольше 60 мин/)).toBeInTheDocument();
  });
});
