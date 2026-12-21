import assert from 'node:assert/strict';
import { sunPosition, sideOf, bearing, normName, shortestPath, simulate, at, fitToPlan, resolveStops, simplify, legPoly, distKm, findTrains, recommend, windowSeat, letterSeats, VIEW, flipView } from './lib.mjs';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
const kst = (y, m, d, h, mi) => Date.UTC(y, m - 1, d, h - 9, mi);

// Seoul solar noon ≈ 12:34 KST on solstices: alt = 90 - lat ± 23.44
let s = sunPosition(kst(2026, 6, 21, 12, 34), 37.5665, 126.978);
near(s.alt, 90 - 37.5665 + 23.44, 0.6, 'summer noon alt'); near(s.az, 180, 6, 'summer noon az');
s = sunPosition(kst(2026, 12, 21, 12, 34), 37.5665, 126.978);
near(s.alt, 90 - 37.5665 - 23.44, 0.6, 'winter noon alt'); near(s.az, 180, 3, 'winter noon az');
s = sunPosition(kst(2026, 12, 21, 9, 0), 37.5665, 126.978);
assert.ok(s.az > 110 && s.az < 150 && s.alt > 5 && s.alt < 20, 'winter morning sun is low in SE');
assert.ok(sunPosition(kst(2026, 12, 21, 3, 0), 37.5665, 126.978).alt < 0, 'night');

// Travelling north, sun in the east -> right side; travelling south, sun in the south-east -> left
assert.equal(sideOf(90, 30, 0).side, 'R');
assert.equal(sideOf(135, 30, 180).side, 'L');
near(sideOf(90, 0.001, 0).intensity, 1, 1e-3, 'perpendicular low sun = full intensity');
near(sideOf(0, 30, 0).intensity, 0, 1e-9, 'sun straight ahead = 0');
assert.equal(sideOf(90, -1, 0).side, null);

near(bearing([37, 127], [38, 127]), 0, 0.01, 'north'); near(bearing([37, 127], [37, 128]), 90, 0.5, 'east');
assert.equal(normName('S수서'), '수서'); assert.equal(normName('김천(구미)'), '김천구미'); assert.equal(normName('서울역'), '서울');

// Tiny graph: 1-2-3 straight vs 1-4-3 detour
const g = { coord: new Map([[1, [0, 0]], [2, [0, 1]], [3, [0, 2]], [4, [1, 1]]]), adj: new Map([
  [1, [[2, 1, false], [4, 5, false]]], [2, [[1, 1, false], [3, 1, false]]], [3, [[2, 1, false], [4, 5, false]]], [4, [[1, 5, false], [3, 5, false]]]]) };
assert.deepEqual(shortestPath(g, 1, 3), [1, 2, 3]);
assert.deepEqual(shortestPath(g, [4, 1], [3]), [1, 2, 3], 'multi-source picks the cheaper start');

// Same-name stations: pick the one near the train's other stops
const S = { elements: [
  { type: 'node', lat: 36.156, lon: 126.680, tags: { name: '판교' } }, { type: 'node', lat: 37.395, lon: 127.112, tags: { name: '판교' } },
  { type: 'node', lat: 37.5, lon: 127.0, tags: { name: '서울' } }, { type: 'node', lat: 37.643, lon: 128.575, tags: { name: '진부(오대산)' } },
  { type: 'node', lat: 37.526, lon: 126.886, tags: { name: '양평', station: 'subway' } }, { type: 'node', lat: 37.492, lon: 127.492, tags: { name: '양평', station: 'train' } }] };
assert.deepEqual(resolveStops(S, ['서울', '판교(경기)', '진부', '양평', '없는역']),
  [[37.5, 127.0], [37.395, 127.112], [37.643, 128.575], [37.492, 127.492], null]);

