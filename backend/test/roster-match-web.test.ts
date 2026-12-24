import { expect, it } from 'vitest';
import * as web from '../../web/src/domain/roster';
import * as server from '../src/modules/roster/roster.cells';

it('причины и виды отсутствий те же, что на экране', () => {
  expect(server.CORRECTION_REASONS).toEqual(web.CORRECTION_REASONS);
  expect(server.DISMISS_REASON).toBe(web.DISMISS_REASON);
  expect(server.ABSENCE_KINDS).toEqual(Object.keys(web.ABSENCES));
});
