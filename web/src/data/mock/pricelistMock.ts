import { cleanNmu, type Direction, type ImportResult, type ImportRow, missingOf, NMU_CODE, type PricelistService, type ServiceCategory, type ServiceInput } from '../../domain/pricelist';
import { DENTAL_ICD10 } from '../../domain/pricelistFile';
import { formatKop } from '../../domain/money';
import { OTHER_CATEGORY } from '../../domain/services';
import { SPECIALTIES } from '../../domain/staff';
import { formatDate } from '../../domain/time';
import type { IdsKind, Permission, Service } from '../../domain/types';
import { ApiError, type CancelReason, type LeadSource, type PricelistApi } from '../contract';
import * as fx from './fixtures';

/**
 * Демо-сервер прейскуранта и справочников. Правила те же, что в backend/src/modules/pricelist.
 * Остальное демо читает fx.services и fx.icd10, поэтому после каждого изменения они обновляются на месте.
 */
interface Ctx {
  require: (p: Permission) => void;
  audit: (action: string, details: string) => void;
  nextId: (prefix: string) => string;
  delay: <T>(v: T) => Promise<T>;
  who: () => string;
}
type Row = Omit<PricelistService, 'priceKop' | 'missing' | 'warnings'>;
/** С этой даты стоят условные цены демо: в файле клиники цен нет. Назначенная на экране цена их сменит. */
const DEMO_PRICE_FROM = '2027-01-01';
interface Db {
  services: Row[];
  categories: ServiceCategory[];
  cancelReasons: CancelReason[];
  leadSources: LeadSource[];
  waitlistTaskTypes: LeadSource[];
  waitlistRemoveReasons: LeadSource[];
}

const invalid = (message: string) => new ApiError('VALIDATION', message);
const same = (a?: string, b?: string) => a !== undefined && a.toLowerCase() === b?.toLowerCase();
const BY_KIND: Record<IdsKind, Direction> = { therapy: 'therapy', endo: 'therapy', surgery: 'surgery', ortho: 'ortho', hygiene: 'hygiene' };
const LABELS: [keyof ServiceInput, string][] = [
  ['code', 'код'],
  ['name', 'название'],
  ['categoryId', 'раздел'],
  ['nmuCode', 'код НМУ'],
  ['durationMin', 'длительность'],
  ['idsKind', 'вид вмешательства'],
  ['specialty', 'специализация'],
  ['consultation', 'признак консультации'],
  ['summary', 'кратко для пациента'],
  ['doctorNote', 'подсказка врачу'],
  ['includes', 'состав'],
];

function seed(): Db {
  const categories: ServiceCategory[] = [];
  const services = fx.services.map(({ category: name = OTHER_CATEGORY, consultation = false, includes = [], priceKop, archived: _, ...s }): Row => {
    let c = categories.find((x) => x.name === name);
    if (!c) {
      c = { id: `cat-${categories.length + 1}`, name, direction: name === OTHER_CATEGORY ? undefined : name.startsWith('Имплантация') ? 'implant' : BY_KIND[s.idsKind] };
      categories.push(c);
    }
    return { ...s, version: 1, state: 'active', categoryId: c.id, consultation, includes: [...includes], prices: [{ from: DEMO_PRICE_FROM, priceKop }] };
  });
  const reason = (id: string, name: string, forCancel = true, forReschedule = true): CancelReason => ({ id, name, active: true, forCancel, forReschedule });
  return {
    services,
    categories,
    cancelReasons: [
      reason('cr-1', 'Просьба пациента'),
      reason('cr-2', 'Болезнь пациента', true, false),
      reason('cr-3', 'Болезнь врача'),
      reason('cr-4', 'Изменение графика клиники', false, true),
      reason('cr-5', 'Ошибка записи'),
      reason('cr-6', 'Другое'),
    ],
    waitlistTaskTypes: ['Первичный приём', 'Продолжение лечения', 'Перенос отменённого визита', 'Профосмотр и гигиена', 'Перезвонить пациенту', 'Другое'].map((name, i) => ({ id: `wt-${i + 1}`, name, active: true })),
    waitlistRemoveReasons: ['Записался сам', 'Передумал', 'Не дозвонились', 'Лечится в другой клинике', 'Не подошло время или врач', 'Ошибка или дубль', 'Другое'].map((name, i) => ({ id: `wr-${i + 1}`, name, active: true })),
    leadSources: ['Звонок', 'Сайт', 'Мобильное приложение', 'Лично'].map((name, i) => ({ id: `ls-${i + 1}`, name, active: true })),
  };
}

