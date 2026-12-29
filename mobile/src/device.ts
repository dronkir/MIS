import { AndroidBiometryStrength, BiometricAuth } from '@aparajita/capacitor-biometric-auth';
import { KeychainAccess, SecureStorage } from '@aparajita/capacitor-secure-storage';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { SplashScreen } from '@capacitor/splash-screen';
import type { AppDevice } from '../../web/src/domain/app';
import type { Safe, Vault } from './vault';

/** Всё, что зависит от телефона. В браузере при разработке вместо хранилища ключей память вкладки. */
const onPhone = Capacitor.isNativePlatform();

export async function openVault(): Promise<Vault> {
  if (!onPhone) {
    const memory = new Map<string, string>();
    return { get: async (k) => memory.get(k), set: async (k, v) => void memory.set(k, v), remove: async (k) => memory.delete(k) };
  }
  await SecureStorage.setKeyPrefix('minimis_');
  // Не в iCloud и не на другой телефон при восстановлении из копии.
  await SecureStorage.setSynchronize(false);
  await SecureStorage.setDefaultKeychainAccess(KeychainAccess.whenUnlockedThisDeviceOnly);
  // Сам плагин возвращать нельзя: await примет его за промис, и запуск зависнет на белом экране.
  return { get: (k) => SecureStorage.get(k), set: (k, v) => SecureStorage.set(k, v), remove: (k) => SecureStorage.remove(k) };
}

export function createDevice({ pin, biometrics }: Safe): AppDevice {
  let goBack: (() => boolean) | null = null;
  if (Capacitor.getPlatform() === 'android') {
    // С первого экрана приложение сворачивается, а не закрывается.
    void App.addListener('backButton', () => {
      if (!goBack?.()) void App.minimizeApp();
    });
  }
  return {
    ...pin,
    async biometrics() {
      const { isAvailable } = await BiometricAuth.checkBiometry();
      if (!isAvailable) return 'none';
      return biometrics.on() ? 'on' : 'off';
    },
    setBiometrics: biometrics.set,
    async askBiometrics() {
      try {
        await BiometricAuth.authenticate({
          reason: 'Открыть приложение',
          cancelTitle: 'Ввести код',
          androidTitle: 'Доступная стоматология',
          androidBiometryStrength: AndroidBiometryStrength.strong,
          // Код блокировки телефона часто знают близкие, у приложения для этого свой код.
          allowDeviceCredential: false,
        });
        return true;
      } catch {
        return false;
      }
    },
    onBack(handler) {
      goBack = handler;
      return () => {
        if (goBack === handler) goBack = null;
      };
    },
    // Уведомлений на телефон пока нет: им нужны аккаунты Google и Apple, которые заводит клиника.
    onReminderOpen: () => () => undefined,
  };
}

export const hideSplash = () => (onPhone ? SplashScreen.hide() : Promise.resolve());
