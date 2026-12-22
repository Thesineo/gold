// Concave AI lead intake. One endpoint for the Contact form and the Pricing
// pop-up. For every submission it: (1) emails the team, (2) sends a
// personalized confirmation to the sender, (3) adds a row to the Notion CRM.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, n);
const oneLine = (s, n) => clip(s, n).replace(/[\r\n]+/g, ' ');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const REQ_LABEL = {
  'Data transformation': 'data transformation',
  'Data labeling and annotation': 'data labeling and annotation',
  'Data versioning and lineage': 'data versioning and lineage',
  'Data observability and remediation': 'data observability and remediation',
  'Data governance': 'data governance',
  'Integrations': 'integrations',
};

function cors(env, req) {
  const origin = req.headers.get('Origin') || '';
  const ok = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).includes(origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : 'null',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

export default {
  async fetch(req, env, ctx) {
    const headers = cors(env, req);
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (req.method !== 'POST') return json({ ok: false }, 405);
    if (headers['Access-Control-Allow-Origin'] === 'null') return json({ ok: false, error: 'origin' }, 403);

    let b;
    try { b = await req.json(); } catch { return json({ ok: false, error: 'bad json' }, 400); }

    // Honeypot: real visitors never fill this hidden field.
    if (b.website) return json({ ok: true });

    const lead = {
      firstName: oneLine(b.firstName, 80),
      lastName: oneLine(b.lastName, 80),
      company: oneLine(b.company, 120),
      jobTitle: oneLine(b.jobTitle, 120),
      email: oneLine(b.email, 200).toLowerCase(),
      message: clip(b.message, 5000),
      source: oneLine(b.source, 60),
      plan: oneLine(b.plan, 40),
      requirement: oneLine(b.requirement, 80),
      page: oneLine(b.page, 40) || 'contact',
      submittedAt: new Date().toISOString(),
    };
    if (!EMAIL_RE.test(lead.email) || !lead.firstName) return json({ ok: false, error: 'invalid' }, 422);

    const [team, confirm, notion] = await Promise.allSettled([
      sendTeamEmail(env, lead),
      sendConfirmation(env, lead),
      createNotionRow(env, lead),
    ]);
    // Success if the team can see the lead somewhere (email or CRM).
    const stored = team.status === 'fulfilled' || notion.status === 'fulfilled';
    if (team.status === 'rejected') console.log('team email failed', String(team.reason));
    if (confirm.status === 'rejected') console.log('confirmation failed', String(confirm.reason));
    if (notion.status === 'rejected') console.log('notion failed', String(notion.reason));
    return json({ ok: stored }, stored ? 200 : 502);
  },
};

async function resendSend(env, p) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.FROM_EMAIL, reply_to: p.reply_to || env.REPLY_TO, to: p.to, subject: p.subject, html: p.html, text: p.text }),
  });
  if (!r.ok) throw new Error(`resend ${r.status} ${await r.text()}`);
}

async function brevoSend(env, p) {
  const m = /^(.*)<(.+)>$/.exec(env.FROM_EMAIL || '');
  const sender = m ? { name: m[1].trim() || 'Concave AI', email: m[2].trim() } : { email: env.FROM_EMAIL };
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender, to: p.to.map((email) => ({ email })), replyTo: { email: p.reply_to || env.REPLY_TO }, subject: p.subject, htmlContent: p.html, textContent: p.text }),
  });
  if (!r.ok) throw new Error(`brevo ${r.status} ${await r.text()}`);
}

// Sends through every configured provider in order until one accepts the
// message, so a quota problem at one provider does not lose the email.
async function resend(env, payload) {
  const providers = [];
  if (env.BREVO_API_KEY) providers.push(brevoSend);
  if (env.RESEND_API_KEY) providers.push(resendSend);
  if (!providers.length) throw new Error('no email provider configured');
  const errors = [];
  for (const send of providers) {
    try { return await send(env, payload); } catch (e) { errors.push(String(e).slice(0, 200)); }
  }
  throw new Error(errors.join(' | '));
}

