// Car mode: places and routes from Kakao through our relay (worker/relay.mjs), sun minutes per side and glare from lib.mjs.
// Loaded when the car tab is first opened.
import { tunnelGrid, roadLegs, shiftLegs, simulate } from '../proto/lib.mjs';
import { $, esc, hhmm, min, kstNow, today, nowHHMM, sky, CHECKING, SKY_NOTES } from './app.js';

const RELAY = 'https://sun-relay.sunseat-app.workers.dev';
const el = { from: $('#carFrom'), to: $('#carTo'), places: $('#places'), date: $('#carDate'), time: $('#carTime'),
  status: $('#carStatus'), result: $('#carResult') };
const NAME = { from: '출발지', to: '도착지' };
const place = { from: null, to: null }; // chosen places: { name, at: [lon, lat] }
const grid = fetch('../data/tunnels.json').then(r => r.json()).then(tunnelGrid);
grid.catch(() => {}); // reported by go()
let picking, found = [], turn = 0; // turn: an answer that arrives after a newer request is dropped
const clear = () => { turn++; el.places.innerHTML = ''; el.status.textContent = ''; };

async function relay(path, body) {
  let res;
  try { res = await fetch(RELAY + path, { method: 'POST', body: JSON.stringify(body) }); }
  catch { throw Object.assign(new Error('인터넷에 연결한 뒤 다시 시도해 주세요.'), { offline: true }); }
  if (res.status === 429) throw new Error('요청이 많아요. 1분 뒤에 다시 시도해 주세요.');
  if (!res.ok) throw new Error('지금은 카카오에서 정보를 받을 수 없어요. 잠시 뒤에 다시 시도해 주세요.');
  return res.json();
}

async function search(key, mine) {
  const query = el[key].value.trim();
  el.status.textContent = `${NAME[key]}를 찾는 중…`;
  const { documents } = await relay('/places', { query });
  if (mine !== turn) return;
  picking = key; found = documents;
  el.status.textContent = found.length ? `${NAME[key]}를 골라 주세요`
    : `'${query}'에 맞는 곳이 없어요. 가까운 역이나 건물 이름으로 찾아보세요.`;
  el.places.innerHTML = found.map((d, i) => `<li><button type="button" data-i="${i}">${esc(d.place_name)}<br>` +
    `<span class="muted">${esc(d.road_address_name || d.address_name)}</span></button></li>`).join('');
}

const same = (a, b) => a.at.join() === b.at.join();
const load = () => { try { return JSON.parse(localStorage.getItem('car')); } catch { return null; } };

// The next thing to do for the current input: look up a place that is not chosen yet, else the route and its result
async function go(scroll = true) {
  clear(); el.result.innerHTML = '';
  const mine = turn;
  try {
    for (const key of ['from', 'to']) if (!place[key]) {
      if (el[key].value.trim()) await search(key, mine); else el[key].focus();
      return;
    }
    if (!el.date.value || !el.time.value) { el.status.textContent = '날짜와 출발 시각을 넣어 주세요.'; return; }
    el.status.textContent = '경로를 찾는 중…';
    const { from, to } = place, time = el.time.value, date = el.date.value, ymd = date.replaceAll('-', '');
    const depart = ymd + time.replace(':', ''), now = kstNow().toISOString().slice(0, 16).replace(/\D/g, '');
    let trip, note = depart < now ? '지난 시각이라 지금 교통 상황으로 계산했어요.' : '';
    try {
      const { routes: [route] } = await relay('/route', { from: from.at, to: to.at, ...(depart > now && { depart }) });
      if (route.result_code) throw new Error(`경로를 찾지 못했어요. (${route.result_msg})`);
      trip = { from, to, route, date, time, got: `${today()} ${nowHHMM()}` };
    } catch (e) {
      trip = load();
      if (!e.offline || !trip || !same(trip.from, from) || !same(trip.to, to)) throw e;
      note = `오프라인: ${trip.got}에 받은 경로로 계산했어요.`;
    }
    const tunnels = await grid.catch(() => { throw new Error('터널 자료를 불러오지 못했어요. 앱을 다시 열어 주세요.'); });
    if (mine !== turn) return;
    // Kakao's data has to stay current, so this copy is only used offline
    try { localStorage.setItem('car', JSON.stringify(trip)); } catch { /* full or blocked: no offline copy */ }
    el.status.textContent = '';
    const [h, m] = time.split(':').map(Number), dep = h * 60 + m, legs = roadLegs(trip.route, dep, tunnels);
    const sun = show(trip, ymd, dep, legs, CHECKING, note);
    if (scroll) el.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (!sun) return;
    const wx = await sky(legs, date);
    if (mine === turn) show(trip, ymd, dep, legs, wx, note);
  } catch (e) { if (mine === turn) el.status.textContent = e.message; }
}

