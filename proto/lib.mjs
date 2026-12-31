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
  const { side, across } = sideTo(sunAz, heading);
  return { side, intensity: Math.cos(sunAlt * RAD) * across };
}
// Side of a compass direction relative to travel; off = degrees off straight ahead (180 = behind);
// across = |sin| of that angle (0 ahead, 1 abeam)
export function sideTo(az, heading) {
  const rel = (((az - heading) % 360) + 360) % 360;
  return { side: rel < 180 ? 'R' : 'L', off: Math.min(rel, 360 - rel), across: Math.abs(Math.sin(rel * RAD)) };
}

// ---------- Geometry ----------
export function distKm(a, b) {
  const dLat = (b[0] - a[0]) * RAD, dLon = (b[1] - a[1]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
// Distance from point p to segment a-b; all three as [x, y] on a flat local map (see flat())
const segOff = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
  const f = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
  return Math.hypot(p[0] - a[0] - f * dx, p[1] - a[1] - f * dy);
};
const flat = (lat0, kx = 111.32 * Math.cos(lat0 * RAD)) => ([la, lo]) => [lo * kx, la * 110.57]; // km, good near lat0
export function bearing(a, b) {
  const y = Math.sin((b[1] - a[1]) * RAD) * Math.cos(b[0] * RAD);
  const x = Math.cos(a[0] * RAD) * Math.sin(b[0] * RAD) - Math.sin(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.cos((b[1] - a[1]) * RAD);
  return ((Math.atan2(y, x) / RAD) + 360) % 360;
}

// ---------- Build-time only (proto/build-routes.mjs), not needed in the app ----------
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

// Douglas-Peucker in a local flat projection. Points where the tunnel flag changes are always kept,
// so each simplified segment is wholly inside or outside a tunnel.
// tunnel[i] belongs to segment pts[i]->pts[i+1]. Returns p (5-decimal coords, ~1 m) and
// t (tunnel segment ranges [first, last] over p's segments).
export function simplify(pts, tunnel, tolKm = 0.01) {
  const xy = pts.map(flat(pts[0][0]));
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  for (let i = 1; i < tunnel.length; i++) if (tunnel[i] !== tunnel[i - 1]) keep[i] = 1;
  const stack = [];
  for (let i = 1, prev = 0; i < pts.length; i++) if (keep[i]) { stack.push([prev, i]); prev = i; }
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = tolKm, idx = -1;
    for (let i = a + 1; i < b; i++) { const d = segOff(xy[i], xy[a], xy[b]); if (d > max) { max = d; idx = i; } }
    if (idx >= 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const idx = [];
  keep.forEach((k, i) => { if (k) idx.push(i); });
  const p = idx.map(i => [Math.round(pts[i][0] * 1e5) / 1e5, Math.round(pts[i][1] * 1e5) / 1e5]);
  const t = [];
  for (let j = 0; j < idx.length - 1; j++) {
    if (!tunnel[idx[j]]) continue;
    if (t.length && t.at(-1)[1] === j - 1) t.at(-1)[1] = j; else t.push([j, j]);
  }
  return { p, t };
}

// ---------- App side ----------
// data/routes.json stores one polyline per station pair, keyed "lowCode-highCode" and drawn low -> high.
export const legKey = (a, b) => a < b ? `${a}-${b}` : `${b}-${a}`;

// Polyline for the leg from station code a to b. A pair missing from the file (new timetable
// pattern) falls back to a straight line between the stations, marked approx; null if no coordinates.
// view[k]: water beside segment k as VIEW bits (leg.w ranges [first, last, bits], drawn low -> high).
export function legPoly(routes, a, b) {
  const leg = routes.legs[legKey(a, b)];
  let pts, tunnel, view;
  if (leg) {
    pts = leg.p.slice(); tunnel = new Array(pts.length - 1).fill(false); view = new Array(pts.length - 1).fill(0);
    for (const [i, j] of leg.t) for (let k = i; k <= j; k++) tunnel[k] = true;
    for (const [i, j, m] of leg.w || []) for (let k = i; k <= j; k++) view[k] = m;
    if (a > b) { pts.reverse(); tunnel.reverse(); view = view.reverse().map(flipView); }
  } else {
    const sa = routes.stations[a], sb = routes.stations[b];
    if (!sa || !sb) return null;
    pts = [[sa[1], sa[2]], [sb[1], sb[2]]]; tunnel = [false]; view = [0];
  }
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + distKm(pts[i - 1], pts[i]));
  return { pts, cum, tunnel, view, km: cum.at(-1), approx: !leg };
}

// Water beside the track, left/right of travel: sea, or a big river or lake
export const VIEW = { seaL: 1, seaR: 2, lakeL: 4, lakeR: 8 };
export const flipView = m => ((m & 5) << 1) | ((m & 10) >> 1); // travelling the other way swaps the sides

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

// Trains stopping at station `from` and later at `to` (names as in stops.json), sorted by departure.
// With a plan for ymd: only trains running that day, times stretched to the plan. Without one (past,
// or beyond the ~1 month the API publishes): every known train, confirmed = false.
// Coupled sets (중련) run as one train under several numbers (45 + 9045, 633 + 9633 + 9693): same stops
// and the same plan that day. They are listed once, all numbers in `nos`. Without a plan nothing is
// merged: trains sharing a time slot on different days (e.g. 7 and 141) would look the same.
// shortcut: ymd is the train's start date; a night train that left its origin the day before is missed.
export function findTrains(stops, plan, from, to, ymd) {
  const day = plan[ymd];
  const rows = day ? day.map(p => [p[0], p]) : Object.keys(stops).map(no => [no, null]);
  const out = [];
  for (const [no, p] of rows.sort((a, b) => a[0] - b[0])) { // lowest number represents a coupled train
    let st = stops[no]?.stops;
    if (!st) continue;
    const i = st.findIndex(s => s[1] === from), j = st.findIndex(s => s[1] === to);
    if (i < 0 || j <= i) continue;
    const route = st.map(s => s[0]).join();
    const twin = p && out.find(t => t.route === route && t.plan[5] === p[5] && t.plan[6] === p[6]);
    if (twin) { twin.nos.push(no); continue; }
    const fitted = !!p && p[2] === st[0][1] && p[4] === st.at(-1)[1];
    if (fitted) st = fitToPlan(st, p[5], p[6]);
    out.push({ no, nos: [no], stops: st.slice(i, j + 1), dep: st[i][3], arr: st[j][2], confirmed: !!p, fitted, route, plan: p });
  }
  return out.sort((a, b) => a.dep - b.dep);
}

// Window seat letter on a side for trains with A–D seats. The letters are fixed to the car: on 코레일톡
// seat maps (KTX 1·2, 산천 62, 청룡 21, 이음 801) A was left of travel on 하행 (D) and right on 상행 (U).
export const windowSeat = (side, updown) => (side === 'L') === (updown === 'D') ? 'A' : 'D';

// Does the train have A–D seats? TAGO type when known, else the number: KTX family is below 1000
// (coupled sets 9000+), conventional trains 1000+. shortcut: 4000-series KTX without a type get no letters.
export const letterSeats = (no, type) => type ? /^(KTX|SRT)/.test(type) : +no % 9000 < 1000;

// Which window to pick, by sunlight intensity rather than minutes: near the track axis the sun grazes
// both windows and a few degrees of heading flip which side a minute is counted on.
export function recommend(r) {
  const total = r.Lint + r.Rint;
  if (total < 1) return { sunny: null, shady: null, share: { L: 0, R: 0 }, close: false }; // ~no direct sun
  const share = { L: r.Lint / total, R: r.Rint / total }, sunny = share.L > share.R ? 'L' : 'R';
  return { sunny, shady: sunny === 'L' ? 'R' : 'L', share, close: Math.abs(share.L - share.R) < 0.2 };
}

// ---------- Car mode: Kakao directions ----------
// data/tunnels.json -> tunnel pieces [a, b, heading] by ~1 km cell. A piece is listed in the cell of a point at
// least every 0.5 km, so looking in a point's own and the 8 neighbouring cells finds every piece near it.
export function tunnelGrid({ tunnels }) {
  const grid = new Map();
  for (const t of tunnels) for (let i = 2, la = t[0], lo = t[1]; i < t.length; i += 2) {
    const a = [la / 1e5, lo / 1e5], b = [(la += t[i]) / 1e5, (lo += t[i + 1]) / 1e5], piece = [a, b, bearing(a, b)];
    const n = Math.ceil(distKm(a, b) / 0.5) || 1;
    for (let j = 0, last; j <= n; j++) {
      const c = `${Math.floor((a[0] + (b[0] - a[0]) * j / n) * 100)},${Math.floor((a[1] + (b[1] - a[1]) * j / n) * 100)}`;
      if (c !== last) { if (!grid.has(c)) grid.set(c, []); grid.get(c).push(piece); last = c; }
    }
  }
  return grid;
}

// Does p, driving along heading, lie within km of one of the tunnels and within 25 degrees of its axis?
export function inTunnel(grid, p, heading, km) {
  const xy = flat(p[0]), at0 = xy(p), i = Math.floor(p[0] * 100), j = Math.floor(p[1] * 100);
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const [a, b, axis] of grid.get(`${i + di},${j + dj}`) || [])
    if (sideTo(axis, heading).across < 0.42 && segOff(at0, xy(a), xy(b)) < km) return true;
  return false;
}

// Kakao route -> legs for simulate(), one per road: each road has its own duration, so traffic stays where it is.
// Pieces are at most 50 m long, so a tunnel starts and ends where it should. grid: from tunnelGrid().
// A tunnel begins within 15 m of its mapped line and lasts until 40 m away: long ones are mapped up to ~30 m off.
// The surface road beside an underpass is as close to that line, but a trip only gets there by starting (guide 100) or
// turning (1-3) onto it, or at Kakao's "beside the underpass" (17): a match beginning so soon after is no tunnel.
const BESIDE = { 1: 0.03, 2: 0.03, 3: 0.03, 100: 0.03, 17: 0.4 }; // guide type -> km after it
export function roadLegs(route, depMin, grid) {
  const legs = [], sum = route.sections.flatMap(s => s.roads).reduce((s, r) => s + r.duration, 0);
  const minPerSec = route.summary.duration / sum / 60; // Kakao's total is up to 5% more than its roads add up to
  let km = 0, besideTo = 0, near = false, beside = false;
  for (const { roads, guides } of route.sections) for (const [r, road] of roads.entries()) {
    // a guide sits at the start of its road
    for (const g of guides) if (g.road_index === r && g.type in BESIDE) besideTo = Math.max(besideTo, km + BESIDE[g.type]);
    const v = road.vertexes, pts = [[v[1], v[0]]], tunnel = [], cum = [0]; // Kakao: flat [lon, lat, lon, lat, ...]
    const underground = /(터널|지하도로|지하차도)$/.test(road.name);
    for (let i = 2; i < v.length; i += 2) {
      const a = [v[i - 1], v[i - 2]], b = [v[i + 1], v[i]], len = distKm(a, b), n = Math.ceil(len / 0.05), heading = bearing(a, b);
      for (let j = 1; j <= n; j++) {
        const on = f => [a[0] + (b[0] - a[0]) * f / n, a[1] + (b[1] - a[1]) * f / n];
        const was = near; near = inTunnel(grid, on(j - 0.5), heading, was ? 0.04 : 0.015);
        if (near && !was) beside = km + cum.at(-1) < besideTo;
        pts.push(on(j)); cum.push(cum.at(-1) + len / n); tunnel.push(underground || (near && !beside));
      }
    }
    km += cum.at(-1);
    const arrMin = depMin + road.duration * minPerSec;
    if (tunnel.length) legs.push({ poly: { pts, cum, tunnel, km: cum.at(-1) }, depMin, arrMin });
    depMin = arrMin;
  }
  return legs;
}
export const shiftLegs = (legs, min) => legs.map(l => ({ ...l, depMin: l.depMin + min, arrMin: l.arrMin + min }));

const kstMidnight = ymd => Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6)) - 9 * 3600e3;

