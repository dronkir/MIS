import { allCounted, INVENTORY_STATUS, inventoryDiff, lineDiff, type Inventory, type Material, unitsValue } from '../../domain/materials';
import { formatKop } from '../../domain/money';
import { formatDate } from '../../domain/time';
import s from './InventorySheet.module.css';

/**
 * Печать инвентаризации. Пока посчитано не всё, печатается пустой бланк без учётных остатков, с ним идут к шкафу.
 * После подсчёта — ведомость с расхождениями и подписями; суммы только тем, кому видны цены.
 */
export function InventorySheet({ inv, warehouse, materials }: { inv: Inventory; warehouse: string; materials: Material[] }) {
  const blank = !allCounted(inv.lines);
  const diff = inventoryDiff(inv);
  const priced = !blank && diff.shortKop !== undefined;
  const foundKop = unitsValue(inv.found, materials);
  return (
    <article className={s.sheet} aria-label={blank ? 'Бланк для подсчёта' : 'Инвентаризационная ведомость'}>
      <p className={s.org}>[НАИМЕНОВАНИЕ КЛИНИКИ]</p>
      <h1>
        {blank ? 'Бланк для подсчёта материалов' : 'Инвентаризационная ведомость материалов'} № {inv.number} от {formatDate(inv.date)}
      </h1>
      <p>
        Склад: {warehouse}; ответственный: {inv.responsible}{!blank && `; статус: ${INVENTORY_STATUS[inv.status].label.toLowerCase()}`}
      </p>
      <table>
        <thead>
          <tr>
            <th>№</th>
            <th>Материал</th>
            <th>Характеристики</th>
            <th>Ед.</th>
            {!blank && <th>По учёту</th>}
            <th>По факту</th>
            {!blank && <th>Расхождение</th>}
            {priced && <th>На сумму</th>}
          </tr>
        </thead>
        <tbody>
          {inv.lines.map((l, n) => {
            const m = materials.find((x) => x.id === l.materialId);
            const delta = lineDiff(l) ?? 0;
            return (
              <tr key={l.materialId}>
                <td>{n + 1}</td>
                <td>{m?.name}</td>
                <td>{m?.specs ?? '—'}</td>
                <td>{m?.unit}</td>
                {!blank && <td className={s.num}>{l.expectedQty}</td>}
                <td className={blank ? s.fill : s.num}>{blank ? '' : l.countedQty}</td>
                {!blank && <td className={s.num}>{delta === 0 ? '—' : delta > 0 ? `+${delta}` : `−${-delta}`}</td>}
                {priced && <td className={s.num}>{l.diffKop ? formatKop(l.diffKop) : '—'}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {(blank || inv.found.length > 0) && (
        <>
          <h2>Найдено сверх учёта</h2>
          <table>
            <thead>
              <tr>
                <th>№</th>
                <th>Материал</th>
                <th>Характеристики</th>
                <th>Ед.</th>
                <th>Количество</th>
              </tr>
            </thead>
            <tbody>
              {inv.found.map((f, n) => {
                const m = materials.find((x) => x.id === f.materialId);
                return (
                  <tr key={f.id}>
                    <td>{n + 1}</td>
                    <td>{m?.name}</td>
                    <td>{m?.specs ?? '—'}</td>
                    <td>{m?.unit}</td>
                    <td className={s.num}>{f.qty}</td>
                  </tr>
                );
              })}
              {/* Пустые строки, чтобы вписать находки от руки у шкафа. */}
              {blank &&
                [1, 2, 3].map((n) => (
                  <tr key={n}>
                    <td className={s.blankRow}>{inv.found.length + n}</td>
                    <td />
                    <td />
                    <td />
                    <td className={s.fill} />
                  </tr>
                ))}
            </tbody>
          </table>
        </>
      )}
      {!blank && (
        <p>
          Не хватает, позиций: {diff.short}
          {priced && ` на ${formatKop(diff.shortKop!)}`}. Лишнее, позиций: {diff.over}
          {priced && ` на ${formatKop(diff.overKop!)}`}.
          {inv.found.length > 0 && ` Найдено сверх учёта, позиций: ${inv.found.length}${priced && foundKop ? ` на ${formatKop(foundKop)}` : ''}.`}
        </p>
      )}
      <div className={s.signs}>
        {(blank ? ['Считал'] : ['Ответственный', 'Считал']).map((who) => (
          <div key={who}>
            <span className={s.line} />
            {who}: подпись, расшифровка, дата
          </div>
        ))}
      </div>
    </article>
  );
}
