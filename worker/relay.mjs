// Kakao relay for the car mode (Cloudflare Worker). The REST key stays here as a secret, never in the app.
//   POST /places {query}             -> Kakao keyword search JSON
//   POST /route  {from, to, depart?} -> Kakao directions JSON; from/to = [lon, lat], depart = "YYYYMMDDHHMM" (KST,
//                                       in the future) for the traffic expected then, left out for traffic now
// POST keeps home and work places out of URLs, which end up in logs.
const ORIGINS = ['https://mrace1115.github.io', 'http://localhost:8137'];
const inKorea = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) &&
  p[0] > 124 && p[0] < 132 && p[1] > 33 && p[1] < 39;

// Kakao URL for a request, or null when the input is not valid
function kakaoUrl(path, b) {
  if (path === '/places' && typeof b.query === 'string' && b.query.trim() && b.query.length <= 100)
    return `https://dapi.kakao.com/v2/local/search/keyword.json?${new URLSearchParams({ query: b.query.trim() })}`;
  if (path === '/route' && inKorea(b.from) && inKorea(b.to) && (b.depart === undefined || /^\d{12}$/.test(b.depart)))
    return `https://apis-navi.kakaomobility.com/v1/${b.depart ? 'future/' : ''}directions?` +
      new URLSearchParams({ origin: b.from.join(), destination: b.to.join(), ...(b.depart && { departure_time: b.depart }) });
  return null;
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin');
    if (!ORIGINS.includes(origin)) return new Response('forbidden', { status: 403 });
    const headers = { 'Access-Control-Allow-Origin': origin, 'Content-Type': 'application/json' };
    const fail = (status, error) => new Response(JSON.stringify({ error }), { status, headers });
    if (req.method !== 'POST') return fail(405, 'POST only');
    // An Origin header is easy to fake outside a browser; the limit keeps one caller from using up Kakao's daily quota.
    const { success } = await env.LIMIT.limit({ key: req.headers.get('CF-Connecting-IP') || 'local' });
    if (!success) return fail(429, 'too many requests');
    const url = kakaoUrl(new URL(req.url).pathname, await req.json().catch(() => null) || {});
    if (!url) return fail(400, 'bad request');
    const res = await fetch(url, { headers: { Authorization: `KakaoAK ${env.KAKAO_REST_KEY}` } }).catch(() => null);
    // Status only: Kakao's error text can quote the key
    if (!res?.ok) return fail(502, `kakao ${res ? res.status : 'unreachable'}`);
    return new Response(res.body, { headers }); // streamed untouched: the free plan allows 10 ms of CPU per request
  },
};
