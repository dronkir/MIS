import { PAYMENT_LABEL, STATUS_LABEL, type PaymentState } from '../../domain/appointment';
import type { AppointmentStatus } from '../../domain/types';
import { Badge, type Tone } from '../../ui';

const STATUS_TONE: Record<AppointmentStatus, Tone> = {
  booked: 'neutral',
  confirmed: 'info',
  arrived: 'teal',
  in_chair: 'purple',
  completed: 'ok',
  no_show: 'warn',
  cancelled: 'neutral',
};

const PAYMENT_TONE: Record<PaymentState, Tone> = {
  none: 'neutral',
  unpaid: 'warn',
  partial: 'warn',
  paid: 'ok',
  credited: 'danger',
};

export function StatusBadge({ status }: { status: AppointmentStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

/** Признак оплаты показываем только у завершённых визитов и только когда есть что платить. */
export function PaymentBadge({ status, payment }: { status: AppointmentStatus; payment: PaymentState }) {
  if (status !== 'completed' || payment === 'none') return null;
  return <Badge tone={PAYMENT_TONE[payment]}>{PAYMENT_LABEL[payment]}</Badge>;
}
