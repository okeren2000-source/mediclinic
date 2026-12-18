const ALLOWED_ORIGINS = [
  'https://mediclinic.lasertips.co.il',
  'https://lp.lasertips.co.il',
];

// Set in Vercel project env vars. Never commit the webhook URL: this repo is public.
const ZAPIER_WEBHOOK = process.env.ZAPIER_WEBHOOK_URL;
// Optional shared secret, sent to Zapier as `lead_secret`; the Zap's Filter step should require it.
const LEAD_SECRET = process.env.LEAD_SECRET;
const RECAPTCHA_SECRET = process.env.RECAPTCHA_SECRET_KEY;
const RECAPTCHA_SCORE_THRESHOLD = 0.5;

export default async function handler(req, res) {
  const origin = req.headers.origin || '';

  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  if (!ALLOWED_ORIGINS.includes(origin)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const { recaptcha_token, lead_secret: _ignored, ...rest } = body || {};

  const name = String(rest.full_name || '').trim();
  const phone = String(rest.phone_number || '').trim();
  const interest = String(rest.interest || '').trim();

  // Mirror the client-side rules so empty or malformed leads never reach Zapier.
  if (name.split(/\s+/).filter(w => w.length >= 2).length < 2) {
    return res.status(422).json({ error: 'Invalid name' });
  }
  if (!/^05\d{8}$/.test(phone) && !/^0[234789]\d{7}$/.test(phone)) {
    return res.status(422).json({ error: 'Invalid phone' });
  }
  if (!interest) {
    return res.status(422).json({ error: 'Missing interest' });
  }

  const verifyRes = await fetch(
    `https://www.google.com/recaptcha/api/siteverify?secret=${RECAPTCHA_SECRET}&response=${recaptcha_token}`,
    { method: 'POST' }
  );
  const captcha = await verifyRes.json();

  if (!captcha.success || captcha.score < RECAPTCHA_SCORE_THRESHOLD) {
    return res.status(400).json({ error: 'reCAPTCHA verification failed' });
  }

  if (!ZAPIER_WEBHOOK) {
    console.error('ZAPIER_WEBHOOK_URL is not set');
    return res.status(500).json({ error: 'Server misconfigured' });
  }

  if (LEAD_SECRET) rest.lead_secret = LEAD_SECRET;

  const zapierRes = await fetch(ZAPIER_WEBHOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(rest),
  });

  if (!zapierRes.ok) {
    return res.status(502).json({ error: 'Bad Gateway' });
  }

  return res.status(200).json({ ok: true });
}
