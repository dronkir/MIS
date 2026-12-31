import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    expect(surnames()).toEqual(['Орлов', 'Павлов', 'Борисов', 'Ершов', 'Крылова', 'Егорова']);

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

const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('Лист ожидания: фильтры', () => {
  it('врач — вместе с «любым» его специализации; фильтры складываются и сбрасываются', async () => {
    open();
    await screen.findByLabelText('Врач', {}, { timeout: 5000 });
    set('Врач', 'd-novikov');
    expect(surnames()).toEqual(['Орлов', 'Павлов']);
    set('Период с', '2027-02-09');
    expect(screen.getByRole('status')).toHaveTextContent('Показано 0 из 6');
    set('Период с', '');

    // Другая специализация снимает врача, иначе список всегда пустой.
    set('Специализация', 'терапевт');
    expect(screen.getByLabelText<HTMLSelectElement>('Врач').value).toBe('');
    expect(surnames()).toEqual(['Борисов', 'Ершов']);

    fireEvent.click(screen.getByText('Сбросить фильтры'));
    expect(surnames()).toHaveLength(6);
    set('Врач', 'any');
    expect(surnames()).toEqual(['Павлов', 'Ершов']);
  });

  it('период отбирает по дате задачи, границы входят; одной границы достаточно', async () => {
    open();
    await screen.findByLabelText('Период с', {}, { timeout: 5000 });
    set('Период с', '2027-02-09');
    expect(surnames()).toEqual(['Борисов', 'Ершов', 'Крылова', 'Егорова']);
    set('Период по', '2027-02-10');
    expect(surnames()).toEqual(['Борисов', 'Ершов']);
    set('Период с', '');
    expect(surnames()).toEqual(['Орлов', 'Павлов', 'Борисов', 'Ершов']);
    set('Период с', '2027-02-12');
    expect(screen.getByText('Конец периода раньше начала')).toBeInTheDocument();
  });

  it('тема ищется по словам в любом порядке; сортировка сохраняется', async () => {
    open('?sort=doctor');
    await screen.findByLabelText('Врач', {}, { timeout: 5000 });
    set('Тема или комментарий', 'Пломба выпала');
    expect(surnames()).toEqual(['Борисов', 'Ершов']);
    expect(screen.getByLabelText('По врачу')).toBeChecked();
    set('Тема или комментарий', 'брекеты');
    expect(screen.getByText('Под выбранные фильтры никто не подходит.')).toBeInTheDocument();
  });
});

describe('Лист ожидания: перенос даты', () => {
  it('задача встаёт на новое место по дате; прошедший день не принимается', async () => {
    open();
    const row = (await screen.findByText(/^Орлов /, { selector: 'a' }, { timeout: 5000 })).closest('tr')!;
    fireEvent.click(within(row).getByText('Перенести дату'));
    const date = within(row).getByLabelText('Новая дата');
    fireEvent.change(date, { target: { value: '2027-02-01' } });
    expect(within(row).getByText('Перенести')).toBeDisabled();
    fireEvent.change(date, { target: { value: '2027-02-20' } });
    fireEvent.click(within(row).getByText('Перенести'));
    await waitFor(() => expect(surnames().at(-1)).toBe('Орлов'));
  });
});

describe('Лист ожидания: снятие и закрытые задачи', () => {
  it('причина из справочника, для «Другое» нужен комментарий; задача уходит в закрытые с итогом', async () => {
    open();
    const row = (await screen.findByText(/^Крылова /, { selector: 'a' }, { timeout: 5000 })).closest('tr')!;
    fireEvent.click(within(row).getByText('Снять с листа'));
    const dialog = await screen.findByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'Снять с листа' });
    expect(submit).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Причина *'), { target: { value: 'Другое' } });
    expect(submit).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Комментарий *'), { target: { value: 'Уехала на полгода' } });
    fireEvent.click(submit);
    await waitFor(() => expect(surnames()).not.toContain('Крылова'));

    fireEvent.click(screen.getByLabelText('Закрытые'));
    await waitFor(() => expect(surnames()).toEqual(['Крылова', 'Смирнова', 'Орлов']));
    expect(screen.getByText('Уехала на полгода')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Чем закончилась'), { target: { value: 'Не дозвонились' } });
    expect(surnames()).toEqual(['Орлов']);
    // Период у закрытых — по дню закрытия, а не по дате задачи.
    fireEvent.change(screen.getByLabelText('Чем закончилась'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Закрыта с'), { target: { value: '2027-02-03' } });
    fireEvent.change(screen.getByLabelText('Закрыта по'), { target: { value: '2027-02-03' } });
    expect(surnames()).toEqual(['Смирнова']);
    fireEvent.click(screen.getByLabelText('Открытые'));
    await waitFor(() => expect(surnames()).toContain('Борисов'));
  });

  it('фильтр по типу задачи', async () => {
    open();
    await screen.findByLabelText('Тип задачи', {}, { timeout: 5000 });
    set('Тип задачи', 'Перезвонить пациенту');
    expect(surnames()).toEqual(['Ершов']);
  });
});
