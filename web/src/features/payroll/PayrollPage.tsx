import { useNavigate, useParams } from 'react-router';
import { PageHeader, TabPanel, Tabs } from '../../ui';
import shared from '../shared/backoffice.module.css';
import { SchemesTab } from './SchemesTab';
import { SheetTab } from './SheetTab';

const TABS = { schemes: 'Схемы оплаты', sheet: 'Расчёт за месяц' };
type Tab = keyof typeof TABS;

/** ЗП: как считать зарплату каждой должности и сам расчёт. Весь раздел закрыт правом payroll.manage. */
export function PayrollPage() {
  const params = useParams();
  const navigate = useNavigate();
  const tab: Tab = params.tab === 'sheet' ? 'sheet' : 'schemes';
  return (
    <>
      <PageHeader title="Зарплата" />
      <Tabs label="Раздел зарплаты" idPrefix="pay" value={tab} onChange={(t) => navigate(`/payroll/${t}`, { replace: true })} tabs={(Object.keys(TABS) as Tab[]).map((value) => ({ value, label: TABS[value] }))} />
      <TabPanel idPrefix="pay" value={tab}>
        <div className={shared.panel}>{tab === 'schemes' ? <SchemesTab /> : <SheetTab />}</div>
      </TabPanel>
    </>
  );
}