// Simulation: northbound 60 min at noon in winter -> sun in the south = behind; eastbound -> sun on the right
const poly = (pts) => ({ pts, cum: [0, 100], tunnel: [false], km: 100 });
let r = simulate([{ poly: poly([[36, 127], [36, 128]]), depMin: 720, arrMin: 780 }], '20261221');
near(r.R, 60, 1e-9, 'eastbound R'); assert.equal(r.L, 0);
r = simulate([{ poly: poly([[36, 128], [36, 127]]), depMin: 720, arrMin: 780 }], '20261221');
near(r.L, 60, 1e-9, 'westbound L');
r = simulate([{ poly: { ...poly([[36, 127], [36, 128]]), tunnel: [true] }, depMin: 720, arrMin: 780 }], '20261221');
near(r.tunnel, 60, 1e-9, 'all tunnel');
// A 1 km tunnel on a 100 km / 30 min leg is 0.3 min (fixed 30 s sampling gave 0 or 0.5)
const tp = [[36, 127], [36, 127.5], [36, 127.5111], [36, 128.1111]], cum = [0];
for (let i = 1; i < tp.length; i++) cum.push(cum[i - 1] + distKm(tp[i - 1], tp[i]));
r = simulate([{ poly: { pts: tp, cum, tunnel: [false, true, false], km: cum[3] }, depMin: 720, arrMin: 750 }], '20261221');
near(r.tunnel, 30 * (cum[2] - cum[1]) / cum[3], 1e-9, 'short tunnel exact'); near(r.total, 30, 1e-9, 'total');
// Dwell between legs counts at the next leg's start
r = simulate([{ poly: poly([[36, 127], [36, 128]]), depMin: 720, arrMin: 780 }, { poly: poly([[36, 128], [36, 129]]), depMin: 785, arrMin: 800 }], '20261221');
near(r.total, 80, 1e-9, 'run + dwell + run');
// Water views count in daylight only, on the side stored for the segment
const wpoly = { ...poly([[36, 127], [36, 128]]), view: [VIEW.seaR] };
r = simulate([{ poly: wpoly, depMin: 720, arrMin: 780 }], '20261221');
assert.deepEqual([r.seaR, r.seaL, r.lakeR], [60, 0, 0], 'sea on the right at noon');
assert.equal(simulate([{ poly: wpoly, depMin: 180, arrMin: 240 }], '20261221').seaR, 0, 'no view at night');
assert.equal(flipView(flipView(13)), 13);
// Winter sunset (~17:20, sun in the WSW): eastbound sees it on the right, westbound on the left
r = simulate([{ poly: poly([[36, 127], [36, 128]]), depMin: 1000, arrMin: 1080 }], '20261221');
assert.ok(r.glowR > 5 && r.glowL === 0 && r.glowFrom > 1000 && r.glowTo < 1080, `eastbound glow ${r.glowR} ${r.glowFrom}-${r.glowTo}`);
r = simulate([{ poly: poly([[36, 128], [36, 127]]), depMin: 1000, arrMin: 1080 }], '20261221');
assert.ok(r.glowL > 5 && r.glowR === 0, 'westbound glow on the left');
assert.equal(simulate([{ poly: poly([[36, 127], [36, 128]]), depMin: 720, arrMin: 780 }], '20261221').glowFrom, null, 'no glow at noon');
near(at(poly([[36, 127], [36, 128]]), 50).pos[1], 127.5, 1e-9, 'interpolation');
// Template ran 10 min late at the end; plan says 100..200 -> stretched back
const fit = fitToPlan([['a', 'A', null, 100], ['b', 'B', 150, 152], ['c', 'C', 210, null]], 100, 200);
assert.deepEqual(fit.map(s => [s[2], s[3]]), [[null, 100], [145, 147], [200, null]]);
// simplify: collinear points go, bumps over 10 m stay, tunnel boundaries always stay
const line = n => Array.from({ length: n }, (_, i) => [36, 127 + i * 0.001]);
assert.deepEqual(simplify(line(4), [false, false, false]), { p: [[36, 127], [36, 127.003]], t: [] });
assert.equal(simplify([[36, 127], [36.001, 127.0005], [36, 127.001]], [false, false]).p.length, 3, '111 m bump kept');
assert.equal(simplify([[36, 127], [36.00005, 127.0005], [36, 127.001]], [false, false]).p.length, 2, '5 m bump dropped');
assert.deepEqual(simplify(line(4), [false, true, false]).t, [[1, 1]], 'tunnel in the middle');
assert.deepEqual(simplify(line(5), [true, true, false, false]), { p: [[36, 127], [36, 127.002], [36, 127.004]], t: [[0, 0]] });

// legPoly: stored low->high, reversed for high->low, straight line when the pair is missing
const routes = { stations: { 100: ['A', 36, 127], 200: ['B', 36, 128], 300: ['C', 37, 128] },
  legs: { '100-200': { p: [[36, 127], [36, 127.5], [36, 128]], t: [[1, 1]], w: [[0, 0, VIEW.seaR | VIEW.lakeL]] } } };
