import { legPoly, simulate, findTrains, recommend, windowSeat, letterSeats, skyCell, sunThrough } from '../proto/lib.mjs';

export const $ = s => document.querySelector(s);
export const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const pad = n => String(n).padStart(2, '0');
export const hhmm = m => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}${m >= 1440 ? '(+1)' : ''}`;
const dur = m => (m >= 60 ? `${Math.floor(m / 60)}시간 ` : '') + `${m % 60}분`;
export const min = x => `${Math.round(x)}분`;
const SIDE = { L: '왼쪽', R: '오른쪽' };
const nums = t => t.nos.map(n => +n).join('·'); // coupled sets show every number: 45·9045
export const kstNow = () => new Date(Date.now() + 9 * 3600e3); // read with getUTC* = Korean wall clock
export const today = () => kstNow().toISOString().slice(0, 10);
export const nowHHMM = () => `${pad(kstNow().getUTCHours())}:${pad(kstNow().getUTCMinutes())}`;

// Cloud forecast along these legs: clear for simulate(), left out when there is none, and said(seen, plain) to put it into
// words: seen = the simulate() result with clear, plain = the text with the minutes of a clear day.
// Open-Meteo is free without a key for non-commercial use and wants a link where its data is shown. Each answer is kept
// per date and place, so a trip that was looked up before has its forecast offline too.
const SKY_DAYS = 7; // further ahead a forecast adds nothing, see sunThrough()
const without = note => ({ said: () => note });
export const CHECKING = without('구름 예보를 확인하는 중…');
export const SKY_NOTES = `<li>구름 예보는 빗나갈 수 있어요. 출발 전날 다시 보면 더 정확해요.</li>
    <li>구름 예보를 받을 때 지나는 곳의 대략적인 위치(약 50km 간격)와 날짜를 Open-Meteo로 보내요.</li>`;
export async function sky(legs, date) {
  const ahead = (Date.parse(date) - Date.parse(today())) / 864e5;
  if (ahead < 0 || ahead > SKY_DAYS) return without(`맑은 날 기준이에요. 구름 예보는 오늘부터 ${SKY_DAYS}일 뒤까지만 반영해요.`);
  let all; try { all = JSON.parse(localStorage.getItem('sky')); } catch { /* blocked or damaged: ask again */ }
  const day = (all ??= {})[date] ??= {}, cells = [...new Set(legs.flatMap(l => l.poly.pts.map(skyCell)))];
  const ask = cells.filter(c => !(Date.now() - day[c]?.at < 3600e3)); // anew after an hour
  if (ask.length) try {
    const part = i => ask.map(c => c.split(',')[i]).join();
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${part(0)}&longitude=${part(1)}&hourly=direct_normal_irradiance` +
      `&models=ecmwf_ifs025&timezone=Asia%2FSeoul&start_date=${date}&end_date=${date}`, { signal: AbortSignal.timeout(15000) });
    const beams = [await res.json()].flat().map(p => p.hourly.direct_normal_irradiance);
    if (beams.length !== ask.length || beams.some(b => b.length !== 24 || b.includes(null))) throw new Error('incomplete forecast');
    ask.forEach((c, i) => { day[c] = { at: Date.now(), beam: beams[i] }; });
    for (const d in all) if (d < today()) delete all[d];
    localStorage.setItem('sky', JSON.stringify(all));
  } catch { /* offline or no answer: use what is kept */ }
  if (!cells.every(c => day[c])) return without('구름 예보를 받지 못해서 맑은 날 기준으로 계산했어요.');
  const at = new Date(Math.min(...cells.map(c => day[c].at)) + 9 * 3600e3);
  return { clear: sunThrough(Object.fromEntries(cells.map(c => [c, day[c].beam])), date.replaceAll('-', '')),
    said: (seen, plain) => `${Math.round(seen.cloud) ? `구름 예보를 반영했어요. 맑으면 ${plain}이에요.<br>` : seen.L + seen.R ? '맑은 예보예요.<br>' : ''}예보: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>, ` +
      `${at.getUTCMonth() + 1}월 ${at.getUTCDate()}일 ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}에 받음` };
}

