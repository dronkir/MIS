import { useQuery } from '@tanstack/react-query';
import { cabinetApi } from '../../web/src/data/cabinet';
import { Cabinet } from '../../web/src/features/cabinet/Cabinet';
import theme from '../../web/src/features/cabinet/cabinet.module.css';
import logo from '../../web/src/ui/clinic-logo.jpg';
import { isOlder } from './version';

/** Оболочка вокруг экранов: предупреждение о проверке и просьба обновиться. */
export function Shell({ server, version }: { server: string; version: string }) {
  const info = useQuery({ queryKey: ['cabinet', 'info'], queryFn: () => cabinetApi.info() });
  return (
    <div className={`${theme.site} app`}>
      {(!server || info.data?.testMode) && (
        <div className={theme.siteDemo}>
          {server ? (
            <>
              <b>Режим проверки.</b> SMS не приходит, код показан на экране. Не вводите настоящие данные.
            </>
          ) : (
            <>
              <b>Демо-режим.</b> Записи ненастоящие и сотрутся, когда вы закроете приложение. Не вводите настоящие данные.
            </>
          )}
        </div>
      )}
      <header className="app-head">
        <img src={logo} alt="Доступная стоматология" width={763} height={250} />
      </header>
      <main>
        {isOlder(version, info.data?.minAppVersion) ? (
          <section className="app-update">
            <h1>Обновите приложение</h1>
            <p>Эта версия больше не работает. Установите новую из магазина приложений. Ваши записи сохранены в клинике.</p>
            <p>
              Записаться сейчас: <a href={`tel:${info.data!.clinicPhone.replace(/[^+\d]/g, '')}`}>{info.data!.clinicPhone}</a>
            </p>
          </section>
        ) : (
          <Cabinet />
        )}
      </main>
    </div>
  );
}