let lp = legPoly(routes, '100', '200');
assert.deepEqual([lp.pts[0], lp.tunnel, lp.approx, lp.view], [[36, 127], [false, true], false, [VIEW.seaR | VIEW.lakeL, 0]]);
near(lp.km, distKm([36, 127], [36, 128]), 0.001, 'leg length'); // two chords vs one great circle differ by ~0.3 m
lp = legPoly(routes, '200', '100');
assert.deepEqual([lp.pts, lp.tunnel, lp.view], [[[36, 128], [36, 127.5], [36, 127]], [true, false], [0, VIEW.seaL | VIEW.lakeR]], 'reversed: sides swap');
assert.deepEqual(routes.legs['100-200'].p[0], [36, 127], 'stored leg not mutated');
lp = legPoly(routes, '200', '300');
assert.deepEqual([lp.pts, lp.approx], [[[36, 128], [37, 128]], true]);
assert.equal(legPoly(routes, '100', '999'), null);
// findTrains: plan day -> only running trains, fitted to plan; no plan -> all known, unconfirmed
const tStops = {
  '00001': { stops: [['1', 'A', null, 100], ['2', 'B', 150, 152], ['3', 'C', 210, null]] },
  '00002': { stops: [['3', 'C', null, 300], ['1', 'A', 400, null]] } };
const tPlan = { 20270101: [['00001', '1', 'A', '3', 'C', 100, 200]] };
let ft = findTrains(tStops, tPlan, 'A', 'C', '20270101');
assert.deepEqual(ft.map(t => [t.no, t.dep, t.arr, t.confirmed, t.fitted, t.stops.length]), [['00001', 100, 200, true, true, 3]]);
assert.deepEqual(findTrains(tStops, tPlan, 'B', 'C', '20270101').map(t => [t.dep, t.arr]), [[147, 200]], 'mid-route boarding, fitted');
assert.deepEqual(findTrains(tStops, tPlan, 'C', 'A', '20270101'), [], 'train not running that day');
assert.deepEqual(findTrains(tStops, tPlan, 'C', 'A', '20270301').map(t => [t.no, t.confirmed]), [['00002', false]], 'no plan: unconfirmed');
assert.deepEqual(findTrains(tStops, tPlan, 'C', 'B', '20270101'), [], 'wrong direction');
// Coupled sets: same stops and plan under two numbers -> one entry carrying both numbers
const cStops = { ...tStops, '09001': { stops: [['1', 'A', null, 101], ['2', 'B', 151, 153], ['3', 'C', 212, null]] } };
const cPlan = { 20270101: [['09001', '1', 'A', '3', 'C', 100, 200], ['00001', '1', 'A', '3', 'C', 100, 200]] };
assert.deepEqual(findTrains(cStops, cPlan, 'A', 'C', '20270101').map(t => [t.no, t.nos, t.dep]), [['00001', ['00001', '09001'], 100]]);
assert.equal(findTrains(cStops, cPlan, 'A', 'C', '20270302').length, 2, 'no plan: not merged (could run on different days)');
const skip = { ...tStops, '09001': { stops: [['1', 'A', null, 100], ['3', 'C', 200, null]] } }; // same plan, skips B
assert.equal(findTrains(skip, cPlan, 'A', 'C', '20270101').length, 2, 'different stops: two trains');

// recommend: by intensity share; little sun -> null; near-even -> close
let rec = recommend({ Lint: 4, Rint: 61 });
assert.deepEqual([rec.sunny, rec.shady, rec.close], ['R', 'L', false]);
assert.equal(recommend({ Lint: 0.2, Rint: 0.3 }).sunny, null);
assert.equal(recommend({ Lint: 10, Rint: 12 }).close, true);
// Seat letters: 하행 A = left, 상행 A = right (from 코레일톡 seat maps)
assert.deepEqual(['L', 'R'].map(s => windowSeat(s, 'D')), ['A', 'D']);
assert.deepEqual(['L', 'R'].map(s => windowSeat(s, 'U')), ['D', 'A']);
assert.deepEqual([letterSeats('00037', 'KTX'), letterSeats('04021', 'KTX'), letterSeats('01001', 'ITX-새마을'), letterSeats('01151', '무궁화호')],
  [true, true, false, false], 'TAGO type wins');
assert.deepEqual([letterSeats('00037'), letterSeats('09045'), letterSeats('01001'), letterSeats('04021')],
  [true, true, false, false], 'number rule without a type');
console.log('lib tests passed');
