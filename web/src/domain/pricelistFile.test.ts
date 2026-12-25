import { describe, expect, it } from 'vitest';
import { parseCsv } from '../data/spreadsheet';
import { parsePrice } from './pricelist';
import { type FileCell, parseIcd10, parsePricelist } from './pricelistFile';

const CLINIC = ['Категория', 'Наименование услуги', 'Что входит в стоимость кратко', 'Что входит в стоимость подробно', 'Комментарий', 'Сколько этапов лечения', 'Время на услугу'];
const ours = (header: string[], ...rows: FileCell[][]) => parsePricelist([['Прейскурант'], [], header, ...rows]);

describe('файл прейскуранта (ПРС-03)', () => {
  it('файл клиники: состав из «подробно», списком из «кратко», записи лаборатории не попадают пациенту', () => {
    const r = parsePricelist([
      CLINIC,
      ['Консультация', 'Первичная консультация хирурга', '• Осмотр \n• Диагноз', null, null, '1 этап', null],
      ['Кариес', 'Лечение  кариеса «под ключ»', 'Диагностика, пломба', 'Анестезия\nУдаление кариеса', 'глубокий', null, null],
      ['Коронки', 'Коронка', 'Диагностика, анестезия, коронка', 'ДМ - 2 шт, коронка, прототип ?', null, null, null],
      ['Имплантация', 'Имплантат', 'Диагностика, имплантат', null, null, null, null],
      [null, 'Веменная коронка', null, 'ДМ - 2 шт, коронка, абатмент ?', null, null, null],
      [null, null, null, null, null, null, null],
    ]);
    expect(r.problems).toEqual([]);
    expect(r.ignored).toEqual(['Сколько этапов лечения']);
    expect(r.rows.map((x) => [x.row, x.name, x.summary, x.includes])).toEqual([
      [2, 'Первичная консультация хирурга', undefined, ['Осмотр', 'Диагноз']],
      [3, 'Лечение кариеса «под ключ»', 'Диагностика, пломба', ['Анестезия', 'Удаление кариеса']],
      [4, 'Коронка', 'Диагностика, анестезия, коронка', ['Диагностика', 'Анестезия', 'Коронка']],
      [5, 'Имплантат', 'Диагностика, имплантат', ['Диагностика', 'Имплантат']],
      [6, 'Веменная коронка', undefined, undefined],
    ]);
    expect(r.rows[1].doctorNote).toBe('глубокий');
    expect(r.remarks.map((x) => x.row)).toEqual([2, 4, 5, 6]);
  });

  it('цены, время и списки читаются из нашей выгрузки', () => {
    const r = ours(['Код', 'Название', 'Раздел', 'Направление', 'Цена, ₽', 'Длительность, мин', 'Вид вмешательства', 'Консультация'], ['Т-1', 'Пломба', 'Кариес', 'терапия', 4950.000000000001, 45, 'Терапия', 'нет'], [101, 'Осмотр', 'Кариес', '', '1 500,50 ₽', '30 мин', '', 'Да']);
    expect(r.problems).toEqual([]);
    expect(r.rows).toMatchObject([
      { row: 4, code: 'Т-1', direction: 'therapy', priceKop: 495_000, durationMin: 45, idsKind: 'therapy', consultation: false },
      { row: 5, code: '101', priceKop: 150_050, durationMin: 30, consultation: true },
    ]);
  });

  it('нечитаемая ячейка — ошибка с номером строки, а не молчаливый пропуск', () => {
    const r = ours(['Название', 'Раздел', 'Цена', 'Длительность', 'Вид вмешательства'], ['А', 'Б', 'от 5000', '1 час', 'магия'], ['В', 'Б', -5, 10, '']);
    expect(r.problems.map((p) => p.row)).toEqual([4, 4, 4, 5]);
  });

  it('без столбца с названием файл не принимается', () => {
    expect(parsePricelist([['а', 'б'], [1, 2]]).problems).toHaveLength(1);
    expect(parsePricelist([]).problems).toHaveLength(1);
  });

  it('цена строкой', () => {
    expect([parsePrice('5 500'), parsePrice('5500,5'), parsePrice('0'), parsePrice(''), parsePrice('5.555'), parsePrice('-1')]).toEqual([550_000, 550_050, 0, undefined, undefined, undefined]);
  });
});

describe('МКБ-10 (ДНВ-03)', () => {
  it('из полного файла берётся стоматологический раздел, действующая запись важнее отменённой', () => {
    const csv = '\uFEFFID;MKB_CODE;MKB_NAME;ACTUAL\r\n1;A00.0;Холера;1\r\n2;K02.1;"Старое ""название""";0\r\n3;K02.1;Кариес дентина;1\r\n4;Z01.2;Стоматологическое обследование;1\r\n5;K15;Нет такого;1\r\n';
    expect(parseIcd10(parseCsv(csv)).rows).toEqual([
      { code: 'K02.1', name: 'Кариес дентина', active: true },
      { code: 'Z01.2', name: 'Стоматологическое обследование', active: true },
    ]);
    expect(parseIcd10([['x']]).problem).toContain('MKB_CODE');
  });
});
