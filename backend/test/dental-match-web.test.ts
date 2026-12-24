import { expect, it } from 'vitest';
import * as web from '../../web/src/domain/dental';
import { FDI } from '../src/modules/treatment/teeth';
import { TOOTH_STATUSES } from '../src/modules/treatment/treatment.dto';

it('зубы и состояния те же, что на экране', () => {
  expect(TOOTH_STATUSES).toEqual(web.TOOTH_STATUS_ORDER);
  expect([...FDI]).toEqual([...web.UPPER_JAW, ...web.LOWER_JAW]);
});
