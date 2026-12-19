// node proto/run.mjs <trn_no> <YYYYMMDD> [from] [to]
import { readFileSync } from 'node:fs';
import { legPoly, simulate, fitToPlan } from './lib.mjs';

const [no, ymd, from, to] = process.argv.slice(2);
const read = f => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'));
const stops = read('../data/stops.json'), plan = read('../data/plan.json');
const tpl = stops[no.padStart(5, '0')];
if (!tpl) throw new Error(`no stop template for train ${no}`);
const p = plan[ymd]?.find(r => r[0] === no.padStart(5, '0'));
let st = tpl.stops;
if (!p) console.warn(`! train not in plan for ${ymd}; using actual times from ${tpl.ymd}`);
else if (p[2] !== st[0][1] || p[4] !== st.at(-1)[1]) console.warn(`! plan route ${p[2]}->${p[4]} differs from template; using template as is`);
else st = fitToPlan(st, p[5], p[6]);
const iFrom = from ? st.findIndex(s => s[1] === from) : 0, iTo = to ? st.findIndex(s => s[1] === to) : st.length - 1;
if (iFrom < 0 || iTo <= iFrom) throw new Error('from/to not on this train');
st = st.slice(iFrom, iTo + 1);

const routes = read('../data/routes.json');
const hhmm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const legs = [];
for (let i = 1; i < st.length; i++) {
  const poly = legPoly(routes, st[i - 1][0], st[i][0]);
  if (!poly) throw new Error(`no coordinates for ${st[i - 1][1]} or ${st[i][1]}; run proto/build-routes.mjs`);
  if (poly.approx) console.warn(`! ${st[i - 1][1]}->${st[i][1]} not in routes.json: straight line (run proto/build-routes.mjs)`);
  const depMin = st[i - 1][3], arrMin = st[i][2];
  legs.push({ poly, depMin, arrMin });
  console.log(`${st[i - 1][1]} ${hhmm(depMin)} -> ${st[i][1]} ${hhmm(arrMin)}  ${poly.km.toFixed(1)} km  ${(poly.km / ((arrMin - depMin) / 60)).toFixed(0)} km/h`);
}
const r = simulate(legs, ymd);
const km = legs.reduce((s, l) => s + l.poly.km, 0);
const f = x => x.toFixed(1);
console.log(`\n${ymd} train ${no}: ${st[0][1]} -> ${st.at(-1)[1]}, ${km.toFixed(1)} km, ${f(r.total)} min`);
console.log(`left (L) sun ${f(r.L)} min (intensity ${r.Lint.toFixed(0)}) | right (R) sun ${f(r.R)} min (intensity ${r.Rint.toFixed(0)})`);
console.log(`tunnel ${f(r.tunnel)} min | sun down ${f(r.dark)} min`);
r.timeline.forEach((t, i) => console.log(`  ${st[i][1]}->${st[i + 1][1]}: L ${f(t.L)} R ${f(t.R)} tunnel ${f(t.tunnel)}`));
