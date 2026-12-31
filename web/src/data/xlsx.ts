/**
 * Выгрузка отчёта в .xlsx без библиотек: книга — это ZIP с несколькими XML, сжатие не обязательно.
 * Отчёты в бою соберёт сервер (`format=xlsx`), прейскурант выгружается прямо на экране.
 */
import type { Cell, CellKind, Report } from '../domain/reports';

type Sheet = Omit<Report, 'name'>;

const esc = (s: string) =>
  s
    // Управляющие символы в XML 1.0 запрещены: с ними Excel не откроет файл.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Номера стилей из STYLES ниже. */
const STYLE: Record<CellKind, number> = { text: 0, date: 5, money: 2, int: 0, percent: 3, minutes: 4 };
const BOLD: Record<CellKind, number> = { text: 1, date: 1, money: 6, int: 1, percent: 7, minutes: 8 };

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00&quot; ₽&quot;"/><numFmt numFmtId="165" formatCode="[h]:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="9">${[
  [0, 0],
  [0, 1],
  [164, 0],
  [10, 0],
  [165, 0],
  [14, 0],
  [164, 1],
  [10, 1],
  [165, 1],
]
  .map(([fmt, font]) => `<xf numFmtId="${fmt}" fontId="${font}" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>`)
  .join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** 0 → A, 26 → AA. */
const colName = (i: number): string => (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

/** Числа остаются числами: деньги в рублях, время в долях суток, даты в днях от 30.12.1899. */
function toNumber(value: number | string, kind: CellKind): number | null {
  if (kind === 'date') return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) / 86_400_000 + 25569 : null;
  if (typeof value !== 'number') return null;
  return kind === 'money' ? value / 100 : kind === 'minutes' ? value / 1440 : value;
}

function sheetXml(report: Sheet): string {
  const rows: string[] = [];
  const add = (cells: { v: Cell; kind: CellKind; bold?: boolean }[]) => {
    const r = rows.length + 1;
    const xml = cells.map(({ v, kind, bold }, i) => {
      if (v === null || v === '') return '';
      const ref = `r="${colName(i)}${r}"`;
      const n = toNumber(v, kind);
      const style = (bold ? BOLD : STYLE)[kind];
      // Текст пишется как inlineStr, а не формула: «=…» в имени пациента Excel не выполнит.
      return n === null ? `<c ${ref} s="${bold ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>` : `<c ${ref} s="${style}"><v>${n}</v></c>`;
    });
    rows.push(`<row r="${r}">${xml.join('')}</row>`);
  };
  const text = (v: string, bold = false) => ({ v, kind: 'text' as const, bold });

  add([text(report.title, true)]);
  add([text(report.period)]);
  if (report.warning) add([text(report.warning, true)]);
  add([]);
  for (const k of report.kpis) add([text(k.label), { v: k.value, kind: k.kind, bold: true }]);
  for (const s of report.sections) {
    add([]);
    add([text(s.title, true)]);
    add(s.columns.map((c) => text(c.label, true)));
    for (const [n, row] of s.rows.entries()) add(row.map((v, i) => ({ v, kind: s.columns[i].kind, bold: s.strong?.[n] })));
    if (s.total) add(s.total.map((v, i) => ({ v, kind: s.columns[i].kind, bold: true })));
  }
  add([]);
  for (const n of report.notes) add([text(n)]);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="38" customWidth="1"/><col min="2" max="12" width="20" customWidth="1"/></cols><sheetData>${rows.join('')}</sheetData></worksheet>`;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (data: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** ZIP без сжатия (метод 0). */
function zip(files: [string, string][]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const DOS_DATE = 0x0021; // 01.01.1980: дата внутри архива не используется
  for (const [name, body] of files) {
    const nameBytes = enc.encode(name);
    const data = enc.encode(body);
    /** Общая часть локального и центрального заголовков. */
    const common = (v: DataView, at: number) => {
      v.setUint16(at, 20, true);
      v.setUint16(at + 8, DOS_DATE, true);
      v.setUint32(at + 10, crc32(data), true);
      v.setUint32(at + 14, data.length, true);
      v.setUint32(at + 18, data.length, true);
      v.setUint16(at + 22, nameBytes.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    common(local, 4);
    const head = new DataView(new ArrayBuffer(46));
    head.setUint32(0, 0x02014b50, true);
    head.setUint16(4, 20, true);
    common(head, 6);
    head.setUint32(42, offset, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, data);
    central.push(new Uint8Array(head.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of all) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export function xlsxBytes(report: Sheet) {
  const main = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return zip([
    ['[Content_Types].xml', `${XML}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${main}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${main}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${main}.styles+xml"/></Types>`],
    ['_rels/.rels', `${XML}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="Отчёт" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', STYLES],
    ['xl/worksheets/sheet1.xml', sheetXml(report)],
  ]);
}

export const reportToXlsx = (report: Sheet) => new Blob([xlsxBytes(report)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
