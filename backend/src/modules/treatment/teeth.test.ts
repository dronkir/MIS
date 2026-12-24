import { expect, it } from 'vitest';
import { parseTeeth } from './teeth';

it.each([
  ['', []],
  [' 36 ', [36]],
  ['36, 37', [36, 37]],
  ['36 36', [36]],
  ['14–16', [16, 15, 14]],
  ['12 - 22', [12, 11, 21, 22]],
])('«%s»', (text, teeth) => expect(parseTeeth(text)).toEqual(teeth));

it.each(['19', '50', '3', 'верх', '16–46', '14-16-18', '361'])('не принимается «%s»', (text) => expect(() => parseTeeth(text)).toThrow('Зуб: номер'));
