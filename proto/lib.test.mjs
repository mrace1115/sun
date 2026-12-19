import assert from 'node:assert/strict';
import { sunPosition, sideOf, bearing, normName, shortestPath, simulate, at, fitToPlan, resolveStops } from './lib.mjs';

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
let r = simulate([{ poly: poly([[36, 127], [36, 128]]), depMin: 720, arrMin: 780 }], '20261221', 1);
assert.equal(r.R, 60); assert.equal(r.L, 0);
r = simulate([{ poly: poly([[36, 128], [36, 127]]), depMin: 720, arrMin: 780 }], '20261221', 1);
assert.equal(r.L, 60);
r = simulate([{ poly: { ...poly([[36, 127], [36, 128]]), tunnel: [true] }, depMin: 720, arrMin: 780 }], '20261221', 1);
assert.equal(r.tunnel, 60);
near(at(poly([[36, 127], [36, 128]]), 50).pos[1], 127.5, 1e-9, 'interpolation');
// Template ran 10 min late at the end; plan says 100..200 -> stretched back
const fit = fitToPlan([['a', 'A', null, 100], ['b', 'B', 150, 152], ['c', 'C', 210, null]], 100, 200);
assert.deepEqual(fit.map(s => [s[2], s[3]]), [[null, 100], [145, 147], [200, null]]);
console.log('lib tests passed');
