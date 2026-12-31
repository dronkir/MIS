import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfirmServices } from './ConfirmServices';

afterEach(cleanup);

it('показывает услуги и итог, к оплате ведёт только подтверждение', () => {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  render(<ConfirmServices patientName="Соколов Г. В." services={[{ key: '1', name: 'Лечение пульпита', tooth: '26', qty: 1, priceKop: 1_900_000 }]} totalKop={1_900_000} busy={false} onConfirm={onConfirm} onClose={onClose} />);
  expect(screen.getByRole('row', { name: /26 Лечение пульпита 19.000/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Исправить услуги' }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(onConfirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Всё верно, к оплате' }));
  expect(onConfirm).toHaveBeenCalledOnce();
});
