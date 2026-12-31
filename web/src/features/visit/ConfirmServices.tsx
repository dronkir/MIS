import { formatKop } from '../../domain/money';
import { Button, Modal, numClass, Table } from '../../ui';
import s from './visit.module.css';

interface Row {
  key: string;
  name: string;
  tooth?: string;
  qty: number;
  priceKop: number;
}

/** Последняя проверка перед оплатой: после неё услуги не изменить, а деньги возвращает только управляющая. */
export function ConfirmServices({ patientName, services, totalKop, busy, onConfirm, onClose }: { patientName: string; services: Row[]; totalKop: number; busy: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal open title="Проверьте услуги вместе с пациентом" onClose={onClose}>
      <p>{patientName}. После оплаты услуги изменить нельзя, ошибку исправит только возврат у управляющей.</p>
      <Table caption="Услуги к оплате">
        <thead>
          <tr>
            <th>Зуб</th>
            <th>Услуга</th>
            <th className={numClass}>Сумма</th>
          </tr>
        </thead>
        <tbody>
          {services.map((x) => (
            <tr key={x.key}>
              <td>{x.tooth || '—'}</td>
              <td>
                {x.name}
                {x.qty > 1 && ` × ${x.qty}`}
              </td>
              <td className={numClass}>{formatKop(x.priceKop * x.qty)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2}>
              <b>Итого, услуг: {services.length}</b>
            </td>
            <td className={numClass}>
              <b>{formatKop(totalKop)}</b>
            </td>
          </tr>
        </tfoot>
      </Table>
      <div className={s.confirmActions}>
        <Button variant="primary" disabled={busy} onClick={onConfirm}>
          Всё верно, к оплате
        </Button>
        <Button autoFocus onClick={onClose}>
          Исправить услуги
        </Button>
      </div>
    </Modal>
  );
}
