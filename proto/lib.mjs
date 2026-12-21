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
// Side of a compass direction relative to travel; across = |sin| of the angle off the track axis (0 ahead, 1 abeam)
export function sideTo(az, heading) {
  const rel = (((az - heading) % 360) + 360) % 360;
  return { side: rel < 180 ? 'R' : 'L', across: Math.abs(Math.sin(rel * RAD)) };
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
  const kx = 111.32 * Math.cos(pts[0][0] * RAD), xy = pts.map(([la, lo]) => [lo * kx, la * 110.57]);
  const off = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    const f = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
    return Math.hypot(p[0] - a[0] - f * dx, p[1] - a[1] - f * dy);
  };
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  for (let i = 1; i < tunnel.length; i++) if (tunnel[i] !== tunnel[i - 1]) keep[i] = 1;
  const stack = [];
  for (let i = 1, prev = 0; i < pts.length; i++) if (keep[i]) { stack.push([prev, i]); prev = i; }
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = tolKm, idx = -1;
    for (let i = a + 1; i < b; i++) { const d = off(xy[i], xy[a], xy[b]); if (d > max) { max = d; idx = i; } }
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

// ---------- Trip simulation ----------
// legs: [{ poly, depMin, arrMin }] in order; minutes are KST minutes from 00:00 of runYmd.
// Integrates segment by segment at constant speed within a leg, in pieces of at most 1 minute:
// fixed-interval sampling skipped tunnels shorter than one step (1.6 km per 30 s at 190 km/h).
// Dwell at intermediate stations counts too (heading = next leg's start).
export function simulate(legs, runYmd) {
  const day0 = Date.UTC(+runYmd.slice(0, 4), +runYmd.slice(4, 6) - 1, +runYmd.slice(6)) - 9 * 3600e3; // KST midnight
  const r = { L: 0, R: 0, Lint: 0, Rint: 0, tunnel: 0, dark: 0, total: 0, timeline: [],
    seaL: 0, seaR: 0, lakeL: 0, lakeR: 0, glowL: 0, glowR: 0, glowFrom: null, glowTo: null };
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
    r[side] += min; r[side + 'int'] += intensity * min;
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