export function createPricelistMock({ require, audit, nextId, delay, who }: Ctx) {
  let db = seed();

  const priceOn = (s: Row, date: string) => s.prices.find((p) => p.from <= date)?.priceKop;
  const view = (s: Row): PricelistService => {
    const priceKop = priceOn(s, fx.DEMO_TODAY);
    const demoPrice = s.prices.find((p) => p.from <= fx.DEMO_TODAY)?.from === DEMO_PRICE_FROM;
    return {
      ...s,
      priceKop,
      missing: missingOf(s, priceKop),
      warnings: [demoPrice && 'цена условная', !s.nmuCode && 'нет кода НМУ', s.includes.length === 0 && 'не заполнен состав', !db.categories.find((c) => c.id === s.categoryId)?.direction && 'у раздела нет направления'].filter((x) => x !== false),
    };
  };
  const byId = (id: string): Row => {
    const s = db.services.find((x) => x.id === id);
    if (!s) throw new ApiError('NOT_FOUND', 'Услуга не найдена.');
    return s;
  };
  const live = (id: string): Row => {
    const s = byId(id);
    if (s.state === 'archived') throw new ApiError('ARCHIVED', 'Услуга в архиве. Сначала верните её.');
    return s;
  };

  const publish = () => {
    const order = new Map(db.categories.map((c, i) => [c.id, i]));
    const next = [...db.services]
      .sort((a, b) => order.get(a.categoryId)! - order.get(b.categoryId)!)
      .map(view)
      .filter((s) => s.state !== 'draft' && s.missing.length === 0)
      .map(
        (s): Service => ({
          id: s.id,
          code: s.code!,
          name: s.name,
          category: db.categories.find((c) => c.id === s.categoryId)!.name,
          durationMin: s.durationMin!,
          priceKop: s.priceKop!,
          idsKind: s.idsKind!,
          specialty: s.specialty,
          consultation: s.consultation,
          summary: s.summary,
          doctorNote: s.doctorNote,
          includes: [...s.includes],
          archived: s.state === 'archived',
        }),
      );
    fx.services.splice(0, fx.services.length, ...next);
  };

  /** Как транзакция: при ошибке или пробном запуске всё остаётся как было. */
  const change = <T>(fn: (log: (text: string) => void) => T, dryRun = false): Promise<T> => {
    require('pricelist.manage');
    const before = structuredClone(db);
    const log: string[] = [];
    try {
      const result = fn((t) => log.push(t));
      if (dryRun) db = before;
      else {
        log.forEach((t) => audit('pricelist', t));
        publish();
      }
      return delay(result);
    } catch (e) {
      db = before;
      throw e;
    }
  };

  const clean = (i: ServiceInput): ServiceInput => {
    const t = (v?: string) => v?.trim().replace(/\s+/g, ' ') || undefined;
    const name = t(i.name);
    if (!name) throw invalid('Укажите название услуги.');
    const nmuCode = i.nmuCode ? cleanNmu(i.nmuCode) || undefined : undefined;
    if (nmuCode && !NMU_CODE.test(nmuCode)) throw invalid('Код НМУ: например A16.07.002 или B01.065.001.');
    if (i.durationMin !== undefined && (!Number.isInteger(i.durationMin) || i.durationMin < 0 || i.durationMin > 480)) throw invalid('Длительность: от 0 до 480 минут.');
    if (!db.categories.some((c) => c.id === i.categoryId)) throw invalid('Выберите раздел.');
    const specialty = t(i.specialty)?.toLowerCase();
    if (specialty && !SPECIALTIES.includes(specialty)) throw invalid('Выберите специализацию из справочника.');
    return {
      code: t(i.code),
      name,
      categoryId: i.categoryId,
      nmuCode,
      durationMin: i.durationMin,
      idsKind: i.idsKind,
      specialty,
      consultation: i.consultation,
      summary: t(i.summary),
      doctorNote: t(i.doctorNote),
      includes: i.includes.map((x) => t(x)).filter((x) => x !== undefined),
    };
  };
  const assertFree = (i: ServiceInput, selfId?: string) => {
    // Код архивной услуги тоже занят: он остаётся в старых документах и отчётах.
    const code = db.services.find((s) => s.id !== selfId && same(i.code, s.code));
    if (code) throw new ApiError('DUPLICATE', `Код ${i.code} уже у услуги «${code.name}»${code.state === 'archived' ? ' в архиве' : ''}.`);
    if (db.services.some((s) => s.id !== selfId && s.state !== 'archived' && same(i.name, s.name))) throw new ApiError('DUPLICATE', 'Услуга с таким названием уже есть.');
  };
  const insert = (i: ServiceInput): Row => {
    const s: Row = { ...i, id: nextId('svc'), version: 1, state: 'draft', prices: [] };
    db.services.push(s);
    return s;
  };
  const save = (s: Row, i: ServiceInput, log: (t: string) => void): string[] => {
    const changed = LABELS.filter(([k]) => JSON.stringify(s[k]) !== JSON.stringify(i[k])).map(([, label]) => label);
    if (changed.length === 0) return [];
    const missing = s.state === 'active' ? missingOf(i, 0) : [];
    if (missing.length > 0) throw new ApiError('INCOMPLETE', `Услуга действует, эти поля нельзя очистить: ${missing.join(', ')}.`);
    log(`«${s.name}», изменено: ${changed.join(', ')}`);
    Object.assign(s, i, { version: s.version + 1 });
    return changed;
  };
  const assertNotPast = (from: string) => {
    if (!from) throw invalid('Укажите дату, с которой действует цена.');
    if (from < fx.DEMO_TODAY) throw invalid('Цену нельзя назначить задним числом: выберите сегодня или будущую дату.');
  };
  const setPrice = (s: Row, priceKop: number, from: string, log: (t: string) => void): string | undefined => {
    const before = priceOn(s, from);
    if (before === priceKop) return undefined;
    s.prices = [...s.prices.filter((p) => p.from !== from), { from, priceKop, who: who() }].sort((a, b) => b.from.localeCompare(a.from));
    const text = `цена ${before === undefined ? '' : `${formatKop(before)} → `}${formatKop(priceKop)} с ${formatDate(from)}`;
    log(`«${s.name}»: ${text}`);
    return text;
  };
  const addCategory = (name: string, direction?: Direction): ServiceCategory => {
    const c = { id: nextId('cat'), name, direction };
    db.categories.push(c);
    return c;
  };

  /** Строка находит услугу по коду, а без кода — по названию. Пустая ячейка ничего не стирает. */
  const importRows = (rows: ImportRow[], pricesFrom: string, log: (t: string) => void): ImportResult => {
    const known = [...db.services];
    const seen = new Map<string, number>();
    const newCategories: string[] = [];
    const one = (r: ImportRow): ImportResult['rows'][number] => {
      const error = (note: string) => ({ row: r.row, name: r.name ?? r.code ?? '', action: 'error' as const, notes: [note] });
      if (!r.name && !r.code) return error('Нет ни кода, ни названия услуги.');
      const byCode = known.find((s) => same(r.code, s.code));
      const byName = known.find((s) => s.state !== 'archived' && same(r.name, s.name));
      if (byName && byCode && byName !== byCode) return error(`Название уже у другой услуги${byName.code ? `, код ${byName.code}` : ''}.`);
      if (byName?.code && r.code && !byCode) return error(`Услуга с таким названием уже есть под кодом ${byName.code}.`);
      const found = byCode ?? byName;
      if (found?.state === 'archived') return error('Услуга в архиве. Сначала верните её.');
      if (!found && !r.name) return error('Кода нет в прейскуранте, а название не указано.');
      if (!found && !r.category) return error('Не указан раздел.');
      for (const key of [r.code && `код ${r.code}`, r.name && `название ${r.name}`, found && `услуга ${found.id}`]) {
        if (!key) continue;
        const first = seen.get(key.toLowerCase());
        if (first !== undefined && first !== r.row) return error(`Повтор строки ${first}.`);
        seen.set(key.toLowerCase(), r.row);
      }
      if (r.specialty && !SPECIALTIES.includes(r.specialty)) return error(`Специализации «${r.specialty}» нет в справочнике.`);

      const notes: string[] = [];
      let category = db.categories.find((c) => same(r.category, c.name));
      if (r.category && !category) {
        category = addCategory(r.category, r.direction);
        newCategories.push(r.category);
      } else if (category && r.direction && r.direction !== category.direction) {
        if (category.direction) return error(`У раздела «${category.name}» уже другое направление. Меняйте его на вкладке «Разделы».`);
        category.direction = r.direction;
        notes.push('направление раздела');
      }
      let input: ServiceInput;
      try {
        input = clean({
          code: found?.code && found === byCode ? found.code : (r.code ?? found?.code),
          name: found && found === byName ? found.name : (r.name ?? found!.name),
          categoryId: category?.id ?? found!.categoryId,
          nmuCode: r.nmuCode ?? found?.nmuCode,
          durationMin: r.durationMin ?? found?.durationMin,
          idsKind: r.idsKind ?? found?.idsKind,
          specialty: r.specialty ?? found?.specialty,
          consultation: r.consultation ?? found?.consultation ?? false,
          summary: r.summary ?? found?.summary,
          doctorNote: r.doctorNote ?? found?.doctorNote,
          includes: r.includes?.length ? r.includes : (found?.includes ?? []),
        });
      } catch (e) {
        return error((e as ApiError).message);
      }
      const s = found ?? insert(input);
      if (found) notes.push(...save(found, input, log));
      else log(`услуга «${input.name}» добавлена импортом, черновик`);
      if (r.priceKop !== undefined) {
        const text = setPrice(s, r.priceKop, pricesFrom, log);
        if (text) notes.push(text);
      }
      if (!found) {
        const missing = missingOf(input, r.priceKop);
        return { row: r.row, name: input.name, action: 'create', notes: missing.length ? [`черновик, не хватает: ${missing.join(', ')}`] : ['заполнена, можно включить'] };
      }
      return { row: r.row, name: input.name, action: notes.length ? 'update' : 'same', notes };
    };
    return { rows: rows.map(one), newCategories };
  };

  /** Новое значение встаёт перед «Другое». */
  const addValue = <T extends LeadSource>(list: T[], value: T) => {
    const name = value.name.trim().replace(/\s+/g, ' ');
    if (!name) throw invalid('Укажите название.');
    const twin = list.find((x) => same(x.name, name));
    if (twin) throw new ApiError('DUPLICATE', twin.active ? 'Такое значение уже есть.' : 'Такое значение есть среди выключенных: включите его.');
    const other = list.findIndex((x) => x.name === 'Другое');
    list.splice(other < 0 ? list.length : other, 0, { ...value, name });
  };
  const setActive = (list: LeadSource[], id: string, active: boolean, log: (t: string) => void) => {
    const x = list.find((v) => v.id === id);
    if (!x) throw new ApiError('NOT_FOUND', 'Значение не найдено.');
    x.active = active;
    log(`«${x.name}» ${active ? 'включено' : 'выключено'}`);
  };

  const keepOne = (list: LeadSource[]) => {
    if (!list.some((x) => x.active)) throw new ApiError('LAST_VALUE', 'Хотя бы одно значение должно остаться: без него задачу не внести и не снять.');
  };

  const api: PricelistApi = {
    async pricelist() {
      require('pricelist.manage');
      const { categories, cancelReasons, leadSources, waitlistTaskTypes, waitlistRemoveReasons } = structuredClone(db);
      return delay({ categories, cancelReasons, leadSources, waitlistTaskTypes, waitlistRemoveReasons, services: structuredClone(db.services.map(view)), icd10Count: fx.icd10.length });
    },
    createService: async (input) =>
      change((log) => {
        const i = clean(input);
        assertFree(i);
        log(`услуга «${i.name}» добавлена черновиком`);
        return { id: insert(i).id };
      }),
    updateService: async (id, version, input) =>
      change((log) => {
        const s = live(id);
        if (s.version !== version) throw new ApiError('VERSION_CONFLICT', 'Услугу уже изменил другой сотрудник. Обновите экран.');
        const i = clean(input);
        assertFree(i, id);
        save(s, i, log);
      }),
    activateServices: async (ids) =>
      change((log) => {
        for (const id of ids) {
          const s = byId(id);
          if (s.state === 'active') continue;
          const { missing } = view(s);
          if (missing.length > 0) throw new ApiError('INCOMPLETE', `Услугу «${s.name}» нельзя включить. Не хватает: ${missing.join(', ')}.`);
          if (s.state === 'archived') assertFree(s, id);
          log(`услуга «${s.name}» ${s.state === 'archived' ? 'возвращена из архива' : 'включена'}`);
          s.state = 'active';
          s.version++;
        }
      }),
    archiveService: async (id) =>
      change((log) => {
        const s = byId(id);
        if (s.state === 'archived') throw invalid('Услуга уже в архиве.');
        s.state = 'archived';
        s.version++;
        log(`услуга «${s.name}» убрана в архив`);
      }),
    setServicePrice: async (id, priceKop, from) =>
      change((log) => {
        const s = live(id);
        assertNotPast(from);
        if (!Number.isInteger(priceKop) || priceKop < 0) throw invalid('Укажите цену.');
        if (priceKop > 1_000_000_000) throw invalid('Проверьте цену: больше 10 млн ₽.');
        setPrice(s, priceKop, from, log);
      }),
    cancelServicePrice: async (id, from) =>
      change((log) => {
        const s = byId(id);
        if (!s.prices.some((p) => p.from === from)) throw new ApiError('NOT_FOUND', 'Такой цены нет. Обновите экран.');
        if (from <= fx.DEMO_TODAY) throw new ApiError('PRICE_IN_FORCE', 'Цена уже действует, отменить её нельзя. Назначьте новую.');
        s.prices = s.prices.filter((p) => p.from !== from);
        log(`«${s.name}»: отменена цена с ${formatDate(from)}`);
      }),
    saveServiceCategory: async ({ id, name: raw, direction }) =>
      change((log) => {
        const name = raw.trim().replace(/\s+/g, ' ');
        if (!name) throw invalid('Укажите название раздела.');
        if (db.categories.some((c) => c.id !== id && same(c.name, name))) throw new ApiError('DUPLICATE', 'Такой раздел уже есть.');
        if (!id) addCategory(name, direction);
        else Object.assign(db.categories.find((c) => c.id === id)!, { name, direction });
        log(`раздел «${name}» ${id ? 'изменён' : 'добавлен'}`);
      }),
    importPricelist: async ({ rows, pricesFrom, dryRun }) =>
      change((log) => {
        assertNotPast(pricesFrom);
        const result = importRows(rows, pricesFrom, log);
        const bad = result.rows.find((r) => r.action === 'error');
        if (bad && !dryRun) throw new ApiError('IMPORT_ERRORS', `В файле ошибки, ничего не загружено. Строка ${bad.row}: ${bad.notes[0]}`, result);
        return result;
      }, dryRun),
    addCancelReason: async (r) =>
      change((log) => {
        if (!r.forCancel && !r.forReschedule) throw invalid('Отметьте, где показывать причину: при отмене или при переносе.');
        addValue(db.cancelReasons, { ...r, id: nextId('cr'), active: true });
        log(`причина «${r.name}» добавлена`);
      }),
    setCancelReasonActive: async (id, active) =>
      change((log) => {
        setActive(db.cancelReasons, id, active, log);
        const left = db.cancelReasons.filter((x) => x.active);
        if (!left.some((x) => x.forCancel) || !left.some((x) => x.forReschedule)) {
          throw new ApiError('LAST_VALUE', 'Причина обязательна, поэтому хотя бы одна должна остаться и для отмены, и для переноса.');
        }
      }),
    addLeadSource: async (name) =>
      change((log) => {
        addValue(db.leadSources, { id: nextId('ls'), name, active: true });
        log(`источник «${name}» добавлен`);
      }),
    setLeadSourceActive: async (id, active) =>
      change((log) => {
        setActive(db.leadSources, id, active, log);
        if (!db.leadSources.some((x) => x.active)) throw new ApiError('LAST_VALUE', 'Хотя бы один источник должен остаться.');
      }),
    addWaitlistTaskType: async (name) =>
      change((log) => {
        addValue(db.waitlistTaskTypes, { id: nextId('wt'), name, active: true });
        log(`тип задачи листа ожидания «${name}» добавлен`);
      }),
    setWaitlistTaskTypeActive: async (id, active) =>
      change((log) => {
        setActive(db.waitlistTaskTypes, id, active, log);
        keepOne(db.waitlistTaskTypes);
      }),
    addWaitlistRemoveReason: async (name) =>
      change((log) => {
        addValue(db.waitlistRemoveReasons, { id: nextId('wr'), name, active: true });
        log(`причина снятия с листа ожидания «${name}» добавлена`);
      }),
    setWaitlistRemoveReasonActive: async (id, active) =>
      change((log) => {
        setActive(db.waitlistRemoveReasons, id, active, log);
        keepOne(db.waitlistRemoveReasons);
      }),
    importIcd10: async (rows) =>
      change((log) => {
        const foreign = rows.find((r) => !DENTAL_ICD10.test(r.code));
        if (foreign) throw invalid(`Код ${foreign.code} не из стоматологического раздела.`);
        let added = 0;
        let changed = 0;
        const list = new Map(fx.icd10.map((d) => [d.code, d.name]));
        // Рубрика с подрубриками диагнозом не ставится.
        const isRubric = (code: string) => code.length === 3 && (rows.some((r) => r.code.startsWith(`${code}.`)) || [...list.keys()].some((c) => c.startsWith(`${code}.`)));
        for (const r of rows) {
          if (isRubric(r.code)) continue;
          const old = list.get(r.code);
          if (r.active && old === undefined) added++;
          else if (r.active ? old !== r.name : old !== undefined) changed++;
          if (r.active) list.set(r.code, r.name);
          else list.delete(r.code);
        }
        fx.icd10.splice(0, fx.icd10.length, ...[...list].sort(([a], [b]) => a.localeCompare(b)).map(([code, name]) => ({ code, name })));
        log(`МКБ-10: добавлено ${added}, изменено ${changed}`);
        return { available: fx.icd10.length, added, changed };
      }),
  };

  return {
    api,
    /** Действующие причины и источники для общего справочника. */
    lists: () => ({
      cancelReasons: db.cancelReasons.filter((r) => r.active && r.forCancel).map((r) => r.name),
      rescheduleReasons: db.cancelReasons.filter((r) => r.active && r.forReschedule).map((r) => r.name),
      leadSources: db.leadSources.filter((r) => r.active).map((r) => r.name),
      waitlistTaskTypes: db.waitlistTaskTypes.filter((r) => r.active).map((r) => r.name),
      waitlistRemoveReasons: db.waitlistRemoveReasons.filter((r) => r.active).map((r) => r.name),
    }),
  };
}
