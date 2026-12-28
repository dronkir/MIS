import type { CabinetApi } from '../domain/cabinet';
import { type CabinetClient, httpCabinetApi } from './http/cabinetApi';
import { withDemoNetwork } from './mock/demoNetwork';
import { mockCabinetApi } from './mock/mockApi';

/** Демо, пока страница не назвала сервер. Экраны обращаются к нему при каждом вызове, поэтому замена видна сразу. */
export let cabinetApi: CabinetApi = withDemoNetwork(mockCabinetApi);

/** Подключает кабинет к публичному фасаду МиниМис. onSignedOut: сеанс истёк. */
export function connectCabinet(baseUrl: string, onSignedOut: () => void, client?: CabinetClient) {
  cabinetApi = httpCabinetApi(baseUrl, onSignedOut, client);
}
