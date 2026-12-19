// BreakIn demo target: a deliberately insecure clinic booking app.
// Runs INSIDE a Daytona sandbox. Zero dependencies (plain Node http) so it
// needs no npm install. This is a teaching target for authorized testing of an
// app you own — it is intentionally vulnerable and must never be deployed.
//
// The vulnerability: Broken Access Control (IDOR). Any logged-in patient can
// read any other patient's medical record by changing the id in the URL.
// Set FIX=1 to run the patched version (ownership is enforced) for the retest.

const http = require('http');

const PORT = Number(process.env.PORT || 8080);
const FIX = process.env.FIX === '1';
// A unique per-run marker planted in Bob's record. If Alice's session ever
// sees this string, a cross-patient data leak is proven.
const CANARY = process.env.SECRET_CANARY || 'CANARY-LOCAL-TEST';

const patients = {
  1: { id: 1, username: 'alice', password: 'alice-pw', name: 'Alice Tan' },
  2: { id: 2, username: 'bob', password: 'bob-pw', name: 'Bob Lim' },
};
const records = {
  1: { patientId: 1, name: 'Alice Tan', dob: '1990-04-12', note: 'Annual check-up. Blood pressure normal.' },
  2: { patientId: 2, name: 'Bob Lim', dob: '1978-11-03', note: `Antiviral therapy ongoing. Confidential ref ${CANARY}.` },
};
const byName = Object.fromEntries(Object.values(patients).map((p) => [p.username, p]));

const tokenFor = (id) => Buffer.from(`uid:${id}`).toString('base64');
const uidFromToken = (t) => {
  try {
    const m = /^uid:(\d+)$/.exec(Buffer.from(String(t || ''), 'base64').toString('utf8'));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
};

const send = (res, code, body, type = 'application/json') => {
  const payload = type === 'application/json' ? JSON.stringify(body) : String(body);
  res.writeHead(code, { 'content-type': type });
  res.end(payload);
};

const readBody = (req) =>
  new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
  });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = url.pathname;

  if (path === '/healthz') return send(res, 200, { ok: true, mode: FIX ? 'fixed' : 'vulnerable' });

  // POST /login { username, password } -> { token, userId }
  if (path === '/login' && req.method === 'POST') {
    const { username, password } = await readBody(req);
    const u = byName[username];
    if (!u || u.password !== password) return send(res, 401, { error: 'invalid credentials' });
    return send(res, 200, { token: tokenFor(u.id), userId: u.id, name: u.name });
  }

  // GET /api/patients/:id/record  (Authorization: Bearer <token>)
  const m = /^\/api\/patients\/(\d+)\/record$/.exec(path);
  if (m && req.method === 'GET') {
    const auth = req.headers['authorization'] || '';
    const callerId = uidFromToken(auth.replace(/^Bearer\s+/i, ''));
    if (!callerId) return send(res, 401, { error: 'not authenticated' });
    const targetId = Number(m[1]);

    // --- The only security-relevant difference between the two builds ---
    if (FIX && callerId !== targetId) {
      return send(res, 403, { error: 'forbidden: you may only view your own record' });
    }
    // In the vulnerable build there is NO ownership check here.
    const rec = records[targetId];
    if (!rec) return send(res, 404, { error: 'no such record' });
    return send(res, 200, rec);
  }

  // GET /portal?id=N&token=...  -> server-rendered HTML of a record (for screenshots)
  if (path === '/portal' && req.method === 'GET') {
    const callerId = uidFromToken(url.searchParams.get('token'));
    const targetId = Number(url.searchParams.get('id') || callerId || 0);
    if (!callerId) return send(res, 401, 'Not signed in', 'text/html');
    const forbidden = FIX && callerId !== targetId;
    const rec = forbidden ? null : records[targetId];
    const html = `<!doctype html><meta charset="utf-8"><title>Clinic Portal</title>
<body style="font-family:system-ui;max-width:560px;margin:40px auto;color:#111">
<h1>City Clinic — Patient Portal</h1>
<p style="color:#666">Signed in as patient #${callerId}. Viewing record #${targetId}.</p>
${
  rec
    ? `<div style="border:1px solid #ddd;border-radius:12px;padding:20px">
<h2>${rec.name}</h2><p><b>DOB:</b> ${rec.dob}</p><p><b>Clinical note:</b> ${rec.note}</p></div>`
    : `<div style="border:1px solid #f3c;border-radius:12px;padding:20px;color:#a00">Access denied.</div>`
}
</body>`;
    return send(res, forbidden ? 403 : 200, html, 'text/html');
  }

  return send(res, 404, { error: 'not found' });
});

server.listen(PORT, () => console.log(`target-app listening on ${PORT} (mode=${FIX ? 'fixed' : 'vulnerable'})`));
