import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  // Не менять: в магазинах это имя постоянное.
  appId: 'ru.stomdostup.patient',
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
