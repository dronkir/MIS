import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { fatal } from '../../data/connection';
import type { IssuedPassword } from '../../data/contract';
import { useStaff } from '../../data/queries';
import { Button, Callout, ErrorState, Loading, Modal, PageHeader, TabPanel, Tabs } from '../../ui';
import shared from '../shared/backoffice.module.css';
import { EmployeesTab } from './EmployeesTab';
import s from './staff.module.css';
import { UsersTab } from './UsersTab';

const TABS = { employees: 'Сотрудники', users: 'Пользователи' };
type Tab = keyof typeof TABS;

/** СОТ: люди в штате и их входы в систему. Только управляющая (staff.manage). */
export function StaffPage() {
  const data = useStaff();
  const params = useParams();
  const navigate = useNavigate();
  const [issued, setIssued] = useState<IssuedPassword>();
  /** Сотрудник, которому выдаём вход: переход с вкладки «Сотрудники». */
  const [grantTo, setGrantTo] = useState<string>();
  const tab: Tab = params.tab === 'users' ? 'users' : 'employees';
  const go = (t: Tab, employeeId?: string) => {
    setGrantTo(employeeId);
    navigate(`/staff/${t}`, { replace: true });
  };

  if (data.isLoading) return <Loading />;
  if (fatal(data.error) || !data.data) return <ErrorState error={data.error} />;

  return (
    <>
      <PageHeader title="Сотрудники" />
      <Tabs label="Раздел сотрудников" idPrefix="staff" value={tab} onChange={(t) => go(t)} tabs={(Object.keys(TABS) as Tab[]).map((value) => ({ value, label: TABS[value] }))} />
      <TabPanel idPrefix="staff" value={tab}>
        <div className={shared.panel}>
          {tab === 'employees' ? (
            <EmployeesTab view={data.data} onIssued={setIssued} onGrant={(id) => go('users', id)} />
          ) : (
            <UsersTab key={grantTo} view={data.data} grantTo={grantTo} onIssued={setIssued} />
          )}
        </div>
      </TabPanel>
      <Modal open={Boolean(issued)} title="Временный пароль" blocking>
        <dl className={s.password}>
          <dt>Логин</dt>
          <dd>{issued?.login}</dd>
          <dt>Пароль</dt>
          <dd>{issued?.password}</dd>
        </dl>
        <Callout tone="warn">Передайте пароль лично. Больше он не покажется. При первом входе сотрудник задаст свой.</Callout>
        <div className={shared.formActions}>
          <Button variant="primary" onClick={() => setIssued(undefined)}>
            Пароль передан
          </Button>
        </div>
      </Modal>
    </>
  );
}
