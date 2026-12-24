import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useSession } from '../../app/session';
import { api } from '../../data/api';
import type { PricelistView } from '../../data/contract';
import { usePricelistMutation } from '../../data/queries';
import { readSheet } from '../../data/spreadsheet';
import { reportToXlsx } from '../../data/xlsx';
import type { ImportResult } from '../../domain/pricelist';
import { type ParsedPricelist, parsePricelist, pricelistSheet } from '../../domain/pricelistFile';
import { formatDate } from '../../domain/time';
import { Badge, Button, Callout, Card, Table, TextField, type Tone, useToast } from '../../ui';
import s from '../shared/backoffice.module.css';

const ACTION: Record<ImportResult['rows'][number]['action'], { label: string; tone: Tone }> = {
  create: { label: 'Новая', tone: 'info' },
  update: { label: 'Изменится', tone: 'warn' },
  same: { label: 'Без изменений', tone: 'neutral' },
  error: { label: 'Ошибка', tone: 'danger' },
};

/** ПРС-03: файл → что изменится → загрузка. Без предпросмотра загрузить нельзя. */
export function ImportTab({ view }: { view: PricelistView }) {
  const { today } = useSession();
  const toast = useToast();
  const navigate = useNavigate();
  const [pricesFrom, setPricesFrom] = useState(today);
  const [file, setFile] = useState<{ name: string; parsed: ParsedPricelist }>();
  const [preview, setPreview] = useState<ImportResult>();
  const [busy, setBusy] = useState(false);
  const load = usePricelistMutation((dryRun: boolean) => api.importPricelist({ rows: file!.parsed.rows, pricesFrom, dryRun }));

  const check = async (f: { name: string; parsed: ParsedPricelist }, from: string) => {
    setPreview(undefined);
    if (f.parsed.problems.length > 0 || !from) return;
    setPreview(await api.importPricelist({ rows: f.parsed.rows, pricesFrom: from, dryRun: true }));
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.fail(e);
    } finally {
      setBusy(false);
    }
  };
  const choose = (picked: File) =>
    run(async () => {
      setFile(undefined);
      setPreview(undefined);
      const next = { name: picked.name, parsed: parsePricelist(await readSheet(picked)) };
      setFile(next);
      await check(next, pricesFrom);
    });
  const download = () => {
    const url = URL.createObjectURL(reportToXlsx(pricelistSheet(view.services, view.categories, formatDate(today))));
    const a = Object.assign(document.createElement('a'), { href: url, download: `Прейскурант ${formatDate(today)}.xlsx` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const parsed = file?.parsed;
  const count = (action: keyof typeof ACTION) => preview?.rows.filter((r) => r.action === action).length ?? 0;
  const changes = count('create') + count('update');
  const remarks = new Map<number, string[]>();
  for (const r of parsed?.remarks ?? []) remarks.set(r.row, [...(remarks.get(r.row) ?? []), r.text]);
  const hasPrices = parsed?.rows.some((r) => r.priceKop !== undefined);

  return (
    <>
      <Card>
        <h2>Файл прейскуранта</h2>
        <p>
          Скачайте прейскурант, заполните пустые ячейки и загрузите обратно. Услуга находится по коду, а без кода — по названию. Пустая ячейка ничего не стирает. Подходит и файл клиники «Услуги доступка».
        </p>
        <div className={s.grid}>
          <TextField
            label="Файл .xlsx или .csv"
            type="file"
            accept=".xlsx,.csv"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              // Тот же файл после правки в Excel должен выбираться снова.
              e.target.value = '';
              if (f) void choose(f);
            }}
          />
          <TextField
            label="Цены действуют с"
            type="date"
            min={today}
            value={pricesFrom}
            disabled={busy}
            onChange={(e) => {
              setPricesFrom(e.target.value);
              if (file) void run(() => check(file, e.target.value));
            }}
          />
        </div>
        <div className={s.formActions}>
          <Button onClick={download}>Скачать прейскурант (.xlsx)</Button>
        </div>
      </Card>

      {parsed && parsed.problems.length > 0 && (
        <Callout tone="danger" role="alert" title={`«${file.name}» не загружен: исправьте файл`}>
          <ul className={s.list}>
            {parsed.problems.map((p, i) => (
              <li key={i}>
                Строка {p.row}: {p.text}
              </li>
            ))}
          </ul>
        </Callout>
      )}
      {parsed && parsed.ignored.length > 0 && <Callout tone="info">Эти столбцы не загружаются: {parsed.ignored.map((x) => `«${x}»`).join(', ')}.</Callout>}

      {preview && (
        <>
          <div className={s.toolbar}>
            <strong>
              «{file?.name}»: новых {count('create')}, изменится {count('update')}, без изменений {count('same')}, ошибок {count('error')}
            </strong>
            <div className={s.toolbarEnd}>
              <Button
                variant="primary"
                disabled={busy || load.isPending || changes === 0 || count('error') > 0}
                onClick={() =>
                  load.mutate(false, {
                    onSuccess: () => {
                      toast.notify(`Загружено. Новых: ${count('create')}, изменено: ${count('update')}.`);
                      navigate('/pricelist/services');
                    },
                    onError: toast.fail,
                  })
                }
              >
                Загрузить
              </Button>
            </div>
          </div>
          {count('error') > 0 && (
            <Callout tone="danger" role="alert">
              Пока в файле есть ошибки, не загрузится ни одна строка.
            </Callout>
          )}
          {!hasPrices && <Callout tone="warn">В файле нет цен. Новые услуги останутся черновиками, пока цены не назначены.</Callout>}
          {preview.newCategories.length > 0 && <Callout tone="info">Будут созданы разделы: {preview.newCategories.join(', ')}. Направление укажите на вкладке «Разделы».</Callout>}
          <Table caption="Что изменится">
            <thead>
              <tr>
                <th>Строка</th>
                <th>Услуга</th>
                <th>Действие</th>
                <th>Подробности</th>
              </tr>
            </thead>
            <tbody>
              {[...preview.rows]
                .sort((a, b) => Number(b.action === 'error') - Number(a.action === 'error') || a.row - b.row)
                .map((r) => (
                  <tr key={r.row}>
                    <td>{r.row}</td>
                    <td>{r.name}</td>
                    <td>
                      <Badge tone={ACTION[r.action].tone}>{ACTION[r.action].label}</Badge>
                    </td>
                    <td>
                      {r.notes.join('; ')}
                      {remarks.get(r.row)?.map((t) => (
                        <span key={t} className={s.muted}>
                          {t}
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
            </tbody>
          </Table>
        </>
      )}
    </>
  );
}
