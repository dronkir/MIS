import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { fatal } from '../../data/connection';
import { useMaterials } from '../../data/queries';
import { Empty, ErrorState, Loading, PageHeader, TabPanel, Tabs } from '../../ui';
import s from '../shared/backoffice.module.css';
import { InventoryDoc } from './InventoryDoc';
import { InventoryTab } from './InventoryTab';
import { MovesTab } from './MovesTab';
import { OrdersTab } from './OrdersTab';
import { ReceiptDoc } from './ReceiptDoc';
import { StockTab } from './StockTab';
import { SuppliesTab } from './SuppliesTab';
import { WriteoffDoc } from './WriteoffDoc';

const TABS = { stock: 'Склады', orders: 'Заказы', supplies: 'Поступления', moves: 'Перемещения', inventory: 'Инвентаризация' };
type Tab = keyof typeof TABS;

/** Что открыть на соседней вкладке: форма приёмки по заказу или заказ недостающего. */
export interface Handoff {
  orderLines?: { materialId: string; packs: number }[];
  receiveOrderId?: string;
}

/** МАТ: склады, заказы, поступления, перемещения, инвентаризация. Управляющая и ассистент (materials.manage). */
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
  const label = (t: Tab) => {
    const orders = view.orders.filter((o) => o.status === 'review').length;
    const counts = view.inventories.filter((i) => i.status === 'draft').length;
    if (t === 'orders' && orders > 0) return `${TABS[t]} (${orders} на согласовании)`;
    if (t === 'inventory' && counts > 0) return `${TABS[t]} (${counts} в работе)`;
    return TABS[t];
  };
  if (tab === 'supplies' && params.docId) return <ReceiptDoc key={params.docId} view={view} id={params.docId} />;
  if (tab === 'moves' && params.docId) return <WriteoffDoc view={view} id={params.docId} />;
  if (tab === 'inventory' && params.docId) return <InventoryDoc key={params.docId} view={view} id={params.docId} />;

  return (
    <>
      <PageHeader title="Материалы" />
      <Tabs
        label="Раздел материалов"
        idPrefix="mat"
        value={tab}
        onChange={(t) => go(t)}
        tabs={(Object.keys(TABS) as Tab[]).map((value) => ({ value, label: label(value) }))}
      />
      <TabPanel idPrefix="mat" value={tab}>
        <div className={s.panel}>
          {view.materials.length === 0 && <Empty>Справочник материалов пуст: добавьте первый материал.</Empty>}
          {tab === 'stock' && <StockTab view={view} onOrder={(orderLines) => go('orders', { orderLines })} />}
          {tab === 'orders' && <OrdersTab view={view} initialLines={handoff.orderLines} onReceive={(receiveOrderId) => go('supplies', { receiveOrderId })} />}
          {tab === 'supplies' && <SuppliesTab view={view} orderId={handoff.receiveOrderId} />}
          {tab === 'moves' && <MovesTab view={view} />}
          {tab === 'inventory' && <InventoryTab view={view} />}
        </div>
      </TabPanel>
    </>
  );
}
