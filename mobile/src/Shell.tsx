import { useQuery } from '@tanstack/react-query';
import type { AppApi, AppDevice } from '../../web/src/domain/app';
import { telHref } from '../../web/src/domain/masks';
import { APP_SCOPE } from '../../web/src/features/app/client';
import { PatientApp } from '../../web/src/features/app/PatientApp';
import { isOlder } from './version';

/** Оболочка вокруг экранов: предупреждение о проверке и просьба обновиться. */
export function Shell({ api, device, demo, version }: { api: AppApi; device: AppDevice; demo: boolean; version: string }) {
  const info = useQuery({ queryKey: [APP_SCOPE, 'info'], queryFn: () => api.info() }).data;
  if (isOlder(version, info?.minAppVersion)) {
    return (
      <main className="update">
        <h1>Обновите приложение</h1>
        <p>Эта версия больше не работает. Установите новую из магазина приложений. Ваши записи сохранены в клинике.</p>
        <p>
          Записаться сейчас: <a href={telHref(info!.clinicPhone)}>{info!.clinicPhone}</a>
        </p>
      </main>
    );
  }
  const warning = demo ? 'Демо. Записи ненастоящие, SMS не приходит.' : info?.testMode ? 'Проверка. SMS не приходит, код на экране.' : null;
  return (
    <div className={warning ? 'phone warned' : 'phone'}>
      {warning && <div className="warning">{warning} Не вводите настоящие данные.</div>}
      <PatientApp api={api} device={device} />
    </div>
  );
}
