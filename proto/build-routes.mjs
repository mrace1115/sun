// Build data/routes.json: one simplified polyline per station pair used by any train in data/stops.json.
// Usage: node proto/build-routes.mjs
// Downloads OSM rail data into proto/cache/ when missing (delete that folder to refresh it).
// Re-run after timetable changes add new station pairs; until then the app draws those legs straight.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { buildGraph, resolveStops, nodesNear, shortestPath, toPolyline, simplify, legKey, legPoly, simulate, distKm } from './lib.mjs';

const TOL_KM = 0.01; // 10 m simplification tolerance
const BBOX = '33.0,124.5,38.7,131.0'; // South Korea
const QUERIES = {
  'rail.json': `[out:json][timeout:450];way["railway"="rail"](${BBOX})->.w;.w out body;node(w.w);out skel qt;`,
  'stations.json': `[out:json][timeout:200];nwr["railway"~"^(station|halt)$"]["name"](${BBOX});out center tags;`,
};
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const cache = f => new URL(`cache/${f}`, import.meta.url);
const read = u => JSON.parse(readFileSync(u, 'utf8'));

async function overpass(query) {
  for (let i = 0; i < 6; i++) {
    try {
      const res = await fetch(SERVERS[i % SERVERS.length], { method: 'POST', body: new URLSearchParams({ data: query }),
        headers: { 'User-Agent': 'rail-sun-routes/0.1' }, signal: AbortSignal.timeout(600e3) });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = JSON.parse(text);
      if (j.remark) throw new Error(j.remark); // Overpass reports timeouts here, with partial data
      return text;
    } catch (e) {
      console.warn(`overpass: ${e.message.slice(0, 120)}; retrying`);
      await new Promise(r => setTimeout(r, 20e3 * (i + 1)));
    }
  }
  throw new Error('Overpass unavailable; try again later');
}

mkdirSync(cache(''), { recursive: true });
for (const [f, q] of Object.entries(QUERIES)) {
  if (existsSync(cache(f))) continue;
  console.log(`downloading ${f} from Overpass...`);
  writeFileSync(cache(f), await overpass(q));
}
const graph = buildGraph(read(cache('rail.json'))), osmStations = read(cache('stations.json'));
const stops = read(new URL('../data/stops.json', import.meta.url));

// Station code -> [name, lat, lon]; same-name stations are resolved in each train's context
const stations = {}, nameOf = {};
for (const t of Object.values(stops)) {
  const pts = resolveStops(osmStations, t.stops.map(s => s[1]));
  t.stops.forEach((s, i) => {
    nameOf[s[0]] = s[1];
    if (pts[i] && !stations[s[0]]) stations[s[0]] = [s[1], ...pts[i].map(v => Math.round(v * 1e5) / 1e5)];
  });
}

// Route every distinct pair once, stored low code -> high code
const pairs = new Map();
for (const t of Object.values(stops)) for (let i = 1; i < t.stops.length; i++) {
  const a = t.stops[i - 1][0], b = t.stops[i][0];
  pairs.set(legKey(a, b), a < b ? [a, b] : [b, a]);
}
const near = new Map(), nearOf = c => near.get(c) ?? near.set(c, nodesNear(graph, stations[c].slice(1))).get(c);
const legs = {}, full = new Map(), problems = new Set();
const label = key => key.split('-').map(c => nameOf[c]).join('~');
for (const [key, [lo, hi]] of pairs) {
  if (!stations[lo] || !stations[hi]) { problems.add(`${label(key)}: station not in OSM`); continue; }
  const path = shortestPath(graph, nearOf(lo), nearOf(hi));
  if (!path) { problems.add(`${label(key)}: no rail path`); continue; }
  const poly = toPolyline(graph, path);
  full.set(key, poly);
  legs[key] = simplify(poly.pts, poly.tunnel, TOL_KM);
  if (poly.km < 0.3) problems.add(`${label(key)}: only ${poly.km.toFixed(2)} km long (stations snapped together?)`);
  const straight = distKm(poly.pts[0], poly.pts.at(-1));
  if (poly.km > 2 * straight + 5) problems.add(`${label(key)}: detour ${poly.km.toFixed(0)} km vs straight ${straight.toFixed(0)} km`);
}

const routes = { version: 1, built: new Date().toISOString().slice(0, 10), tolerance_m: TOL_KM * 1000,
  license: 'ODbL-1.0', attribution: '© OpenStreetMap contributors', stations, legs };
const json = JSON.stringify(routes);
writeFileSync(new URL('../data/routes.json', import.meta.url), json);
console.log(`routes.json: ${Object.keys(legs).length}/${pairs.size} legs, ${Object.keys(stations).length} stations, ` +
  `${Object.values(legs).reduce((s, l) => s + l.p.length, 0)} points (full: ${[...full.values()].reduce((s, p) => s + p.pts.length, 0)}), ` +
  `${(json.length / 1024).toFixed(0)} KB, gzip ${(gzipSync(json).length / 1024).toFixed(0)} KB`);

// Checks over every train: impossible speeds (wrong route) and simplified-vs-full sunlight (winter + summer).
// Compared by intensity, not minutes: when the sun is near the track axis a few degrees of heading
// flip which side a grazing minute is counted on, while almost no light reaches either window.
const rev = p => ({ pts: [...p.pts].reverse(), tunnel: [...p.tunnel].reverse(), cum: p.cum.map(c => p.km - c).reverse(), km: p.km });
let trips = 0, flips = 0, sumD = 0, maxD = 0, maxT = 0, worst = '';
for (const [no, t] of Object.entries(stops)) {
  const lf = [], lc = [];
  for (let i = 1; i < t.stops.length; i++) {
    const a = t.stops[i - 1][0], b = t.stops[i][0], f = full.get(legKey(a, b));
    if (!f) break;
    const depMin = t.stops[i - 1][3], arrMin = t.stops[i][2];
    if (arrMin > depMin && f.km / ((arrMin - depMin) / 60) > 320)
      problems.add(`${label(legKey(a, b))}: ${(f.km / ((arrMin - depMin) / 60)).toFixed(0)} km/h (wrong route?)`);
    lf.push({ poly: a < b ? f : rev(f), depMin, arrMin });
    lc.push({ poly: legPoly(routes, a, b), depMin, arrMin });
  }
  if (lf.length !== t.stops.length - 1) continue;
  for (const ymd of ['20261221', '20270621']) {
    const x = simulate(lf, ymd), y = simulate(lc, ymd);
    const d = Math.max(Math.abs(x.Lint - y.Lint), Math.abs(x.Rint - y.Rint));
    trips++; sumD += d; maxT = Math.max(maxT, Math.abs(x.tunnel - y.tunnel));
    if (d > maxD) { maxD = d; worst = `train ${no} ${ymd}`; }
    if (Math.abs(x.Lint - x.Rint) >= 1 && Math.sign(x.Lint - x.Rint) !== Math.sign(y.Lint - y.Rint)) flips++;
  }
}
console.log(`simplified vs full, ${trips} trips: intensity diff mean ${(sumD / trips).toFixed(2)}, max ${maxD.toFixed(2)} (${worst}); ` +
  `tunnel minutes max diff ${maxT.toFixed(2)}; sunnier side flipped ${flips}`);
console.log(problems.size ? `check these:\n  ${[...problems].join('\n  ')}` : 'no route problems');
