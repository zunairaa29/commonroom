const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { supabase: db, newClient } = require('./supabaseClient');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const SECURE = process.env.NODE_ENV === 'production' ? '; Secure' : '';
const HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
  ...(SECURE && { 'Strict-Transport-Security': 'max-age=31536000' })
};

const fail = (status, message, extra) => Object.assign(new Error(message), { status, extra });

// Run a Supabase query: give back the data, or turn the database error into a clear message.
async function q(query) {
  const { data, error } = await query;
  if (!error) return data;
  if (error.code === 'P0001') throw fail(400, error.message); // our own trigger messages
  if (error.code === '23505') throw fail(409, 'That already exists (or a request is already pending).');
  if (error.code === '23514') throw fail(400, 'Add a study time and a message of at least 20 characters.');
  console.error(error);
  throw fail(500, 'Something went wrong. Please try again.');
}

// Simple in-memory rate limit.
const hits = new Map();
function limit(key, max, minutes) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < minutes * 60000);
  if (list.length >= max) throw fail(429, 'Too many attempts. Please wait and try again.');
  hits.set(key, [...list, now]);
}

function send(res, status, data) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1e5) throw fail(413, 'Request too large.');
  }
  try { return JSON.parse(raw || '{}') || {}; } catch { throw fail(400, 'Invalid JSON.'); }
}

const text = (v, max = 120) => String(v || '').trim().slice(0, max);

