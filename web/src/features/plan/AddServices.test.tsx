import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionProvider } from '../../app/session';
import { api } from '../../data/api';
import { addDiagnosis } from '../visit/VisitPage';
import { planOptions } from './AddServices';
import { PlanPage } from './PlanPage';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('услуги по алфавиту, без архивных', async () => {
  const { services } = await api.directory();
  const names = planOptions(services).map((o) => o.label);
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'ru')));
  expect(planOptions([{ ...services[0], archived: true }])).toEqual([]);
});

it('диагноз ставится каждому зубу один раз', () => {
  const d = { code: 'K02.1', name: 'Кариес дентина' };
  const once = addDiagnosis([], d, [37, 36]);
  expect(once.map((x) => x.tooth)).toEqual(['36', '37']);
  expect(addDiagnosis(once, d, [36, 38]).map((x) => x.tooth)).toEqual(['36', '37', '38']);
  expect(addDiagnosis([], d, [])).toEqual([{ ...d, tooth: undefined }]);
});

it('поиск находит услугу по названию, и она добавляется на каждый выбранный зуб', async () => {
  sessionStorage.setItem('minimis.demo.role', 'doctor');
  const add = vi.spyOn(api, 'addPlanItem');
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter initialEntries={['/plans/plan-12']}>
          <Routes>
            <Route path="/plans/:planId" element={<PlanPage />} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: /^Зуб 36:/ }, { timeout: 5000 }));
  fireEvent.click(screen.getByRole('button', { name: /^Зуб 37:/ }));
  const input = screen.getByRole('combobox', { name: /^Услуга/ });
  fireEvent.change(input, { target: { value: 'поверхностного' } });
  expect(screen.getAllByRole('option', { name: /поверхностного/ }).length).toBeGreaterThan(0);
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: /^Добавить: 2 ×/ }));
  await waitFor(() => expect(add.mock.calls.map((c) => [c[2], c[3]])).toEqual([['k-04', '36'], ['k-04', '37']]));
});
