import { useState } from 'react';
import { api, DATA_SOURCE } from '../../data/api';
import { fatal } from '../../data/connection';
import { useDevices, useDevicesMutation } from '../../data/queries';
import { type ConnectCode, DEVICE_KIND_LABEL, DEVICE_PATH, type HallDevice, spacedCode } from '../../domain/device';
import { formatDate, hhmm } from '../../domain/time';
import { Badge, Button, Callout, Card, Empty, ErrorState, LinkButton, Loading, Modal, PageHeader, Table, TextField, useToast } from '../../ui';
import shared from '../shared/backoffice.module.css';
import s from './devices.module.css';

const moment = (iso?: string) => (iso ? `${formatDate(iso)} ${hhmm(iso)}` : '—');

/** ТБЛ-08: телевизоры в холле. Они работают без сотрудника, поэтому подключает и отключает их управляющая. */
export function DevicesPage() {
  const list = useDevices();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  /** before — прежнее подключение: по его смене видно, что код ввели. */
  const [issued, setIssued] = useState<ConnectCode & { before?: string }>();
  const [revoking, setRevoking] = useState<HallDevice>();
  const newCode = useDevicesMutation(api.newDeviceCode);
  const revoke = useDevicesMutation(api.revokeDevice);

  if (list.isLoading) return <Loading />;
  if (fatal(list.error) || !list.data) return <ErrorState error={list.error} />;
  const devices = list.data;

  return (
    <>
      <PageHeader title="Устройства в холле" />
      <div className={shared.panel}>
        <div className={shared.toolbar}>
          <span className={shared.muted}>Подключённый телевизор показывает только табло. Войти с него в систему или увидеть данные пациентов нельзя.</span>
          <div className={shared.toolbarEnd}>
            <Button variant="primary" disabled={adding} onClick={() => setAdding(true)}>
              + Телевизор
            </Button>
          </div>
        </div>
        {adding && (
          <NewDevice
            onDone={(code) => {
              setAdding(false);
              setIssued(code);
            }}
          />
        )}
        {devices.length === 0 ? (
          !adding && <Empty>Телевизор ещё не подключён. Добавьте его и введите на нём код.</Empty>
        ) : (
          <Table caption="Устройства в холле">
            <thead>
              <tr>
                <th>Название</th>
                <th>Что показывает</th>
                <th>Состояние</th>
                <th>Последняя связь</th>
                <th>
                  <span className="visually-hidden">Действия</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.id}>
                  <td>
                    <span className={shared.strong}>{d.name}</span>
                  </td>
                  <td>{DEVICE_KIND_LABEL[d.kind]}</td>
                  <td>{!d.connected ? <Badge tone="warn">Ждёт код</Badge> : d.online ? <Badge tone="ok">Работает</Badge> : <Badge tone="danger">Нет связи</Badge>}</td>
                  <td>{moment(d.lastSeenAt)}</td>
                  <td>
                    <div className={shared.rowActions}>
                      <Button
                        disabled={newCode.isPending}
                        aria-label={`Новый код: ${d.name}`}
                        onClick={() => newCode.mutate(d.id, { onSuccess: (code) => setIssued({ ...code, before: d.connectedAt }), onError: toast.fail })}
                      >
                        {d.connected ? 'Подключить заново' : 'Новый код'}
                      </Button>
                      <Button variant="danger" aria-label={`Отключить: ${d.name}`} onClick={() => setRevoking(d)}>
                        Отключить
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
      {issued && <CodeModal issued={issued} device={devices.find((d) => d.id === issued.id)} onClose={() => setIssued(undefined)} />}
      <Modal open={Boolean(revoking)} title={`Отключить «${revoking?.name}»?`} onClose={() => setRevoking(undefined)}>
        <p>Табло на этом экране погаснет сразу. Чтобы вернуть его, понадобится добавить телевизор снова.</p>
        <div className={shared.formActions}>
          <Button
            variant="danger"
            disabled={revoke.isPending}
            onClick={() =>
              revoke.mutate(revoking!.id, {
                onSuccess: () => {
                  setRevoking(undefined);
                  toast.notify('Устройство отключено.');
                },
                onError: toast.fail,
              })
            }
          >
            Отключить
          </Button>
          <Button variant="ghost" onClick={() => setRevoking(undefined)}>
            Отмена
          </Button>
        </div>
      </Modal>
    </>
  );
}

function NewDevice({ onDone }: { onDone: (code?: ConnectCode) => void }) {
  const toast = useToast();
  const [name, setName] = useState('Телевизор в холле');
  const create = useDevicesMutation((n: string) => api.createDevice('board', n));
  return (
    <Card accent aria-labelledby="device-form">
      <h2 id="device-form">Новый телевизор</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(name, { onSuccess: onDone, onError: toast.fail });
        }}
      >
        <div className={shared.grid}>
          <TextField label="Название *" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus hint="Чтобы отличать экраны, если их станет несколько." />
        </div>
        <div className={shared.formActions}>
          <Button type="submit" variant="primary" disabled={!name.trim() || create.isPending}>
            Получить код
          </Button>
          <Button variant="ghost" onClick={() => onDone()}>
            Отмена
          </Button>
        </div>
      </form>
    </Card>
  );
}

function CodeModal({ issued, device, onClose }: { issued: ConnectCode & { before?: string }; device?: HallDevice; onClose: () => void }) {
  if (device?.connected && device.connectedAt !== issued.before) {
    return (
      <Modal open title="Телевизор подключён" onClose={onClose}>
        <p>На экране «{device.name}» открылось табло.</p>
        <div className={shared.formActions}>
          <Button variant="primary" onClick={onClose}>
            Готово
          </Button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal open title="Код подключения" onClose={onClose}>
      <ol className={s.steps}>
        <li>
          Откройте на телевизоре браузер и адрес <b className={s.address}>{DATA_SOURCE === 'demo' ? `адрес-клиники${DEVICE_PATH}` : `${window.location.origin}${DEVICE_PATH}`}</b>
        </li>
        <li>
          Введите код
          <output className={s.code}>{spacedCode(issued.code)}</output>
        </li>
      </ol>
      <Callout tone="info">Код действует {issued.validMin} минут и подходит один раз.</Callout>
      <div className={shared.formActions}>
        {DATA_SOURCE === 'demo' && (
          <LinkButton variant="primary" to={DEVICE_PATH}>
            Демо: открыть экран телевизора
          </LinkButton>
        )}
        <Button onClick={onClose}>Закрыть</Button>
      </div>
    </Modal>
  );
}
