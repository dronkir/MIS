/**
 * На какие услуги прейскуранта пациент записывается с сайта. Экрана настройки пока нет.
 *
 *   node dist/cli/cabinet.js offer pain К-01      запись «Болит зуб» — это услуга с кодом К-01
 *   node dist/cli/cabinet.js offer pain           закрыть эту запись
 *   node dist/cli/cabinet.js list
 */
import { createDb, type Db } from '../db/database';
import { AuditService } from '../modules/audit/audit.service';
import { OFFERS } from '../modules/cabinet/cabinet.rules';

export async function setOffer(db: Db, code: string | undefined, serviceCode?: string): Promise<string> {
  const rule = OFFERS.find((o) => o.code === code);
  if (!rule) throw new Error(`Вид записи: ${OFFERS.map((o) => `${o.code} (${o.title})`).join(', ')}`);
  return db.transaction().execute(async (trx) => {
    const clinic = await trx.selectFrom('clinic').select('id').orderBy('created_at').limit(1).executeTakeFirstOrThrow();
    await trx.deleteFrom('cabinet_offer').where('clinic_id', '=', clinic.id).where('code', '=', rule.code).execute();
    let summary = `запись с сайта «${rule.title}» закрыта`;
    if (serviceCode) {
      const service = await trx.selectFrom('service').select(['id', 'name', 'is_active', 'default_minutes']).where('clinic_id', '=', clinic.id).where('code', '=', serviceCode).executeTakeFirst();
      if (!service?.is_active) throw new Error(`Действующей услуги с кодом ${serviceCode} в прейскуранте нет`);
      if (!service.default_minutes) throw new Error(`У услуги «${service.name}» нет длительности: на неё нельзя записать`);
      await trx.insertInto('cabinet_offer').values({ clinic_id: clinic.id, code: rule.code, service_id: service.id }).execute();
      summary = `запись с сайта «${rule.title}»: услуга «${service.name}»`;
    }
    await new AuditService(db).write(trx, {}, { action: 'update', entity: 'cabinet_offer', entityId: rule.code, summary });
    return summary;
  });
}

async function main(): Promise<void> {
  const [command, code, serviceCode] = process.argv.slice(2);
  const db = createDb();
  try {
    if (command === 'offer') console.log(await setOffer(db, code, serviceCode));
    else if (command === 'list') {
      const rows = await db.selectFrom('cabinet_offer as o').innerJoin('service as s', 's.id', 'o.service_id').select(['o.code', 's.code as service', 's.name', 's.is_active']).execute();
      for (const o of OFFERS) {
        const r = rows.find((x) => x.code === o.code);
        console.log(`${o.code}\t${o.title}\t${r ? `${r.service} ${r.name}${r.is_active ? '' : ' (услуга не действует)'}` : 'закрыта'}`);
      }
    } else throw new Error('Команда: offer или list');
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}

if (require.main === module) void main();
