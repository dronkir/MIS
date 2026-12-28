import { createContext, useContext } from 'react';
import type { AppApi, AppDevice } from '../../domain/app';

/** Данные приложения в общем кэше лежат под этим ключом: у кабинета на сайте свой сеанс. */
export const APP_SCOPE = 'app';
export const AppContext = createContext<{ api: AppApi; device: AppDevice } | null>(null);
export function useApp() {
  const app = useContext(AppContext);
  if (!app) throw new Error('Экран приложения вне PatientApp');
  return app;
}
