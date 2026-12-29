import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let show: (home?: 'menu' | 'visit' | 'services') => () => void;
let device: typeof import('./demoDevice');
let setDemoOffline: (v: boolean) => void;
const click = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', { name }));
const pin = async (digits: string) => {
  for (const d of digits) await click(d);
};
const signIn = async (phone: string, birth: string) => {
  await userEvent.type(await screen.findByLabelText('Мобильный телефон'), phone);
  await userEvent.click(screen.getByRole('checkbox'));
  await click('Получить код по SMS');
  await userEvent.type(await screen.findByLabelText('Четыре цифры'), '1234');
  await userEvent.type(await screen.findByLabelText(/Дата рождения/), birth);
  await click('Продолжить');
  await screen.findByText('Придумайте код для входа');
  await pin('1379');
  await screen.findByText('Повторите код');
  await pin('1379');
  await click('Входить по коду');
};

afterEach(cleanup);
beforeEach(async () => {
  vi.resetModules();
  const [{ PatientApp }, { demoAppApi }, net] = await Promise.all([import('./PatientApp'), import('../../data/app'), import('../../data/mock/demoNetwork')]);
  device = await import('./demoDevice');
  setDemoOffline = net.setDemoOffline;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  show = (home) => render(<QueryClientProvider client={qc}><PatientApp api={demoAppApi} device={device.demoDevice} home={home} /></QueryClientProvider>).unmount;
});

it('после перезапуска нужен код, пять ошибок возвращают ко входу по SMS', async () => {
  const quit = show();
  await signIn('9000000001', '14051992');
  await screen.findByRole('navigation', { name: 'Разделы' });
  quit();
  show();
  await screen.findByText('Введите код');
  expect(screen.queryByRole('navigation')).toBeNull();
  for (let i = 4; i > 0; i--) {
    await pin('0000');
    await screen.findByText(`Код не подошёл. Осталось попыток: ${i}`);
  }
  await pin('0000');
  expect(await screen.findByLabelText('Мобильный телефон')).toBeInTheDocument();
});

it('без связи подобрать код нельзя: экран остаётся запертым', async () => {
  const quit = show();
  await signIn('9000000001', '14051992');
  await screen.findByRole('navigation', { name: 'Разделы' });
  quit();
  show();
  await screen.findByText('Введите код');
  setDemoOffline(true);
  for (let i = 0; i < 5; i++) {
    await pin('0000');
    await waitFor(() => expect(screen.queryByRole('img', { name: 'Введено цифр: 4 из 4' })).toBeNull());
  }
  expect(await screen.findByText(/Нет связи с клиникой/)).toBeInTheDocument();
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(screen.queryByText('Придумайте код для входа')).toBeNull();
});

it('впервые: данные из дома отправлены, «Назад» телефона возвращает по шагам', async () => {
  show();
  await signIn('9000000003', '17061994');
  await click('Заполнить: данные для договора');
  await click('Согласен, заполнить');
  await click('Отправить в клинику');
  expect(screen.getAllByText('Заполните поле').length).toBeGreaterThan(1);
  await userEvent.click(screen.getByLabelText('Женский'));
  await userEvent.type(screen.getByLabelText(/Серия и номер паспорта/), '4500000003');
  await userEvent.type(screen.getByLabelText(/Кем и когда выдан/), 'ГУВД Москвы');
  await userEvent.type(screen.getByLabelText(/Адрес регистрации/), 'Москва');
  await click('Отправить в клинику');
  expect(await screen.findByText('Отправлены, администратор сверит их с паспортом')).toBeInTheDocument();

  await click('Заполнить: анкета здоровья');
  await click('Согласен, заполнить');
  await click('Нет');
  expect(await screen.findByText(/Вопрос 2 из/)).toBeInTheDocument();
  device.pressBack();
  expect(await screen.findByText(/Вопрос 1 из/)).toBeInTheDocument();
  device.pressBack();
  expect(await screen.findByText('Ближайший визит')).toBeInTheDocument();
  expect(device.pressBack()).toBe(false);
});

it('меню: свои данные можно посмотреть и исправить, запись открывается с любой вкладки', async () => {
  show('menu');
  await signIn('9000000003', '17061994');
  await click(/^Мои данные/);
  expect(await screen.findAllByText('Не заполнено')).not.toHaveLength(0);
  await click('Заполнить данные');
  await click('Согласен, заполнить');
  await click('Отправить в клинику');
  expect(await screen.findByText('Вы ничего не изменили')).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText(/Серия и номер паспорта/), '4500000003');
  await click('Отправить в клинику');
  expect(await screen.findByText('Укажите для нового документа')).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText(/Кем и когда выдан/), 'ГУВД Москвы');
  await click('Отправить в клинику');
  expect(await screen.findByText(/45 •• ••••03/)).toBeInTheDocument();
  expect(screen.getAllByText('На проверке')).toHaveLength(2);
  await click('‹ Назад');
  await click('Клиника');
  await click('Записаться');
  expect(await screen.findByText(/^Запись: /)).toBeInTheDocument();
});

it('услуги на главном: нажатие ведёт сразу к выбору времени, «Назад» возвращает на главный', async () => {
  show('services');
  await signIn('9000000003', '17061994');
  await click(/Профессиональная чистка/);
  expect(await screen.findByRole('group', { name: 'День' })).toBeInTheDocument();
  await click('‹ Назад');
  expect(await screen.findByText('На что записаться?')).toBeInTheDocument();
});
