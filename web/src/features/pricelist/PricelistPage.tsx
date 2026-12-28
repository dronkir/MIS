import { useNavigate, useParams } from 'react-router';
import { useSession } from '../../app/session';
import { DATA_SOURCE } from '../../data/api';
import { fatal } from '../../data/connection';
import { usePricelist } from '../../data/queries';
import { Callout, ErrorState, Loading, PageHeader, TabPanel, Tabs } from '../../ui';
import s from '../shared/backoffice.module.css';
import { CategoriesTab } from './CategoriesTab';
import { DirectoriesTab } from './DirectoriesTab';
import { ImportTab } from './ImportTab';
import { PriceView } from './PriceView';
import { ServicesTab } from './ServicesTab';

const TABS = { services: 'Услуги', categories: 'Разделы', import: 'Загрузка из Excel', directories: 'Справочники' };
type Tab = keyof typeof TABS;

/** ПРС, АДМ-02: услуги, цены с даты, импорт, причины отмен, источники, МКБ-10. Меняет управляющая (pricelist.manage), остальные смотрят. */
export function PricelistPage() {
  const { can } = useSession();
  return (
    <>
      <PageHeader title="Услуги и цены" />
      {DATA_SOURCE === 'demo' && (
        <Callout tone="warn">Услуги, разделы и состав взяты из файла клиники. Цен и кодов в нём нет, на стенде они условные. Длительность по умолчанию 60 минут.</Callout>
      )}
      {can('pricelist.manage') ? <Manage /> : <PriceView />}
    </>
  );
}

function Manage() {
  const data = usePricelist();
  const params = useParams();
  const navigate = useNavigate();
  const tab: Tab = params.tab && params.tab in TABS ? (params.tab as Tab) : 'services';

  if (data.isLoading) return <Loading />;
  if (fatal(data.error) || !data.data) return <ErrorState error={data.error} />;
  const view = data.data;

  return (
    <>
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