// ---------- Weather: how much of the time the sun gets through the clouds ----------
// Forecast points are half a degree (~50 km) apart: one 30 km off did as well as one at the place itself.
export const skyCell = ([la, lo]) => `${Math.round(la * 2) / 2},${Math.round(lo * 2) / 2}`;
// Direct beam of a clear sky in W/m2 (Meinel & Meinel 1976; air mass: Kasten & Young 1989). They pass 0.7 of the beam
// when the sun is overhead; 0.6 suits the hazier Korean air: with 0.7 a low sun on a clear day read as a third cloudy.
export const clearBeam = alt => alt <= 0 ? 0
  : 1353 * 0.6 ** ((1 / (Math.sin(alt * RAD) + 0.50572 * (alt + 6.07995) ** -1.6364)) ** 0.678);
// beams: skyCell -> 24 forecast beam strengths for runYmd in KST, each the mean of the hour that ends then (Open-Meteo).
// Returns clear(t, pos) for simulate(): the share of the time the sun is out, 1 where there is no forecast.
// Up to 20% of the clear-sky beam counts as no sun, all of it as full sun, a straight line in between. Three hours are
// taken together, because the hour of sunrise alone reads as cloudy on clear days too. Fitted on odd days and checked
// on even days against observed sunshine in 8 cities, Apr-Dec 2026: off by 1.4 h a day one day ahead and 3.2 h seven days
// ahead. Assuming a clear sky was off by 6.3 h, the month's usual sunshine by 3.4 h: further ahead it adds nothing.
export function sunThrough(beams, runYmd) {
  const day0 = kstMidnight(runYmd), share = {};
  for (const [cell, beam] of Object.entries(beams)) {
    const [la, lo] = cell.split(',').map(Number);
    const clear = beam.map((_, h) => [5, 15, 25, 35, 45, 55].reduce((s, m) => s + clearBeam(sunPosition(day0 + (h * 60 + m) * 60000, la, lo).alt) / 6, 0));
    const three = (a, h) => (a[h - 1] ?? 0) + (a[h] ?? 0) + (a[h + 1] ?? 0);
    share[cell] = beam.map((_, h) => Math.min(1, Math.max(0, (three(beam, h + 1) / three(clear, h) - 0.2) / 0.8)));
  }
  return (t, pos) => share[skyCell(pos)]?.[Math.floor(t / 60)] ?? 1;
}