// ---- sessions: Supabase tokens kept in HttpOnly cookies ----
const cookie = (name, value, age = 1209600) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${SECURE}`;
const setSession = (res, s) =>
  res.setHeader('Set-Cookie', [cookie('cr_access', s.access_token), cookie('cr_refresh', s.refresh_token)]);
const readCookies = (req) =>
  Object.fromEntries((req.headers.cookie || '').split(';').map((p) => p.trim().split('=')));

async function currentUser(req, res) {
  const c = readCookies(req);
  let user = c.cr_access ? (await db.auth.getUser(c.cr_access)).data.user : null;
  if (!user && c.cr_refresh) {
    const { data } = await newClient().auth.refreshSession({ refresh_token: c.cr_refresh });
    if (data.session) { setSession(res, data.session); user = data.user; }
  }
  if (!user) throw fail(401, 'Please sign in to continue.');
  const me = await getProfile(user.id);
  if (me.verification_status !== 'verified') throw fail(403, `Your account is ${me.verification_status}.`);
  return me;
}

// ---- profiles ----
const PROFILE = '*, user_subjects(subjects(id, code, name, department))';
const shape = (p) => ({
  ...p,
  subjects: (p.user_subjects || []).map((x) => x.subjects).sort((a, b) => a.code.localeCompare(b.code)),
  user_subjects: undefined, role: undefined, email: undefined
});
const getProfile = async (id) => q(db.from('profiles').select(PROFILE).eq('id', id).single());
const own = (p) => ({ ...shape(p), email: p.email });

async function signedIn(res, data) {
  setSession(res, data.session);
  send(res, 200, { user: own(await getProfile(data.user.id)) });
}

async function authRoutes(req, res, action) {
  if (action === 'logout') {
    const token = readCookies(req).cr_access;
    if (token) await db.auth.admin.signOut(token);
    res.setHeader('Set-Cookie', [cookie('cr_access', '', 0), cookie('cr_refresh', '', 0)]);
    return send(res, 200, { ok: true });
  }
  const body = await readBody(req);
  const email = text(body.email).toLowerCase();
  const password = String(body.password || '');
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  const auth = newClient().auth;

  if (action === 'register') {
    limit(`register:${ip}`, 5, 60);
    const name = text(body.name, 80);
    if (name.length < 2) throw fail(400, 'Please enter your full name.');
    if (password.length < 8) throw fail(400, 'Password must be at least 8 characters.');
    const ok = await q(db.from('allowed_domains').select('domain').eq('domain', email.split('@')[1] || ''));
    if (!ok.length) throw fail(400, 'Use your approved COMSATS student email.');
    const { data, error } = await auth.signUp({ email, password, options: { data: { name } } });
    if (error) throw fail(400, error.message);
    if (data.user) await q(db.from('profiles')
      .update({ major: text(body.major), year: text(body.year, 20) || 'Freshman' })
      .eq('id', data.user.id).eq('verification_status', 'pending'));
    return send(res, 200, { needsCode: true });
  }
  if (action === 'verify') {
    limit(`verify:${email}`, 5, 10);
    const { data, error } = await auth.verifyOtp({ email, token: text(body.code, 10), type: 'email' });
    if (error) throw fail(400, 'That code is wrong or has expired.');
    return signedIn(res, data);
  }
  if (action === 'resend') {
    limit(`cooldown:${email}`, 1, 1);
    limit(`resend:${email}`, 3, 60);
    const { error } = await auth.resend({ type: 'signup', email });
    if (error) throw fail(400, error.message);
    return send(res, 200, { ok: true });
  }
  if (action === 'login') {
    limit(`login:${ip}:${email}`, 10, 15);
    const { data, error } = await auth.signInWithPassword({ email, password });
    if (error?.code === 'email_not_confirmed') throw fail(403, 'Verify your email first.', { needsCode: true });
    if (error) throw fail(401, 'Incorrect email or password.');
    return signedIn(res, data);
  }
  throw fail(404, 'Not found.');
}

async function listRequests(me) {
  const rows = await q(db.from('study_requests')
    .select('*, subjects(code, name), sender:profiles!sender_id(*), receiver:profiles!receiver_id(*)')
    .or(`sender_id.eq.${me.id},receiver_id.eq.${me.id}`)
    .neq('status', 'cancelled').order('created_at', { ascending: false }));
  const view = (r, other) => ({
    id: r.id, subject_id: r.subject_id, subject_code: r.subjects.code, subject_name: r.subjects.name,
    proposed_time: r.proposed_time, message: r.message, status: r.status, created_at: r.created_at,
    person: {
      ...shape(other), email: r.status === 'accepted' ? other.email : null,
      sharedSlots: other.availability.filter((s) => me.availability.includes(s))
    }
  });
  const incoming = rows.filter((r) => r.receiver_id === me.id).map((r) => view(r, r.sender));
  const sent = rows.filter((r) => r.sender_id === me.id).map((r) => view(r, r.receiver));
  const partners = new Map();
  for (const r of [...incoming, ...sent].filter((x) => x.status === 'accepted')) {
    const p = partners.get(r.person.id) || { ...r.person, subjects: [], since: r.created_at };
    if (!p.subjects.some((s) => s.code === r.subject_code)) p.subjects.push({ code: r.subject_code, name: r.subject_name });
    partners.set(p.id, p);
  }
  return { incoming, sent, partners: [...partners.values()],
    pendingIncoming: incoming.filter((r) => r.status === 'pending').length };
}

async function listStudents(me, params) {
  const rows = await q(db.from('profiles').select(PROFILE).eq('verification_status', 'verified').neq('id', me.id));
  const requests = await q(db.from('study_requests').select('*').or(`sender_id.eq.${me.id},receiver_id.eq.${me.id}`));
  const mine = new Set(shape(me).subjects.map((s) => s.id));
  const search = (params.get('q') || '').toLowerCase();
  const subjectId = Number(params.get('subjectId'));
  const day = params.get('day');
  return rows.map((row) => {
    const s = shape(row);
    const rel = requests.filter((r) => r.sender_id === s.id || r.receiver_id === s.id);
    const pending = rel.find((r) => r.status === 'pending');
    const connected = rel.some((r) => r.status === 'accepted');
    const sharedSubjects = s.subjects.filter((x) => mine.has(x.id));
    const sharedSlots = s.availability.filter((x) => me.availability.includes(x));
    return { ...s, sharedSubjects, sharedSlots, matchCount: sharedSubjects.length, overlapCount: sharedSlots.length,
      email: connected ? row.email : null,
      relation: connected ? 'connected' : !pending ? 'none' : pending.sender_id === me.id ? 'outgoing_pending' : 'incoming_pending' };
  }).filter((s) =>
    (params.get('sharedOnly') !== 'true' || s.matchCount) &&
    (!subjectId || s.subjects.some((x) => x.id === subjectId)) &&
    (!day || s.availability.some((x) => x.startsWith(`${day}-`))) &&
    (!search || [s.name, s.major, s.year, s.bio, s.study_spot, ...s.subjects.map((x) => `${x.code} ${x.name}`)]
      .join(' ').toLowerCase().includes(search))
  ).sort((a, b) => b.matchCount - a.matchCount || b.overlapCount - a.overlapCount || a.name.localeCompare(b.name));
}

async function subjectList() {
  const rows = await q(db.from('subjects').select('*, user_subjects(count)').order('department').order('code'));
  return rows.map(({ user_subjects, ...s }) => ({ ...s, student_count: user_subjects[0]?.count || 0 }));
}

async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  if (req.method === 'POST' && url.pathname.startsWith('/api/auth/')) return authRoutes(req, res, url.pathname.split('/')[3]);

  if (route === 'GET /api/stats') {
    const count = async (table, column, value) =>
      (await db.from(table).select('*', { count: 'exact', head: true }).eq(column, value)).count || 0;
    const subjects = await subjectList();
    return send(res, 200, {
      students: await count('profiles', 'verification_status', 'verified'),
      accepted: await count('study_requests', 'status', 'accepted'),
      subjects: subjects.length,
      sampleSubjects: subjects.sort((a, b) => b.student_count - a.student_count).slice(0, 6)
    });
  }

  const me = await currentUser(req, res);
  if (route === 'GET /api/subjects') return send(res, 200, { subjects: await subjectList() });
  if (route === 'GET /api/students') return send(res, 200, { students: await listStudents(me, url.searchParams) });
  if (route === 'GET /api/requests') return send(res, 200, await listRequests(me));
  if (route === 'GET /api/me') {
    return send(res, 200, { user: own(me), pendingIncoming: (await listRequests(me)).pendingIncoming });
  }

  const body = req.method === 'DELETE' ? {} : await readBody(req);

  if (route === 'PUT /api/me') {
    const name = text(body.name, 80);
    if (name.length < 2) throw fail(400, 'Name must be at least 2 characters.');
    const semester = Number(body.semester);
    await q(db.from('profiles').update({
      name, major: text(body.major), year: text(body.year, 20) || 'Freshman', bio: text(body.bio, 320),
      study_spot: text(body.study_spot), campus: text(body.campus), department: text(body.department),
      degree_program: text(body.degree_program),
      semester: Number.isInteger(semester) && semester >= 1 && semester <= 12 ? semester : null,
      availability: [...new Set([].concat(body.availability || []))].map((s) => text(s, 24)).slice(0, 21)
    }).eq('id', me.id));
    const ids = [...new Set([].concat(body.subjectIds || []).map(Number).filter((n) => n > 0))];
    await q(db.from('user_subjects').delete().eq('user_id', me.id));
    if (ids.length) await q(db.from('user_subjects').insert(ids.map((id) => ({ user_id: me.id, subject_id: id }))));
    return send(res, 200, { user: own(await getProfile(me.id)) });
  }
  if (route === 'POST /api/subjects') {
    limit(`subject:${me.id}`, 5, 60);
    const code = text(body.code, 16).toUpperCase();
    const name = text(body.name, 80);
    if (!code || !name) throw fail(400, 'Both course code and subject name are required.');
    const subject = await q(db.from('subjects')
      .insert({ code, name, department: text(body.department, 40) || 'General' }).select().single());
    return send(res, 201, { subject: { ...subject, student_count: 0 } });
  }
  if (route === 'POST /api/requests') {
    await q(db.from('study_requests').insert({
      sender_id: me.id, receiver_id: String(body.receiverId), subject_id: Number(body.subjectId),
      proposed_time: text(body.proposedTime, 80), message: text(body.message, 400)
    }));
    return send(res, 201, { status: 'pending' });
  }

  const id = url.pathname.match(/^\/api\/requests\/(\d+)$/)?.[1];
  if (id && (req.method === 'PATCH' || req.method === 'DELETE')) {
    // Accept/decline: only the receiver. Cancel: only the sender.
    const cancel = req.method === 'DELETE';
    const status = cancel ? 'cancelled' : body.status;
    if (!cancel && !['accepted', 'rejected'].includes(status)) throw fail(400, 'Invalid status.');
    const changed = await q(db.from('study_requests')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', id).eq(cancel ? 'sender_id' : 'receiver_id', me.id).eq('status', 'pending').select('id'));
    if (!changed.length) throw fail(403, 'You cannot change this request.');
    return send(res, 200, { id, status });
  }
  throw fail(404, 'API endpoint not found.');
}

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript' };
function serveFile(res, pathname) {
  const file = path.join(PUBLIC, path.normalize(pathname === '/' ? '/index.html' : pathname));
  fs.readFile(file, (err, content) => {
    if (err || !file.startsWith(PUBLIC)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(content);
  });
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else serveFile(res, url.pathname);
  } catch (err) {
    if (!err.status) console.error(err);
    send(res, err.status || 500, { error: err.status ? err.message : 'Something went wrong.', ...err.extra });
  }
}).listen(PORT, () => console.log(`CommonRoom is running at http://localhost:${PORT}`));
