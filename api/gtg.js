// Google tag gateway for advertisers — first-party proxy.
// vercel.json rewrites /metrics/* here; we forward to Google's gateway endpoint
// per Google's "Other" CDN instructions: Host = <TAG_ID>.fps.goog, forward all
// cookies and query strings, and pass the visitor's IP and geolocation.
// Verify: /metrics/healthy and /metrics/?validate_geo=healthy must both return "ok".

const TAG_ID = 'AW-801835270';
const MEASUREMENT_PATH = '/metrics';
const UPSTREAM = `https://${TAG_ID}.fps.goog`;

// Hop-by-hop / encoding headers that must not be copied between legs.
const SKIP_REQ = new Set(['host', 'connection', 'content-length', 'accept-encoding', 'transfer-encoding']);
const SKIP_RES = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection']);

// The tag file is about 270 KB and the same for everyone in a country, so the CDN
// keeps a copy for as long as Google lets a browser keep it. Everything else
// under /metrics/ is a visitor's own measurement request and is never stored.
const SCRIPT_CDN_SECONDS = 900;
const PERSONAL_HEADERS = new Set(['cookie', 'referer', 'if-none-match', 'if-modified-since']);

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export default async function handler(req, res) {
  const incoming = new URL(req.url, 'http://localhost');
  const subPath = incoming.searchParams.get('gtgpath') || '';
  incoming.searchParams.delete('gtgpath');
  // Vercel also passes the rewrite's own "path" value along; it is not Google's.
  if (incoming.searchParams.get('path') === subPath) incoming.searchParams.delete('path');
  const qs = incoming.searchParams.toString();
  const target = `${UPSTREAM}${MEASUREMENT_PATH}/${subPath}${qs ? `?${qs}` : ''}`;

  // Google also loads a second tag file (Analytics) from a short encoded path. Encoded
  // measurement requests are far longer, and only a JavaScript answer is ever stored.
  const isEncodedScript = !qs && /^[\w-]{20,80}$/.test(subPath);
  const isScript = req.method === 'GET'
    && ((subPath === '' && !qs) || subPath === 'gtag/js' || isEncodedScript);

  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (SKIP_REQ.has(k) || k.startsWith('x-vercel-')) continue;
    // A shared copy must not be built from one visitor's cookies.
    if (isScript && PERSONAL_HEADERS.has(k)) continue;
    headers[k] = v;
  }

  // Visitor IP and geolocation (Vercel edge-provided headers).
  const h = req.headers;
  const ip = h['x-real-ip'] || (h['x-forwarded-for'] || '').split(',')[0].trim();
  if (ip) headers['x-forwarded-for'] = ip;
  const country = h['x-vercel-ip-country'];
  const region = h['x-vercel-ip-country-region'];
  if (country) headers['x-forwarded-country'] = country;
  if (region && !isScript) headers['x-forwarded-region'] = region;
  if (country && region && !isScript) headers['x-forwarded-countryregion'] = `${country}-${region}`;
  const lat = h['x-vercel-ip-latitude'];
  const lng = h['x-vercel-ip-longitude'];
  // Header values must be plain ASCII, or fetch() throws and the tag fails to
  // load. Keep Vercel's percent-encoded city when it has special characters.
  const rawCity = h['x-vercel-ip-city'] || '';
  let city = '';
  try { city = decodeURIComponent(rawCity); } catch { city = rawCity; }
  if (/[^\x20-\x7e]/.test(city)) city = rawCity;
  if (lat && lng && !isScript) headers['x-forwarded-geolocation'] = `latlong=${lat},${lng};city=${city}`;

  const hasBody = !['GET', 'HEAD'].includes(req.method);
  let upstream;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers,
      body: hasBody ? await readBody(req) : undefined,
      redirect: 'manual',
    });
  } catch (err) {
    return res.status(502).send('Bad gateway');
  }

  res.status(upstream.status);
  upstream.headers.forEach((value, key) => {
    if (!SKIP_RES.has(key) && key !== 'set-cookie') res.setHeader(key, value);
  });
  const cookies = upstream.headers.getSetCookie?.() || [];
  const isJs = (upstream.headers.get('content-type') || '').includes('javascript');
  if (isScript && upstream.status === 200 && isJs) {
    res.setHeader('Vercel-CDN-Cache-Control', `max-age=${SCRIPT_CDN_SECONDS}`);
    res.setHeader('Vary', 'Accept-Encoding, X-Vercel-IP-Country');
  } else if (cookies.length) {
    res.setHeader('set-cookie', cookies);
  }

  res.end(Buffer.from(await upstream.arrayBuffer()));
}