// ---------- Trip simulation ----------
// legs: [{ poly, depMin, arrMin }] in order; minutes are KST minutes from 00:00 of runYmd.
// Integrates segment by segment at constant speed within a leg, in pieces of at most 1 minute:
// fixed-interval sampling skipped tunnels shorter than one step (1.6 km per 30 s at 190 km/h).
// Dwell at intermediate stations counts too (heading = next leg's start).
// clear (optional, from sunThrough()): sun minutes shrink to the share that gets through the clouds, the rest is r.cloud.
export function simulate(legs, runYmd, clear) {
  const day0 = kstMidnight(runYmd);
  const r = { L: 0, R: 0, Lint: 0, Rint: 0, cloud: 0, tunnel: 0, dark: 0, total: 0, timeline: [],
    seaL: 0, seaR: 0, lakeL: 0, lakeR: 0, glowL: 0, glowR: 0, glowFrom: null, glowTo: null, sideL: 0, sideR: 0, glare: 0 };
  const add = (t, min, pos, heading, tunnel, view = 0) => {
    r.total += min;
    if (tunnel) { r.tunnel += min; return; }
    const sun = sunPosition(day0 + t * 60000, pos[0], pos[1]);
    if (sun.alt > -6) for (const k in VIEW) if (view & VIEW[k]) r[k] += min; // water views count until civil dusk
    if (sun.alt > -4 && sun.alt < 6) { // sunrise/sunset glow: sun low, just above or below the horizon
      const g = sideTo(sun.az, heading);
      r['glow' + g.side] += g.across * min;
      r.glowFrom ??= t; r.glowTo = t;
    }
    const { side, intensity } = sideOf(sun.az, sun.alt, heading);
    if (!side) { r.dark += min; return; }
    if (clear) { const out = min * clear(t, pos); r.cloud += min - out; min = out; }
    r[side] += min; r[side + 'int'] += intensity * min;
    // Car mode: sun nearly straight ahead or behind does not come in at the side windows, and low sun ahead is glare.
    // 25 degrees each way is the rule in Li et al. (arXiv:1808.04436), after Jurado-Piña & Pardillo-Mayora 2009.
    const { off } = sideTo(sun.az, heading);
    if (off >= 25 && off <= 155) r['side' + side] += min;
    if (off < 25 && sun.alt < 25) r.glare += min;
  };
  for (let i = 0; i < legs.length; i++) {
    const { poly, depMin, arrMin } = legs[i], before = { ...r }, minPerKm = (arrMin - depMin) / poly.km;
    for (let k = 0; k + 1 < poly.pts.length; k++) {
      const a = poly.pts[k], b = poly.pts[k + 1], segMin = (poly.cum[k + 1] - poly.cum[k]) * minPerKm;
      const n = Math.ceil(segMin), heading = bearing(a, b);
      for (let j = 0; j < n; j++) {
        const f = (j + 0.5) / n;
        add(depMin + poly.cum[k] * minPerKm + f * segMin, segMin / n, [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], heading, poly.tunnel[k], poly.view?.[k]);
      }
    }
    const next = legs[i + 1];
    if (next && next.depMin > arrMin) { const s = at(next.poly, 0); add((arrMin + next.depMin) / 2, next.depMin - arrMin, s.pos, s.heading, s.tunnel); } // dwell
    r.timeline.push({ leg: i, L: r.L - before.L, R: r.R - before.R, tunnel: r.tunnel - before.tunnel });
  }
  return r;
}
