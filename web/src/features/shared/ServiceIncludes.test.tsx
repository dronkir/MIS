import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { IncludesList, IncludesToggle } from './ServiceIncludes';

function Row({ items }: { items?: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      Лечение кариеса «под ключ»
      <IncludesToggle items={items} open={open} controls="inc" onToggle={() => setOpen((v) => !v)} serviceName="Лечение кариеса" />
      {open && <IncludesList id="inc" items={items} />}
    </div>
  );
}

afterEach(cleanup);

describe('Состав услуги «под ключ»', () => {
  it('раскрывается по кнопке и сворачивается обратно', async () => {
    render(<Row items={['Анестезия', 'Пломба']} />);
    const btn = screen.getByRole('button', { name: 'Показать состав: Лечение кариеса' });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(btn).toHaveTextContent('Что входит (2)');
    expect(screen.queryByText('Анестезия')).not.toBeInTheDocument();

    await userEvent.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('listitem').map((x) => x.textContent)).toEqual(['Анестезия', 'Пломба']);

    await userEvent.click(screen.getByRole('button', { name: 'Скрыть состав: Лечение кариеса' }));
    expect(screen.queryByText('Анестезия')).not.toBeInTheDocument();
  });

  it('у простой услуги без состава кнопки нет', () => {
    render(<Row />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
