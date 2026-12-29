import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IDLE_SEC } from '../../domain/kiosk';

let Kiosk: typeof import('./Kiosk')['Kiosk'];
const NOW = '2027-02-08T11:55:00+03:00';
const press = async (digits: string) => {
  for (const d of digits) await userEvent.click(screen.getByRole('button', { name: d }));
  await userEvent.click(screen.getByRole('button', { name: 'Далее' }));
};
const signIn = async (phone: string, birth: string) => {
  await userEvent.click(screen.getByRole('button', { name: 'Отметить приход' }));
  await press(phone);
  await press(birth);
};

beforeEach(async () => {
  vi.resetModules();
  ({ Kiosk } = await import('./Kiosk'));
  render(<Kiosk now={NOW} today="2027-02-08" clinicPhone="+7 900 000-99-99" />);
});
afterEach(() => {
  vi.useRealTimers();
  // Персонала у киоска нет: ни один экран не должен к нему отправлять.
  expect(document.body.textContent).not.toMatch(/администратор/i);
  cleanup();
});

it('с документами: телефон, дата рождения, готово', async () => {
  await signIn('9000000022', '24121984');
  expect(await screen.findByText('Готово, вы отмечены')).toBeInTheDocument();
  expect(screen.getByText('13:15')).toBeInTheDocument();
  expect(screen.queryByText(/паспорт/)).toBeNull();
});

it('впервые: согласие, данные по одному, анкету можно оставить врачу, затем ждать с паспортом', async () => {
  await signIn('9000000003', '17061994');
  await userEvent.click(await screen.findByRole('button', { name: 'Согласен, заполнить' }));
  await userEvent.click(screen.getByRole('button', { name: 'Женский' }));
  await press('4500000003');
  // Экранные и обычные клавиши вперемешку: буквы встают в конец.
  await userEvent.click(screen.getByRole('button', { name: 'Г' }));
  await userEvent.keyboard('УВД');
  expect(screen.getByRole('textbox')).toHaveValue('ГУВД');
  for (const text of [' Москвы', 'Москва']) {
    await userEvent.type(screen.getByRole('textbox'), text);
    await userEvent.click(screen.getByRole('button', { name: 'Далее' }));
  }
  await userEvent.click(screen.getByRole('button', { name: 'Пропустить' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Заполню с врачом' }));
  expect(await screen.findByText('Присаживайтесь и приготовьте паспорт')).toBeInTheDocument();
});

it('запись не нашлась: одинаковый ответ и возврат к номеру', async () => {
  await signIn('9001111111', '01011990');
  await userEvent.click(await screen.findByRole('button', { name: 'Проверить данные' }));
  expect(screen.getByRole('textbox')).toHaveValue('+7 900 111-11-11');
});

it('записи нет: пациент записывается к врачу, не вводя телефон второй раз', async () => {
  await signIn('9005550001', '01011990');
  await userEvent.click(await screen.findByRole('button', { name: 'Записаться к врачу' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Согласен, продолжить' }));
  for (const text of ['Новый', 'Иван']) {
    await userEvent.type(screen.getByRole('textbox'), text);
    await userEvent.click(screen.getByRole('button', { name: 'Далее' }));
  }
  await userEvent.click(screen.getByRole('button', { name: 'Пропустить' }));
  await userEvent.click(screen.getByRole('button', { name: 'Да, напомнить' }));
  await userEvent.click(await screen.findByRole('button', { name: /^Болит зуб/ }));
  await userEvent.click((await screen.findAllByRole('button', { name: /Сегодня/ }))[0]);
  const time = screen.getAllByRole('button', { name: /^\d\d:\d\d$/ })[0];
  const at = time.textContent!;
  await userEvent.click(time);
  await userEvent.type(screen.getByRole('textbox'), 'Болит слева');
  await userEvent.click(screen.getByRole('button', { name: 'Далее' }));
  await userEvent.click(screen.getByRole('button', { name: 'Записаться' }));
  expect(await screen.findByText('Вы записаны')).toBeInTheDocument();
  expect(screen.getByText(at)).toBeInTheDocument();
});

it('пациент отошёл: экран предупреждает и очищается', () => {
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: 'Отметить приход' }));
  for (let i = 0; i < IDLE_SEC - 1; i++) act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText('Вы ещё здесь?')).toBeInTheDocument();
  for (let i = 0; i < 2; i++) act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByRole('button', { name: 'Отметить приход' })).toBeInTheDocument();
});
