import { KeychainAccess, SecureStorage } from '@aparajita/capacitor-secure-storage';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { SplashScreen } from '@capacitor/splash-screen';
import type { Vault } from './session';

/** Всё, что зависит от телефона. В браузере при разработке вместо хранилища ключей память вкладки. */
export const onPhone = Capacitor.isNativePlatform();

export async function openVault(): Promise<Vault> {
  if (!onPhone) {
    const memory = new Map<string, string>();
    return { get: async (k) => memory.get(k), set: async (k, v) => void memory.set(k, v), remove: async (k) => memory.delete(k) };
  }
  await SecureStorage.setKeyPrefix('minimis_');
  // Не в iCloud и не на другой телефон при восстановлении из копии.
  await SecureStorage.setSynchronize(false);
  await SecureStorage.setDefaultKeychainAccess(KeychainAccess.whenUnlockedThisDeviceOnly);
  return SecureStorage;
}

/** Кнопка «Назад» Android: предыдущий экран, а с первого экрана приложение сворачивается, а не закрывается. */
export function listenBackButton(): void {
  if (Capacitor.getPlatform() !== 'android') return;
  void App.addListener('backButton', ({ canGoBack }) => (canGoBack ? window.history.back() : void App.minimizeApp()));
}

export const hideSplash = () => (onPhone ? SplashScreen.hide() : Promise.resolve());
