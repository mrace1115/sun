// Pure functions for the sun-side calculation. Kept dependency-free so it ports to Dart 1:1.
const RAD = Math.PI / 180;

// ---------- Sun position (SunCalc formulas, accuracy ~0.5° — plenty for left/right) ----------
export function sunPosition(dateMs, lat, lon) {
  const d = dateMs / 86400000 - 0.5 + 2440588 - 2451545;
  const M = RAD * (357.5291 + 0.98560028 * d);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI;
  const e = RAD * 23.4397;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = RAD * (280.16 + 360.9856235 * d) + RAD * lon - ra;
  const phi = RAD * lat;
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  return { alt: alt / RAD, az: (az / RAD + 180 + 360) % 360 }; // az: compass degrees, 0 = north
}

// Which side window the sun hits, relative to the direction of travel.
// intensity = cosine of the incidence angle on a vertical side window (0..1).
export function sideOf(sunAz, sunAlt, heading) {
  if (sunAlt <= 0) return { side: null, intensity: 0 };
  const rel = (((sunAz - heading) % 360) + 360) % 360;
  const intensity = Math.cos(sunAlt * RAD) * Math.abs(Math.sin(rel * RAD));
  return { side: rel < 180 ? 'R' : 'L', intensity };
}

// ---------- Geometry ----------
export function distKm(a, b) {
  const dLat = (b[0] - a[0]) * RAD, dLon = (b[1] - a[1]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
export function bearing(a, b) {
  const y = Math.sin((b[1] - a[1]) * RAD) * Math.cos(b[0] * RAD);
  const x = Math.cos(a[0] * RAD) * Math.sin(b[0] * RAD) - Math.sin(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.cos((b[1] - a[1]) * RAD);
  return ((Math.atan2(y, x) / RAD) + 360) % 360;
}

// ---------- Rail graph from Overpass JSON ----------
export function buildGraph(osm) {
  const coord = new Map(), adj = new Map(), main = new Set();
  for (const e of osm.elements) if (e.type === 'node') coord.set(e.id, [e.lat, e.lon]);
  // edge: [neighbor, km, tunnel, highspeed, cost]. Station tracks are often tagged service=*,
  // so they stay in the graph (or it falls apart) but cost more so routes prefer main lines.
  const PENALTY = { siding: 1.5, crossover: 1.5, yard: 5, spur: 5 };
  const link = (a, b, ...rest) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push([b, ...rest]);
  };
  for (const w of osm.elements) {
    if (w.type !== 'way') continue;
    const t = w.tags || {};
    const tunnel = (t.tunnel && t.tunnel !== 'no') || t.covered === 'yes';
    const hs = t.highspeed === 'yes';
    const k = PENALTY[t.service] || (t.service ? 5 : 1);
    if (!t.service) w.nodes.forEach(n => main.add(n));
    for (let i = 1; i < w.nodes.length; i++) {
      const a = w.nodes[i - 1], b = w.nodes[i];
      if (!coord.has(a) || !coord.has(b)) continue;
      const km = distKm(coord.get(a), coord.get(b));
      link(a, b, km, tunnel, hs, km * k); link(b, a, km, tunnel, hs, km * k); // shortcut: ignores oneway tags, fine for passenger mainlines
    }
  }
  // Snap targets: main-line nodes in the largest connected piece (isolated fragments caused dead ends)
  const seen = new Set(); let best = [];
  for (const s of adj.keys()) {
    if (seen.has(s)) continue;
    const comp = [s]; seen.add(s);
    for (let i = 0; i < comp.length; i++) for (const [v] of adj.get(comp[i])) if (!seen.has(v)) { seen.add(v); comp.push(v); }
    if (comp.length > best.length) best = comp;
  }
  const snapIds = best.filter(n => main.has(n));
  return { coord, adj, snapIds };
}

export const normName = s => s.replace(/^S(?=[가-힣])/, '').replace(/[\s()·]/g, '').replace(/역$/, '');

const noParen = s => s.replace(/\(.*?\)/g, '');
const ptOf = e => e.type === 'node' ? [e.lat, e.lon] : [e.center.lat, e.center.lon];

// All OSM coordinates that could be this station. Exact name first, then without "(...)":
// API "판교(경기)" vs OSM "판교", API "진부" vs OSM "진부(오대산)".
export function stationCandidates(stationsOsm, name) {
  const names = e => [e.tags.name, e.tags['name:ko']].filter(Boolean);
  let c = stationsOsm.elements.filter(e => names(e).some(x => normName(x) === normName(name)));
  if (!c.length) c = stationsOsm.elements.filter(e => names(e).some(x => normName(noParen(x)) === normName(noParen(name))));
  const train = c.filter(e => e.tags.station !== 'subway'); // 중앙선 양평 vs 5호선 양평
  return (train.length ? train : c).map(ptOf);
}

// Resolve every stop of one train. Same-name stations in different places are settled by
// picking the candidate nearest to the train's unambiguous stops.
export function resolveStops(stationsOsm, names) {
  const cands = names.map(n => stationCandidates(stationsOsm, n));
  const anchors = cands.filter(c => c.length && c.every(p => distKm(p, c[0]) < 2)).map(c => c[0]);
  return cands.map((c, i) => {
    if (!c.length) return null;
    if (!anchors.length) return c[0];
    const score = p => Math.min(...anchors.map(a => distKm(a, p)));
    return c.reduce((b, p) => score(p) < score(b) ? p : b);
  });
}

// Main-line nodes within r km of pt; nearest one if none
export function nodesNear(graph, pt, r = 0.4) {
  const ids = graph.snapIds || [...graph.adj.keys()];
  const near = ids.filter(id => distKm(pt, graph.coord.get(id)) <= r);
  if (near.length) return near;
  return [ids.reduce((b, id) => distKm(pt, graph.coord.get(id)) < distKm(pt, graph.coord.get(b)) ? id : b)];
}

export function snap(graph, pt) {
  let best = null, bd = Infinity;
  for (const id of graph.snapIds || graph.adj.keys()) {
    const d = distKm(pt, graph.coord.get(id));
    if (d < bd) { bd = d; best = id; }
  }
  return { id: best, km: bd };
}

// Dijkstra with a binary heap. src/dst may be one id or an array of ids (any track at the
// station): co-located stations (SRT 수서 vs 수인분당선 수서) then resolve to the line actually linking them.
export function shortestPath(graph, src, dst) {
  const srcs = [].concat(src), dsts = new Set([].concat(dst));
  const dist = new Map(srcs.map(s => [s, 0])), prev = new Map(), heap = srcs.map(s => [0, s]);
  const push = x => { heap.push(x); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  let hit = null;
  while (heap.length) {
    const [d, u] = pop();
    if (dsts.has(u)) { hit = u; break; }
    if (d > dist.get(u)) continue;
    for (const [v, km, , , cost] of graph.adj.get(u) || []) {
      const nd = d + (cost ?? km);
      if (nd < (dist.get(v) ?? Infinity)) { dist.set(v, nd); prev.set(v, u); push([nd, v]); }
    }
  }
  if (hit == null) return null;
  const path = [hit];
  while (prev.has(path[0])) path.unshift(prev.get(path[0]));
  return path;
}

// Path of node ids -> polyline with cumulative km and per-segment tunnel flag
export function toPolyline(graph, path) {
  const pts = [], cum = [0], tunnel = [];
  for (let i = 0; i < path.length; i++) {
    pts.push(graph.coord.get(path[i]));
    if (i > 0) {
      const e = graph.adj.get(path[i - 1]).find(x => x[0] === path[i]);
      cum.push(cum[i - 1] + e[1]); tunnel.push(e[2]);
    }
  }
  return { pts, cum, tunnel, km: cum[cum.length - 1] };
}

// Position + heading at distance km along polyline
export function at(poly, km) {
  let lo = 0, hi = poly.cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (poly.cum[m] <= km) lo = m; else hi = m; }
  const seg = poly.cum[hi] - poly.cum[lo] || 1e-9, f = Math.min(1, Math.max(0, (km - poly.cum[lo]) / seg));
  const a = poly.pts[lo], b = poly.pts[hi];
  return { pos: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], heading: bearing(a, b), tunnel: poly.tunnel[lo] };
}

// Run info holds *actual* times (delays included). Stretch a past run's stop times so its
// first departure / last arrival match the plan for the travel date.
// stops: [[..., arrMin(2), depMin(3), ...]] -> new array with fitted minutes
export function fitToPlan(stops, planDep, planArr) {
  const t0 = stops[0][3], t1 = stops.at(-1)[2];
  const f = t => t == null ? null : Math.round(planDep + (t - t0) * (planArr - planDep) / (t1 - t0));
  return stops.map(s => { const c = s.slice(); c[2] = f(s[2]); c[3] = f(s[3]); return c; });
}

// ---------- Trip simulation ----------
// legs: [{ poly, depMin, arrMin }] in order; minutes are KST minutes from 00:00 of runYmd.
// Dwell time at intermediate stations counts too (heading = next leg's start).
export function simulate(legs, runYmd, stepMin = 0.5) {
  const day0 = Date.UTC(+runYmd.slice(0, 4), +runYmd.slice(4, 6) - 1, +runYmd.slice(6)) - 9 * 3600e3; // KST midnight
  const r = { L: 0, R: 0, Lint: 0, Rint: 0, tunnel: 0, dark: 0, total: 0, timeline: [] };
  const sample = (t, s) => {
    r.total += stepMin;
    if (s.tunnel) { r.tunnel += stepMin; return; }
    const sun = sunPosition(day0 + t * 60000, s.pos[0], s.pos[1]);
    const { side, intensity } = sideOf(sun.az, sun.alt, s.heading);
    if (!side) { r.dark += stepMin; return; }
    r[side] += stepMin; r[side + 'int'] += intensity * stepMin;
  };
  for (let i = 0; i < legs.length; i++) {
    const { poly, depMin, arrMin } = legs[i];
    const before = { ...r };
    for (let t = depMin; t < arrMin; t += stepMin) sample(t, at(poly, poly.km * (t - depMin) / (arrMin - depMin)));
    const next = legs[i + 1];
    if (next) for (let t = arrMin; t < next.depMin; t += stepMin) sample(t, at(next.poly, 0)); // dwell
    r.timeline.push({ leg: i, L: r.L - before.L, R: r.R - before.R, tunnel: r.tunnel - before.tunnel });
  }
  return r;
}
