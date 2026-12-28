import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  // До первой публикации заменить на имя от домена клиники: в магазинах его потом не изменить (README, «До публикации»).
  appId: 'ru.minimis.patient',
  appName: 'Доступная стоматология',
  webDir: 'www',
  backgroundColor: '#ffffff',
  // Журнал моста печатает аргументы вызовов, а в них токен сеанса.
  loggingBehavior: 'debug',
  server: { errorPath: 'unsupported.html' },
  android: { minWebViewVersion: 111 },
  plugins: {
    SystemBars: { style: 'LIGHT' },
    // Скрывает main.tsx, когда готов первый экран. Время — запас на случай сбоя.
    SplashScreen: { launchShowDuration: 5000, backgroundColor: '#ffffff' },
  },
};

export default config;
