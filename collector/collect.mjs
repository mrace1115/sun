// Daily collector: Korail run plan (future ~1 month) + per-stop run info (past) -> data/*.json
// Usage: KORAIL_KEY=... node collector/collect.mjs [outDir]
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const KEY = process.env.KORAIL_KEY;
if (!KEY) throw new Error('KORAIL_KEY env missing');
const BASE = 'https://apis.data.go.kr/B551457/run/v2';
const OUT = process.argv[2] || 'data';
const BACKFILL_DAYS = 14; // first run: build stop templates from the last two weeks

const kstDay = (ms = Date.now()) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
const addDays = (ymd, n) => {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6) + n));
  return d.toISOString().slice(0, 10).replace(/-/g, '');
};
// "2026-12-18 05:29:00.0" -> minutes from 00:00 of run day (can exceed 1440 after midnight)
const toMin = (dt, ymd) => {
  if (!dt) return null;
  const day = Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6));
  const t = Date.UTC(+dt.slice(0, 4), +dt.slice(5, 7) - 1, +dt.slice(8, 10), +dt.slice(11, 13), +dt.slice(14, 16));
  return Math.round((t - day) / 60000);
};

async function call(op, ymd, pageNo) {
  const url = `${BASE}/${op}?serviceKey=${KEY}&returnType=JSON&numOfRows=1000&pageNo=${pageNo}` +
    `&${encodeURIComponent('cond[run_ymd::EQ]')}=${ymd}`;
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
      const j = await res.json();
      if (j.response?.header?.resultCode !== '0') throw new Error(JSON.stringify(j).slice(0, 300));
      return j.response.body;
    } catch (e) {
      if (i >= 3) throw new Error(`${op} ${ymd} p${pageNo}: ${e.message}`);
      await new Promise(r => setTimeout(r, 2000 * 2 ** i));
    }
  }
}

async function fetchDay(op, ymd) {
  const rows = [];
  for (let p = 1; ; p++) {
    const b = await call(op, ymd, p);
    rows.push(...[].concat(b.items?.item || []));
    if (rows.length >= b.totalCount || !b.items?.item) return rows;
  }
}

const readJson = async (f, dflt) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return dflt; } };

const today = kstDay();
await mkdir(OUT, { recursive: true });
const meta = await readJson(`${OUT}/meta.json`, {});
if (process.env.GITHUB_EVENT_NAME === 'schedule' && meta.updated && kstDay(Date.parse(meta.updated)) === today) {
  console.log('already collected today');
  process.exit(0);
}

// 1) Plan: today .. until the API runs out (about one month ahead)
const plan = {};
for (let d = today; ; d = addDays(d, 1)) {
  const rows = await fetchDay('travelerTrainRunPlan2', d);
  if (!rows.length) break;
  // [trn_no, dep_stn_cd, dep_stn_nm, arr_stn_cd, arr_stn_nm, depMin, arrMin]
  plan[d] = rows.map(r => [r.trn_no, r.dptre_stn_cd, r.dptre_stn_nm, r.arvl_stn_cd, r.arvl_stn_nm,
    toMin(r.trn_plan_dptre_dt, d), toMin(r.trn_plan_arvl_dt, d)]);
  if (Object.keys(plan).length > 60) break; // guard against an API that never ends
}
if (!Object.keys(plan).length) throw new Error('plan is empty; keeping previous data'); // don't overwrite good data

// 2) Stop templates: latest past run per train number
const stops = await readJson(`${OUT}/stops.json`, {});
const yesterday = addDays(today, -1);
let from = meta.lastInfoYmd ? addDays(meta.lastInfoYmd, 1) : addDays(today, -BACKFILL_DAYS);
for (let d = from; d <= yesterday; d = addDays(d, 1)) {
  const rows = await fetchDay('travelerTrainRunInfo2', d);
  if (!rows.length) { console.log(`info ${d}: not published yet`); break; } // retry this day next run
  const byTrain = {};
  for (const r of rows) (byTrain[r.trn_no] ||= []).push(r);
  for (const [no, rs] of Object.entries(byTrain)) {
    rs.sort((a, b) => +a.trn_run_sn - +b.trn_run_sn);
    // [stn_cd, stn_nm, arrMin, depMin, stop_se_cd, mrnt_cd, mrnt_nm, updown]
    stops[no] = { ymd: d, stops: rs.map(r => [r.stn_cd, r.stn_nm, toMin(r.trn_arvl_dt, d), toMin(r.trn_dptre_dt, d),
      r.stop_se_cd, r.mrnt_cd, r.mrnt_nm, r.uppln_dn_se_cd]) };
  }
  meta.lastInfoYmd = d;
  console.log(`info ${d}: ${Object.keys(byTrain).length} trains`);
}

meta.updated = new Date().toISOString();
meta.planDays = Object.keys(plan).length;
meta.trains = Object.keys(stops).length;
await writeFile(`${OUT}/plan.json`, JSON.stringify(plan));
await writeFile(`${OUT}/stops.json`, JSON.stringify(stops));
await writeFile(`${OUT}/meta.json`, JSON.stringify(meta, null, 1));
console.log(`plan ${meta.planDays} days, stop templates ${meta.trains} trains`);

// 3) Train types (KTX, KTX-산천, KTX-이음 …) for today's trains from TAGO, kept per number (latest wins).
// The timetable above is already saved, so a TAGO failure only warns.
const TAGO = 'https://apis.data.go.kr/1613000/TrainInfo';
async function tago(op, params) {
  const q = new URLSearchParams({ _type: 'json', numOfRows: '500', ...params });
  const res = await fetch(`${TAGO}/${op}?serviceKey=${KEY}&${q}`, { signal: AbortSignal.timeout(60000) });
  const j = await res.json();
  if (j.response?.header?.resultCode !== '00') throw new Error(`${op}: ${JSON.stringify(j).slice(0, 200)}`);
  return [].concat(j.response.body.items?.item || []); // TAGO sends items: "" when empty
}
try {
  const types = await readJson(`${OUT}/types.json`, {});
  const node = {}; // TAGO station name -> id
  for (const c of await tago('GetCtyCodeList', {}))
    for (const s of await tago('GetCtyAcctoTrainSttnList', { cityCode: c.citycode })) node[s.nodename] = s.nodeid;
  const ALIAS = { 여수엑스포: '여수EXPO' };
  const id = n => node[ALIAS[n] || n.replace(/^S(?=[가-힣])/, '')]; // "S수서" -> "수서"
  const pairs = new Set((plan[today] || []).map(r => `${r[2]}>${r[4]}`));
  let found = 0; const skipped = [];
  for (const pair of pairs) {
    const [a, b] = pair.split('>').map(id);
    if (!a || !b) { skipped.push(pair); continue; }
    for (const t of await tago('GetStrtpntAlocFndTrainInfo', { depPlaceId: a, arrPlaceId: b, depPlandTime: today })) {
      types[String(t.trainno).padStart(5, '0')] = [t.traingradename, today]; found++;
    }
  }
  await writeFile(`${OUT}/types.json`, JSON.stringify(types));
  console.log(`types: ${found} trains from ${pairs.size - skipped.length} station pairs, ${Object.keys(types).length} known` +
    (skipped.length ? `; no TAGO station for ${skipped.join(', ')}` : ''));
} catch (e) {
  console.log(`::warning::train types not updated: ${e.message}`);
}
