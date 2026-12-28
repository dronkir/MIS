import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { connectCabinet } from '../../web/src/data/cabinet';
import '../../web/src/styles/tokens.css';
import '../../web/src/styles/base.css';
import './app.css';
import { hideSplash, listenBackButton, openVault } from './device';
import { openSession } from './session';
import { Shell } from './Shell';

const queries = new QueryClient({ defaultOptions: { queries: { retry: 1, networkMode: 'always' }, mutations: { networkMode: 'always' } } });

async function start() {
  if (__SERVER__) {
    const store = await openSession(await openVault(), localStorage);
    connectCabinet(__SERVER__, () => void queries.invalidateQueries({ queryKey: ['cabinet', 'session'] }), { client: 'mobile', store });
  }
  listenBackButton();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queries}>
        <Shell server={__SERVER__} version={__VERSION__} />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void start().finally(hideSplash);
