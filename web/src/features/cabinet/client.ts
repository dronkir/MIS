import { createContext, useContext } from 'react';
import { cabinetApi } from '../../data/cabinet';
import type { CabinetApi } from '../../domain/cabinet';

/** Экраны кабинета работают и на сайте, и в приложении пациента. scope разделяет их данные: сеансы у них разные. */
export interface CabinetClient {
  api: CabinetApi;
  scope: string;
}
export const CabinetClientContext = createContext<CabinetClient | null>(null);
export const useCabinet = (): CabinetClient => useContext(CabinetClientContext) ?? { api: cabinetApi, scope: 'cabinet' };
