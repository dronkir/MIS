import { useNavigate, useParams } from 'react-router';
import { fatal } from '../../data/connection';
import { usePricelist } from '../../data/queries';
import { ErrorState, Loading, PageHeader, TabPanel, Tabs } from '../../ui';
import s from '../shared/backoffice.module.css';
import { CategoriesTab } from './CategoriesTab';
import { DirectoriesTab } from './DirectoriesTab';
import { ImportTab } from './ImportTab';
import { ServicesTab } from './ServicesTab';

const TABS = { services: 'Услуги и цены', categories: 'Разделы', import: 'Загрузка из Excel', directories: 'Справочники' };
type Tab = keyof typeof TABS;

/** ПРС, АДМ-02: услуги, цены с даты, импорт, причины отмен, источники, МКБ-10. Только управляющая (pricelist.manage). */
export function PricelistPage() {
  const data = usePricelist();
  const params = useParams();
  const navigate = useNavigate();
  const tab: Tab = params.tab && params.tab in TABS ? (params.tab as Tab) : 'services';

  if (data.isLoading) return <Loading />;
  if (fatal(data.error) || !data.data) return <ErrorState error={data.error} />;
  const view = data.data;

  return (
    <>
      <PageHeader title="Прейскурант" />
      <Tabs
        label="Раздел прейскуранта"
        idPrefix="price"
        value={tab}
        onChange={(t) => navigate(`/pricelist/${t}`, { replace: true })}
        tabs={(Object.keys(TABS) as Tab[]).map((value) => ({ value, label: TABS[value] }))}
      />
      <TabPanel idPrefix="price" value={tab}>
        <div className={s.panel}>
          {tab === 'services' && <ServicesTab view={view} />}
          {tab === 'categories' && <CategoriesTab view={view} />}
          {tab === 'import' && <ImportTab view={view} />}
          {tab === 'directories' && <DirectoriesTab view={view} />}
        </div>
      </TabPanel>
    </>
  );
}
