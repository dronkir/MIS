import { type AppDevice, PIN_ATTEMPTS } from '../../domain/app';

let pin: string | null = null;
let failures = 0;
let biometrics = false;
let openReminder: (() => void) | null = null;
let goBack: (() => boolean) | null = null;

/** Телефон на демо-стенде: всё в памяти вкладки, лицо и отпечаток подходят всегда. */
export const demoDevice: AppDevice = {
  hasPin: async () => pin !== null,
  setPin: async (value) => {
    pin = value;
    failures = 0;
    if (value === null) biometrics = false;
  },
  checkPin: async (value) => {
    const ok = failures < PIN_ATTEMPTS && value === pin;
    failures = ok ? 0 : Math.min(failures + 1, PIN_ATTEMPTS);
    return { ok, left: PIN_ATTEMPTS - failures };
  },
  pinAttemptsLeft: async () => PIN_ATTEMPTS - failures,
  biometrics: async () => (biometrics ? 'on' : 'off'),
  setBiometrics: async (on) => void (biometrics = on),
  askBiometrics: async () => true,
  onBack: (handler) => {
    goBack = handler;
    return () => void (goBack = null);
  },
  onReminderOpen: (handler) => {
    openReminder = handler;
    return () => void (openReminder = null);
  },
};

export const tapReminder = () => openReminder?.();
export const pressBack = () => goBack?.() ?? false;