// Modes without a page of their own show the placeholder. ?. : a cached older index.html may lack the tabs or #car
$('.modes')?.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  document.querySelectorAll('.modes button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  const page = $(`#${b.dataset.mode}`) || $('#soon');
  for (const id of ['#train', '#car', '#soon']) $(id)?.toggleAttribute('hidden', $(id) !== page);
  if (page.id === 'car') import('./car.js').catch(() => { $('#carStatus').textContent = '화면을 불러오지 못했어요. 인터넷에 연결한 뒤 다시 열어 주세요.'; });
  $('#soon h2').textContent = b.textContent.replace(/^\S+\s/, '');
});

const el = { from: $('#from'), to: $('#to'), date: $('#date'), time: $('#time'), num: $('#num'),
  trains: $('#trains'), result: $('#result'), status: $('#status') };
let data, names, shown = [], turn = 0; // turn: a forecast that arrives after a newer tap or search is dropped

async function load() {
  const get = f => fetch(`../data/${f}`).then(r => { if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`); return r.json(); });
  const [meta, plan, stops, routes] = await Promise.all(['meta.json', 'plan.json', 'stops.json', 'routes.json'].map(get));
  const types = await get('types.json').catch(() => ({})); // optional: without it the number rule decides seat letters
  data = { plan, stops, routes, types };
  names = new Set(Object.values(stops).flatMap(t => t.stops.map(s => s[1])));
  $('#stations').innerHTML = [...names].sort((a, b) => a.localeCompare(b, 'ko')).map(n => `<option value="${esc(n)}">`).join('');
  $('#updated').textContent = `시간표 업데이트: ${new Date(Date.parse(meta.updated) + 9 * 3600e3).toISOString().slice(0, 10)}`;
  el.status.textContent = '';
  showTrains();
}

function showTrains() {
  turn++;
  el.result.innerHTML = '';
  const known = n => names?.has(n) || !names?.has(n.replace(/역$/, '')) ? n : n.replace(/역$/, ''); // "서울역" -> "서울"
  const from = known(el.from.value.trim()), to = known(el.to.value.trim()), ymd = el.date.value.replaceAll('-', '');
  shown = [];
  el.trains.innerHTML = '';
  if (!data) return;
  el.status.textContent = '';
  if (!from || !to || !ymd) return;
  const unknown = [from, to].filter(n => !names.has(n));
  if (unknown.length) { el.status.textContent = `역 이름을 목록에서 골라 주세요: ${unknown.join(', ')}`; return; }
  const [h, m] = (el.time.value || '00:00').split(':').map(Number), num = el.num.value.trim();
  shown = findTrains(data.stops, data.plan, from, to, ymd)
    .filter(t => t.dep >= h * 60 + m && (!num || t.nos.some(n => String(+n).includes(num))));
  el.status.textContent = shown.length ? `열차 ${shown.length}편 — 골라 주세요`
    : `조건에 맞는 열차가 없어요${el.time.value || num ? ' (출발 시각·열차번호를 지우면 전체가 보여요)' : ''}`;
  el.trains.innerHTML = shown.map((t, i) => `<li><button type="button" data-i="${i}" aria-pressed="false">` +
    `<b>${nums(t)}</b> ${hhmm(t.dep)} → ${hhmm(t.arr)} <span class="muted">${dur(t.arr - t.dep)}` +
    `${data.types[t.no] ? ` · ${esc(data.types[t.no][0])}` : ''}${t.confirmed ? '' : ' · 운행 미확인'}</span></button></li>`).join('');
}

async function showResult(t) {
  const mine = ++turn, date = el.date.value, ymd = date.replaceAll('-', ''), legs = [];
  for (let i = 1; i < t.stops.length; i++) {
    const a = t.stops[i - 1], b = t.stops[i], poly = legPoly(data.routes, a[0], b[0]);
    if (!poly || a[3] == null || b[2] == null) {
      el.result.innerHTML = `<p class="warn">${esc(a[1])}–${esc(b[1])} 구간 정보가 없어 계산할 수 없어요.</p>`;
      return;
    }
    legs.push({ poly, depMin: a[3], arrMin: b[2] });
  }
  // The side comes from a clear day: on past days the forecast did not pick it better. Clouds only shorten the minutes.
  const r = simulate(legs, ymd), rec = recommend(r);
  const pct = s => Math.round(rec.share[s] * 100);
  const first = t.stops[0], last = t.stops.at(-1), type = data.types[t.no]?.[0], updown = first[7];
  const letters = letterSeats(t.no, type) && /^[DU]$/.test(updown);
  const side = s => `${SIDE[s]}${letters ? ` (${windowSeat(s, updown)}열)` : ''}`;
  let advice;
  if (!rec.sunny) advice = '<p>이 구간은 해가 거의 들지 않아요 (밤이거나 대부분 터널).</p>';
  else if (rec.close) advice = `<p>양쪽 차이가 크지 않아요. ${side(rec.sunny)} 창가가 조금 더 밝아요.</p>`;
  else advice = `<p><span class="tag shade">햇빛 피하기</span> <b>${side(rec.shady)}</b> 창가</p>` +
    `<p><span class="tag sun">햇빛 쬐기</span> <b>${side(rec.sunny)}</b> 창가</p>`;
  const more = (l, r) => l >= r ? 'L' : 'R';
  const view = (tag, l, r) => l + r >= 1 ? `<p><span class="tag sea">${tag}</span> <b>${side(more(l, r))}</b> 창가 ` +
    `<span class="muted">왼쪽 ${min(l)} · 오른쪽 ${min(r)}</span></p>` : '';
  const scenery = view('바다', r.seaL, r.seaR) + view('강·호수', r.lakeL, r.lakeR) +
    (r.glowL + r.glowR >= 1 ? `<p><span class="tag sun">${r.glowFrom % 1440 < 720 ? '일출' : '노을'} ` +
      `${hhmm(Math.round(r.glowFrom))}~${hhmm(Math.round(r.glowTo))}</span> <b>${side(more(r.glowL, r.glowR))}</b> 창가</p>` : '');
  const warns = [
    !t.confirmed && '이 날짜는 운행계획이 아직 없어 최근 운행 기록으로 계산했어요. 실제 운행 여부를 확인하세요.',
    t.confirmed && !t.fitted && '운행계획과 기록의 구간이 달라 최근 운행 기록의 시각으로 계산했어요.',
    legs.some(l => l.poly.approx) && '일부 구간은 선로 정보가 없어 역 사이를 직선으로 계산했어요.',
    letters && data.stops[t.no].stops.some(s => /^S[가-힣]/.test(s[1])) &&
      '수서 노선 열차는 좌석 배치도에서 A·D열 방향을 아직 확인하지 않았어요. 예매 화면의 진행방향 화살표로 한 번 확인하세요.',
  ].filter(Boolean);
  const draw = wx => {
    const open = el.result.querySelector('details')?.open; // the forecast may arrive while someone is reading it
    const seen = simulate(legs, ymd, wx.clear), grey = wx.clear && seen.L + seen.R < 0.1 * (r.L + r.R);
    el.result.innerHTML = `<div class="card">
      <h2>${nums(t)}호${type ? ` ${esc(type)}` : ''} ${esc(first[1])} ${hhmm(first[3])} → ${esc(last[1])} ${hhmm(last[2])}</h2>
      ${t.nos.length > 1 ? `<p class="muted">${nums(t)}호는 한 열차로 연결해 함께 달려요. 어느 번호든 결과는 같아요.</p>` : ''}
      <div class="rec">${grey ? '<p>흐린 예보예요. 어느 쪽이든 해가 거의 들지 않을 것 같아요.</p>' : ''}${advice}</div>
      ${rec.sunny ? `<div class="bar" role="img" aria-label="햇빛 양 왼쪽 ${pct('L')}%, 오른쪽 ${pct('R')}%">
        <span style="width:${pct('L')}%"></span><span style="width:${pct('R')}%"></span></div>
        <p class="muted">햇빛 양 왼쪽 ${pct('L')}% · 오른쪽 ${pct('R')}%</p>` : ''}
      <p>직사광선 시간: 왼쪽 ${min(seen.L)} · 오른쪽 ${min(seen.R)}<br>
        <span class="muted">${wx.clear ? `구름 ${min(seen.cloud)} · ` : ''}터널 ${min(seen.tunnel)} · 해 없음 ${min(seen.dark)} · 전체 ${min(seen.total)}</span></p>
      ${rec.sunny ? `<p class="muted">${wx.said(seen, `왼쪽 ${min(r.L)} · 오른쪽 ${min(r.R)}`)}</p>` : ''}
      ${warns.map(w => `<p class="warn">${esc(w)}</p>`).join('')}
      <details${open ? ' open' : ''}><summary>구간별 보기</summary><ul>${seen.timeline.map((s, i) =>
        `<li>${esc(t.stops[i][1])} → ${esc(t.stops[i + 1][1])}: 왼쪽 ${min(s.L)} · 오른쪽 ${min(s.R)} · 터널 ${min(s.tunnel)}</li>`).join('')}</ul></details>
    </div>
    <div class="card"><h2>풍경</h2>
      ${scenery || '<p class="muted">이 구간에서는 낮 동안 바다나 큰 강·호수가 거의 보이지 않아요.</p>'}
    </div>
    <ul class="notes">
      <li>왼쪽·오른쪽은 열차 진행 방향을 바라볼 때 기준이에요. 역방향 좌석이면 내 몸 기준으로는 반대예요.</li>
      ${letters ? '<li>A·D열은 창가, B·C열은 통로 좌석이에요. 역방향 좌석이어도 같은 열이면 같은 창가예요.</li>' : ''}
      <li>산과 건물 그림자는 반영하지 않았어요. 앉을 쪽과 일출·노을은 맑은 날 기준이에요.</li>
      ${SKY_NOTES}
      <li>풍경은 선로에서 물까지의 거리로만 계산해요 (바다 2km, 강·호수 1km 이내). 산이나 방음벽에 가려질 수 있어요.</li>
      <li>시각은 운행계획 기준이며 지연은 반영하지 않았어요.</li>
    </ul>`;
  };
  draw(CHECKING);
  el.result.scrollIntoView({ behavior: 'smooth', block: 'start' }); // on a phone it starts below the list
  if (!rec.sunny) return;
  const wx = await sky(legs, date);
  if (mine === turn) draw(wx);
}

el.trains.addEventListener('click', e => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  el.trains.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  showResult(shown[+b.dataset.i]);
});
$('#swap').addEventListener('click', () => { [el.from.value, el.to.value] = [el.to.value, el.from.value]; showTrains(); });
el.date.addEventListener('change', () => { el.time.value = el.date.value === today() ? nowHHMM() : ''; showTrains(); });
for (const x of [el.from, el.to, el.time, el.num]) x.addEventListener('input', showTrains);
const online = () => { if (!navigator.onLine) el.status.textContent = '오프라인: 저장된 시간표로 계산해요'; };
addEventListener('offline', online);

el.date.value = today();
el.time.value = nowHHMM();
load().then(online).catch(e => { el.status.textContent = `시간표를 불러오지 못했어요. 인터넷에 연결한 뒤 다시 열어 주세요. (${e.message})`; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