const fullName = (l) => `${l.firstName} ${l.lastName}`.trim();

async function sendTeamEmail(env, l) {
  const to = (env.TEAM_EMAILS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const kind = l.plan ? `${l.plan} plan inquiry` : 'Contact form';
  const rows = [
    ['Name', fullName(l)], ['Company', l.company], ['Job title', l.jobTitle], ['Email', l.email],
    ['Plan', l.plan], ['Requirement', l.requirement], ['Heard about us', l.source],
    ['Page', l.page], ['Received', l.submittedAt],
  ].filter((r) => r[1]);
  const table = rows.map(([k, v]) => `<tr><td style="padding:8px 16px 8px 0;color:#6b6b6b;font-size:14px;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:8px 0;font-size:14px;color:#111">${esc(v)}</td></tr>`).join('');
  const html = `<div style="font-family:Inter,Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#111">
<p style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6b6b6b;margin:0 0 8px">New lead · ${esc(kind)}</p>
<h2 style="font-weight:500;font-size:22px;margin:0 0 20px">${esc(fullName(l))}${l.company ? ' at ' + esc(l.company) : ''}</h2>
<table style="border-collapse:collapse;margin-bottom:20px">${table}</table>
<div style="background:#f4f3ef;border-radius:12px;padding:16px 18px;font-size:15px;line-height:1.6;white-space:pre-wrap">${esc(l.message) || '(no message)'}</div>
<p style="margin:20px 0 0"><a href="mailto:${esc(l.email)}" style="background:#111;color:#fff;text-decoration:none;padding:10px 18px;border-radius:999px;font-size:14px">Reply to ${esc(l.firstName)}</a></p></div>`;
  const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n') + `\n\n${l.message}`;
  await resend(env, { to, reply_to: l.email, subject: `New lead: ${oneLine(fullName(l), 60)}${l.company ? ' (' + oneLine(l.company, 60) + ')' : ''} · ${kind}`, html, text });
}

async function sendConfirmation(env, l) {
  const area = REQ_LABEL[l.requirement];
  const re = area ? ` about ${area}` : '';
  const co = l.company ? ` from ${l.company}` : '';
  const p = (t, m = 16) => `<p style="font-size:16px;line-height:1.7;color:#222;margin:0 0 ${m}px">${t}</p>`;
  const body1 = `Thank you for reaching out${esc(re)}. We have received your message${esc(co)}, and the right person on our team is reviewing it.`;
  const body2 = `You will hear from us within 48 hours. If anything is time sensitive, just reply to this email.`;
  const html = `<!doctype html><html><body style="margin:0;background:#f4f3ef"><div style="max-width:560px;margin:0 auto;padding:32px 16px;font-family:Inter,Arial,sans-serif">
<div style="background:#fff;border-radius:18px;padding:34px 34px 36px">
<table role="presentation" style="border-collapse:collapse;margin:0 0 26px"><tr><td style="padding:0 12px 0 0;vertical-align:middle"><img src="https://theconcaveai.com/logo.png" width="40" height="40" alt="Concave AI" style="display:block;border:0;border-radius:8px"></td><td style="vertical-align:middle;font-size:19px;font-weight:600;color:#111;letter-spacing:-.01em">Concave AI</td></tr></table>
<h1 style="font-size:24px;font-weight:500;letter-spacing:-.02em;margin:0 0 18px;color:#111">Hi ${esc(l.firstName)},</h1>
${p(body1)}${p(body2, 28)}
<p style="font-size:16px;line-height:1.7;color:#222;margin:0">Best regards,<br><strong>The Concave AI Team</strong></p>
</div>
<div style="padding:18px 8px 0;font-size:12px;line-height:1.7;color:#8a8a8a"><a href="https://theconcaveai.com" style="color:#8a8a8a">theconcaveai.com</a> · <a href="mailto:hello@theconcaveai.com" style="color:#8a8a8a">hello@theconcaveai.com</a></div>
</div></body></html>`;
  const text = `Hi ${l.firstName},\n\nThank you for reaching out${re}. We have received your message${co}, and the right person on our team is reviewing it.\n\n${body2}\n\nBest regards,\nThe Concave AI Team\nhello@theconcaveai.com`;
  await resend(env, { to: [l.email], subject: `We received your message, ${oneLine(l.firstName, 40)}`, html, text });
}

// Writes the lead into the Notion database. It reads the database's own
// columns first and fills only the ones that exist (matched by name and type),
// so it works with your existing "Concave AI Inbound CRM" as it is. Anything
// that has no column goes into the page body instead.
const NOTION_HEAD = (env) => ({ Authorization: `Bearer ${env.NOTION_TOKEN}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' });

function notionValue(type, v) {
  const text = String(v ?? '');
  switch (type) {
    case 'title': return { title: [{ text: { content: text.slice(0, 2000) } }] };
    case 'rich_text': return { rich_text: text ? [{ text: { content: text.slice(0, 2000) } }] : [] };
    case 'email': return { email: text || null };
    case 'select': return { select: text ? { name: text.replace(/,/g, ' ').slice(0, 100) } : null };
    case 'multi_select': return { multi_select: text ? [{ name: text.replace(/,/g, ' ').slice(0, 100) }] : [] };
    case 'date': return { date: { start: text } };
    case 'url': return null;
    default: return null;
  }
}

async function createNotionRow(env, l) {
  const dbRes = await fetch(`https://api.notion.com/v1/databases/${env.NOTION_DATABASE_ID}`, { headers: NOTION_HEAD(env) });
  if (!dbRes.ok) throw new Error(`notion db ${dbRes.status} ${await dbRes.text()}`);
  const db = await dbRes.json();
  const props = Object.entries(db.properties).map(([name, p]) => ({ name, key: name.toLowerCase().trim(), type: p.type }));

  const fields = [
    { label: 'Name', names: [], type: 'title', value: fullName(l) || l.email },
    { label: 'Email', names: ['email', 'work email'], type: 'email', value: l.email },
    { label: 'Company', names: ['company', 'company name', 'organization'], value: l.company },
    { label: 'Job title', names: ['job title', 'title', 'role'], value: l.jobTitle },
    { label: 'Message', names: ['description', 'message', 'notes', 'enquiry', 'inquiry'], value: l.message },
    { label: 'Requirement', names: ['requirement', 'interest', 'service'], value: l.requirement },
    { label: 'Plan', names: ['plan', 'tier'], value: l.plan },
    { label: 'Heard about us', names: ['source', 'lead source', 'heard about us'], value: l.source },
    { label: 'Page', names: ['page', 'form'], value: l.page },
    { label: 'Status', names: ['status', 'stage'], value: 'New', onlySelect: true },
    { label: 'Date added', names: ['date added', 'submitted', 'date', 'created'], type: 'date', value: l.submittedAt },
  ];

  const properties = {};
  const unplaced = [];
  for (const f of fields) {
    if (!f.value) continue;
    const want = f.type;
    const p = props.find((q) => (want === 'title' ? q.type === 'title' : f.names.includes(q.key) && (!want || q.type === want) && (!f.onlySelect || q.type === 'select')));
    const val = p && !properties[p.name] ? notionValue(p.type, f.value) : null;
    if (val) properties[p.name] = val;
    else if (f.label !== 'Status') unplaced.push(f);
  }
  const lines = unplaced.filter((f) => f.label !== 'Message' && f.label !== 'Name').map((f) => `${f.label}: ${f.value}`);
  const para = (c) => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ text: { content: c } }] } });
  const children = [];
  if (lines.length) children.push(para(lines.join('\n')));
  if (l.message) l.message.match(/[\s\S]{1,1900}/g).slice(0, 20).forEach((c) => children.push(para(c)));

  const r = await fetch('https://api.notion.com/v1/pages', {
    method: 'POST',
    headers: NOTION_HEAD(env),
    body: JSON.stringify({ parent: { database_id: env.NOTION_DATABASE_ID }, properties, children }),
  });
  if (!r.ok) throw new Error(`notion ${r.status} ${await r.text()}`);
}
