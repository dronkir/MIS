import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export function App() {
  const health = useQuery({
    queryKey: ['health'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/health');
      if (error) throw new Error('API недоступен');
      return data;
    },
  });

  return (
    <main style={{ fontFamily: 'system-ui', padding: 24 }}>
      <h1>МиниМис</h1>
      <p>Статус API: {health.isLoading ? 'проверяю…' : health.isError ? 'недоступен' : 'работает'}</p>
    </main>
  );
}
