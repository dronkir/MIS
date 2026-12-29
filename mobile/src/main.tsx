import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { httpAppApi } from '../../web/src/data/http/appApi';
import type { AppApi } from '../../web/src/domain/app';
import { APP_SCOPE } from '../../web/src/features/app/client';
import '../../web/src/styles/tokens.css';
import '../../web/src/styles/base.css';
import './app.css';
import { createDevice, hideSplash, openVault } from './device';
import { Shell } from './Shell';
import { openSafe } from './vault';

const queries = new QueryClient({ defaultOptions: { queries: { retry: 1, networkMode: 'always' }, mutations: { networkMode: 'always' } } });

async function start() {
  const safe = await openSafe(await openVault(), localStorage);
  let api: AppApi;
  if (__SERVER__) api = httpAppApi(__SERVER__, () => void queries.invalidateQueries({ queryKey: [APP_SCOPE, 'session'] }), safe.session);
  // Демо-данные в сборку для клиники не попадают.
  else api = (await import('../../web/src/data/app')).demoAppApi;
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queries}>
        <Shell api={api} device={createDevice(safe)} demo={!__SERVER__} version={__VERSION__} />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void start().finally(hideSplash);
