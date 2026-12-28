import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import '../../styles/tokens.css';
import '../../styles/base.css';
import { Cabinet } from './Cabinet';
import s from './cabinet.module.css';

/**
 * Кабинет на странице сайта клиники. Рисуется прямо в странице, без iframe: адрес не меняется,
 * код из SMS подставляется, окна и кнопки ведут себя как родные. Shadow DOM не даёт стилям шаблона
 * и кабинета портить друг друга. Cookie не используются, поэтому запрет чужих cookie не мешает.
 */
const SELECTOR = '[data-minimis-cabinet]';
const script = document.currentScript as HTMLScriptElement | null;

function mount(host: HTMLElement) {
  if (host.shadowRoot) return;
  const { phone, address } = host.dataset;
  const shadow = host.attachShadow({ mode: 'open' });
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  // Стили лежат рядом со скриптом и обновляются вместе с ним.
  css.href = (script?.src ?? '').replace(/\.js(?=$|\?)/, '.css');
  const root = document.createElement('div');
  // Токены и базовые стили сборка вешает на этот класс (vite.cabinet.config.ts).
  root.className = `minimis-root ${s.site}`;
  root.lang = 'ru';
  root.hidden = true;
  css.onload = css.onerror = () => (root.hidden = false);
  shadow.append(css, root);
  keepAboveSitePanels(host, root);
  const queries = new QueryClient({ defaultOptions: { queries: { retry: 1, networkMode: 'always' }, mutations: { networkMode: 'always' } } });
  createRoot(root).render(
    <QueryClientProvider client={queries}>
      <div className={s.siteDemo}>
        <b>Демо-режим.</b> Записи ненастоящие, SMS не приходит, всё сотрётся при обновлении страницы. Не вводите настоящие данные.
      </div>
      <Cabinet contacts={{ ...(phone && { clinicPhone: phone }), ...(address && { clinicAddress: address }) }} />
    </QueryClientProvider>,
  );
}

/**
 * На телефоне шаблон сайта держит внизу экрана свои панели. Кнопка «Дальше» прилипает над ними, а не под ними.
 * Высоту меряем: панели появляются после загрузки и зависят от настроек шаблона.
 */
function keepAboveSitePanels(host: HTMLElement, root: HTMLElement) {
  const measure = () => {
    const panels = [...document.body.querySelectorAll('*')]
      .filter((el) => !host.contains(el) && ['fixed', 'sticky'].includes(getComputedStyle(el).position))
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > window.innerWidth * 0.8 && r.height > 0 && r.height < window.innerHeight / 4)
      .sort((x, y) => y.bottom - x.bottom);
    // Панели стоят друг на друге: каждая следующая считается, только если касается предыдущей.
    let top = window.innerHeight;
    for (const r of panels) if (r.bottom >= top - 2 && r.top < top) top = r.top;
    root.style.setProperty('--site-panels', `${window.innerHeight - top}px`);
  };
  measure();
  window.addEventListener('load', () => setTimeout(measure, 1000));
  window.addEventListener('resize', measure);
}

const start = () => document.querySelectorAll<HTMLElement>(SELECTOR).forEach(mount);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
