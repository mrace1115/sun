// Overpass API client for the build scripts: retries across two public servers.
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];

export async function overpass(query) {
  for (let i = 0; i < 6; i++) {
    try {
      const res = await fetch(SERVERS[i % SERVERS.length], { method: 'POST', body: new URLSearchParams({ data: query }),
        headers: { 'User-Agent': 'rail-sun-routes/0.1' }, signal: AbortSignal.timeout(600e3) });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${text.match(/<strong[^>]*>Error<\/strong>:([^<]*)/)?.[1] || ''}`);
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
