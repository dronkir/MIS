import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import s from './printSheet.module.css';

/**
 * Печать одного бланка без остальной страницы: бланк рендерится в портал в body,
 * на время печати body получает data-print, и CSS прячет всё, кроме бланка.
 */
export function usePrintSheet(kind: string) {
  const [sheet, setSheet] = useState<ReactNode>(null);

  useEffect(() => {
    if (!sheet) return;
    document.body.dataset.print = kind;
    const done = () => {
      delete document.body.dataset.print;
      setSheet(null);
    };
    window.addEventListener('afterprint', done, { once: true });
    // Даём React дорисовать портал, затем открываем диалог печати.
    const t = window.setTimeout(() => window.print(), 0);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('afterprint', done);
      delete document.body.dataset.print;
    };
  }, [sheet, kind]);

  const print = useCallback((node: ReactNode) => setSheet(node), []);
  return { print, portal: sheet ? createPortal(<div className={s.printRoot}>{sheet}</div>, document.body) : null };
}
