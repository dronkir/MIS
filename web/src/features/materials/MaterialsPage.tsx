import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { fatal } from '../../data/connection';
import { useMaterials } from '../../data/queries';
import { Empty, ErrorState, Loading, PageHeader, TabPanel, Tabs } from '../../ui';
import s from '../shared/backoffice.module.css';
import { MovesTab } from './MovesTab';
import { OrdersTab } from './OrdersTab';
import { StockTab } from './StockTab';
import { SuppliesTab } from './SuppliesTab';

const TABS = { stock: 'Склады', orders: 'Заказы', supplies: 'Поступления', moves: 'Перемещения' };
type Tab = keyof typeof TABS;

/** Что открыть на соседней вкладке: форма приёмки по заказу или заказ недостающего. */
export interface Handoff {
  orderLines?: { materialId: string; packs: number }[];
  receiveOrderId?: string;
}

/** МАТ: склады, заказы, поступления, перемещения. Управляющая и ассистент (materials.manage). */
export function MaterialsPage() {
  const data = useMaterials();
  const params = useParams();
  const navigate = useNavigate();
  const [handoff, setHandoff] = useState<Handoff>({});
  const tab: Tab = params.tab && params.tab in TABS ? (params.tab as Tab) : 'stock';
  const go = (t: Tab, h: Handoff = {}) => {
    setHandoff(h);
    navigate(`/materials/${t}`, { replace: true });
  };

  if (data.isLoading) return <Loading />;
  if (fatal(data.error) || !data.data) return <ErrorState error={data.error} />;
  const view = data.data;
  const waiting = view.orders.filter((o) => o.status === 'review').length;

  return (
    <>
      <PageHeader title="Материалы" />
      <Tabs
        label="Раздел материалов"
        idPrefix="mat"
        value={tab}
        onChange={(t) => go(t)}
        tabs={(Object.keys(TABS) as Tab[]).map((value) => ({ value, label: value === 'orders' && waiting > 0 ? `${TABS[value]} (${waiting} на согласовании)` : TABS[value] }))}
      />
      <TabPanel idPrefix="mat" value={tab}>
        <div className={s.panel}>
          {view.materials.length === 0 && <Empty>Справочник материалов пуст: добавьте первый материал.</Empty>}
          {tab === 'stock' && <StockTab view={view} onOrder={(orderLines) => go('orders', { orderLines })} />}
          {tab === 'orders' && <OrdersTab view={view} initialLines={handoff.orderLines} onReceive={(receiveOrderId) => go('supplies', { receiveOrderId })} />}
          {tab === 'supplies' && <SuppliesTab view={view} orderId={handoff.receiveOrderId} />}
          {tab === 'moves' && <MovesTab view={view} />}
        </div>
      </TabPanel>
    </>
  );
}
