import { useEffect, useState } from 'react';
import { isRouteErrorResponse, useLocation, useRouteError } from 'react-router';
import { Button, Callout, Card, LinkButton, PageHeader } from '../ui';
import { isChunkLoadError, reloadOnce } from './chunkReload';

/**
 * Ошибка внутри экрана. Показывается вместо экрана, меню остаётся на месте.
 * Устаревшая сборка (после выкладки новой версии) лечится автоматической перезагрузкой.
 */
export function RouteError() {
  const error = useRouteError();
  const { pathname } = useLocation();
  const chunk = isChunkLoadError(error);
  const [reloading, setReloading] = useState(false);

  useEffect(() => {
    if (chunk && reloadOnce(pathname)) setReloading(true);
  }, [chunk, pathname]);

  if (import.meta.env.DEV) console.error(error);

  if (reloading) {
    return (
      <Card>
        <p role="status">Вышла новая версия, загружаем её…</p>
      </Card>
    );
  }

  const notFound = isRouteErrorResponse(error) && error.status === 404;
  const title = chunk ? 'Не удалось загрузить экран' : notFound ? 'Страница не найдена' : 'Что-то пошло не так';
  const text = chunk
    ? 'Возможно, пропал интернет или вышла новая версия. Обновите страницу. Введённые данные на этом экране не сохранились.'
    : 'Экран не смог открыться. Обновите страницу. Если ошибка повторяется, сообщите, что вы делали перед ней.';

  return (
    <>
      <PageHeader title={title} />
      <Card>
        <Callout tone="warn">
          {text}
        </Callout>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <Button variant="primary" onClick={() => window.location.reload()}>
            Обновить страницу
          </Button>
          <LinkButton to="/">На главную</LinkButton>
        </div>
      </Card>
    </>
  );
}