// Returns whether the sun is up at any of the departures shown; without it there is nothing to ask a forecast for
function show({ from, to, route }, ymd, dep, legs, wx, note) {
  const r = simulate(legs, ymd, wx.clear), sunny = simulate(legs, ymd), { distance, duration } = route.summary;
  const roads = {}; // the three longest roads, in driving order, so people can tell which way was calculated
  for (const x of route.sections.flatMap(s => s.roads)) if (x.name) roads[x.name] = (roads[x.name] || 0) + x.distance;
  const main = Object.keys(roads).sort((a, b) => roads[b] - roads[a]).slice(0, 3);
  const via = Object.keys(roads).filter(n => main.includes(n)).join(' → ');
  let sun = false;
  const rows = [-60, -30, 0, 30, 60].filter(s => dep + s >= 0 && dep + s < 1440).map(s => {
    const x = s ? simulate(shiftLegs(legs, s), ymd, wx.clear) : r;
    sun ||= x.L + x.R + x.cloud > 0;
    return `<tr${s ? '' : ' aria-current="true"'}><th scope="row">${hhmm(dep + s)}</th><td>${min(x.sideL)}</td><td>${min(x.sideR)}</td><td>${min(x.glare)}</td></tr>`;
  }).join('');
  el.result.innerHTML = `<div class="card">
    <h2>${esc(from.name)} → ${esc(to.name)}</h2>
    <p class="muted">${+ymd.slice(4, 6)}월 ${+ymd.slice(6)}일 ${hhmm(dep)} 출발 → ${hhmm(dep + Math.round(duration / 60))} 도착 예상<br>
      ${(distance / 1000).toFixed(1)}km${via ? ` · ${esc(via)}` : ''}</p>
    <dl class="sides"><div><dt>운전석 쪽 (왼쪽)</dt><dd>햇빛 ${min(r.sideL)}</dd></div>
      <div><dt>조수석 쪽 (오른쪽)</dt><dd>햇빛 ${min(r.sideR)}</dd></div>
      <div><dt>정면 눈부심</dt><dd>${min(r.glare)}</dd></div></dl>
    <p class="muted">앞·뒤에서 오는 해 ${min(r.L + r.R - r.sideL - r.sideR)} ·${wx.clear ? ` 구름 ${min(r.cloud)} ·` : ''} 터널 ${min(r.tunnel)} · 해 없음 ${min(r.dark)} · 전체 ${min(r.total)}</p>
    ${sun ? `<p class="muted">${wx.said(r, `운전석 쪽 ${min(sunny.sideL)} · 조수석 쪽 ${min(sunny.sideR)} · 정면 눈부심 ${min(sunny.glare)}`)}</p>` : ''}
    ${note ? `<p class="warn">${esc(note)}</p>` : ''}
  </div>
  <div class="card"><h2>출발 시각을 바꾸면</h2>
    <table><thead><tr><th scope="col">출발</th><th scope="col">운전석 쪽</th><th scope="col">조수석 쪽</th><th scope="col">정면 눈부심</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="muted">교통 상황은 같다고 보고 계산해서, 실제와 몇 분 다를 수 있어요.</p>
  </div>
  <ul class="notes">
    <li>차가 가는 방향을 바라볼 때 기준이에요. 뒷좌석도 같은 쪽이면 결과가 같아요.</li>
    <li>정면 눈부심은 낮은 해(높이 25° 아래)가 가는 방향에서 좌우 25° 안에 있는 시간이에요. 앞·뒤에서 오는 해에도 들어 있어요.</li>
    <li>산과 건물 그림자는 반영하지 않았어요. 한낮처럼 해가 높이 뜨면, 옆 창으로 드는 시간은 이보다 짧아요.</li>
    <li>100m보다 짧은 터널과 지하차도는 빠져 있어요.</li>
    ${SKY_NOTES}
    <li>출발지와 도착지는 장소와 경로를 찾을 때 카카오로 보내고, 마지막 경로는 이 기기에만 저장해요.</li>
  </ul>`;
  return sun;
}

for (const key of ['from', 'to']) el[key].addEventListener('input', () => { place[key] = null; clear(); });
el.places.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = found[+b.dataset.i];
  place[picking] = { name: d.place_name, at: [+d.x, +d.y] };
  el[picking].value = d.place_name;
  go();
});
$('#carSwap').addEventListener('click', () => {
  [place.from, place.to] = [place.to, place.from];
  [el.from.value, el.to.value] = [el.to.value, el.from.value];
  clear(); // an open list was for the other field
  if (place.from && place.to) go();
});
$('#carForm').addEventListener('submit', e => { e.preventDefault(); go(); });

// Open on the last trip: the same departure time, today unless it was planned for a later day
const last = load();
el.date.value = last?.date > today() ? last.date : today();
el.time.value = last?.time || nowHHMM();
if (last) {
  for (const key of ['from', 'to']) { place[key] = last[key]; el[key].value = last[key].name; }
  go(false);
}
