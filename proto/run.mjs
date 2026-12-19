// node proto/run.mjs <trn_no> <YYYYMMDD> [from] [to]
import { readFileSync } from 'node:fs';
import { buildGraph, resolveStops, nodesNear, shortestPath, toPolyline, simulate, fitToPlan } from './lib.mjs';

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

const graph = buildGraph(read('cache/rail.json')), stations = read('cache/stations.json');
const hhmm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const legs = [];
const pts = resolveStops(stations, tpl.stops.map(s => s[1])).slice(iFrom, iTo + 1);
pts.forEach((p, i) => { if (!p) throw new Error(`station not in OSM: ${st[i][1]}`); });
const near = pts.map(p => nodesNear(graph, p));
for (let i = 1; i < st.length; i++) {
  const path = shortestPath(graph, near[i - 1], near[i]);
  if (!path) throw new Error(`no rail path ${st[i - 1][1]} -> ${st[i][1]}`);
  const poly = toPolyline(graph, path);
  const depMin = st[i - 1][3], arrMin = st[i][2];
  legs.push({ poly, depMin, arrMin });
  console.log(`${st[i - 1][1]} ${hhmm(depMin)} -> ${st[i][1]} ${hhmm(arrMin)}  ${poly.km.toFixed(1)} km  ${(poly.km / ((arrMin - depMin) / 60)).toFixed(0)} km/h`);
}
const r = simulate(legs, ymd);
const km = legs.reduce((s, l) => s + l.poly.km, 0);
console.log(`\n${ymd} train ${no}: ${st[0][1]} -> ${st.at(-1)[1]}, ${km.toFixed(1)} km, ${r.total} min`);
console.log(`left (L) sun ${r.L} min (intensity ${r.Lint.toFixed(0)}) | right (R) sun ${r.R} min (intensity ${r.Rint.toFixed(0)})`);
console.log(`tunnel ${r.tunnel} min | sun down ${r.dark} min`);
r.timeline.forEach((t, i) => console.log(`  ${st[i][1]}->${st[i + 1][1]}: L ${t.L} R ${t.R} tunnel ${t.tunnel}`));
