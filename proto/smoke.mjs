// Route every train in data/stops.json and flag legs that can't be right (no path / impossible speed / detour)
import { readFileSync } from 'node:fs';
import { buildGraph, resolveStops, nodesNear, shortestPath, toPolyline, distKm } from './lib.mjs';

const read = f => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'));
const g = buildGraph(read('cache/rail.json')), S = read('cache/stations.json'), stops = read('../data/stops.json');
const memo = new Map(), missing = new Set(), bad = [];
let ok = 0, legs = 0;
for (const [no, t] of Object.entries(stops)) {
  const pts = resolveStops(S, t.stops.map(s => s[1]));
  let good = true;
  for (let i = 1; i < t.stops.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    if (!a || !b) { good = false; missing.add(t.stops[a ? i : i - 1][1]); continue; }
    legs++;
    const k = a + '|' + b;
    if (!memo.has(k)) { const p = shortestPath(g, nodesNear(g, a), nodesNear(g, b)); memo.set(k, p && toPolyline(g, p).km); }
    const km = memo.get(k), min = t.stops[i][2] - t.stops[i - 1][3];
    const why = km == null ? 'no path' : min > 0 && km / (min / 60) > 320 ? `${Math.round(km / (min / 60))} km/h`
      : km > 2 * distKm(a, b) + 5 ? `detour ${km.toFixed(0)} km vs straight ${distKm(a, b).toFixed(0)}` : null;
    if (why) { good = false; bad.push(`${no} ${t.stops[i - 1][1]}>${t.stops[i][1]} ${why}`); }
  }
  if (good) ok++;
}
console.log(`trains ok ${ok}/${Object.keys(stops).length}, legs ${legs}`);
console.log('stations not in OSM:', [...missing].join(', ') || 'none');
const uniq = [...new Set(bad.map(b => b.replace(/^\d+ /, '')))];
console.log(`bad legs ${bad.length} (${uniq.length} distinct):`); uniq.slice(0, 25).forEach(b => console.log('  ' + b));
