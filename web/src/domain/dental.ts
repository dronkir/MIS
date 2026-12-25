import type { ToothStatus } from './types';

export const TOOTH_STATUS: Record<ToothStatus, { code: string; name: string }> = {
  H: { code: '', name: 'здоров' },
  C: { code: 'К', name: 'кариес' },
  P: { code: 'П', name: 'пломба' },
  Pt: { code: 'Пт', name: 'пульпит' },
  Pd: { code: 'Пд', name: 'периодонтит' },
  Cr: { code: 'Кр', name: 'коронка' },
  Vk: { code: 'Вк', name: 'вкладка' },
  I: { code: 'И', name: 'имплант' },
  R: { code: 'R', name: 'корень' },
  O: { code: 'О', name: 'отсутствует' },
  U: { code: 'У', name: 'подлежит удалению' },
};

export const TOOTH_STATUS_ORDER = Object.keys(TOOTH_STATUS) as ToothStatus[];

/** Нумерация FDI, как видит врач: верхняя челюсть 18→11 | 21→28, нижняя 48→41 | 31→38. */
export const UPPER_JAW = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
export const LOWER_JAW = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];
