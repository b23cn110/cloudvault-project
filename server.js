// CloudVault backend — zero external dependencies (pure Node.js core modules).
// Run with: node server.js   (defaults to http://localhost:4000)

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');

const ROOT = __dirname;
const DB_PATH = path.join(ROOT, 'db.json');
const UPLOADS_DIR = path.join(ROOT, 'uploads');
const FRONTEND_DIR = path.join(ROOT, '..', 'frontend');
const PORT = process.env.PORT || 4000;

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// ---------- Tiny JSON datastore ----------
function loadDB() {
  if (!fs.existsSync(DB_PATH)) {
    const empty = { users: [], projects: [], activity: [], sessions: {} };
    fs.writeFileSync(DB_PATH, JSON.stringify(empty, null, 2));
    return empty;
  }
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
}
let db = loadDB();
function saveDB() {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

// ---------- Helpers ----------
function id() {
  return crypto.randomBytes(9).toString('hex');
}
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function sendJSON(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
  });
  res.end(data);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 50 * 1024 * 1024) { // 50MB cap
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch (e) { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}
function getUserFromReq(req) {
  const auth = req.headers['authorization'] || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return null;
  const userId = db.sessions[token];
  if (!userId) return null;
  return db.users.find((u) => u.id === userId) || null;
}
function logActivity(projectId, userName, action, detail) {
  db.activity.unshift({
    id: id(),
    projectId,
    userName,
    action,
    detail,
    at: new Date().toISOString(),
  });
  db.activity = db.activity.slice(0, 500); // cap log size
}
function publicProject(p) {
  return {
    id: p.id, name: p.name, description: p.description, techStack: p.techStack,
    status: p.status, isPublic: p.isPublic, ownerName: p.ownerName,
    createdAt: p.createdAt, updatedAt: p.updatedAt,
    fileCount: Object.keys(p.files).length,
    shareToken: p.shareToken,
  };
}
function safeName(name) {
  return name.replace(/[^a-zA-Z0-9_.\- ]/g, '_');
}

// ---------- Route handlers ----------
async function handleSignup(req, res) {
  const { name, email, password } = await readBody(req);
  if (!name || !email || !password) return sendJSON(res, 400, { error: 'name, email and password are required' });
  if (db.users.find((u) => u.email.toLowerCase() === email.toLowerCase())) {
    return sendJSON(res, 409, { error: 'An account with that email already exists' });
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const user = { id: id(), name, email, salt, passwordHash: hashPassword(password, salt), createdAt: new Date().toISOString() };
  db.users.push(user);
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = user.id;
  saveDB();
  sendJSON(res, 201, { token, user: { id: user.id, name: user.name, email: user.email } });
}

async function handleLogin(req, res) {
  const { email, password } = await readBody(req);
  const user = db.users.find((u) => u.email.toLowerCase() === (email || '').toLowerCase());
  if (!user || hashPassword(password || '', user.salt) !== user.passwordHash) {
    return sendJSON(res, 401, { error: 'Invalid email or password' });
  }
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[token] = user.id;
  saveDB();
  sendJSON(res, 200, { token, user: { id: user.id, name: user.name, email: user.email } });
}

async function handleCreateProject(req, res, user) {
  const { name, description, techStack, status, isPublic } = await readBody(req);
  if (!name) return sendJSON(res, 400, { error: 'Project name is required' });
  const project = {
    id: id(),
    ownerId: user.id,
    ownerName: user.name,
    name,
    description: description || '',
    techStack: techStack || '',
    status: status || 'In Progress',
    isPublic: !!isPublic,
    shareToken: crypto.randomBytes(8).toString('hex'),
    files: {}, // filename -> [{version, storedName, size, uploadedBy, uploadedAt}]
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  db.projects.push(project);
  logActivity(project.id, user.name, 'created project', name);
  saveDB();
  sendJSON(res, 201, publicProject(project));
}

function handleListProjects(req, res, user, query) {
  const search = (query.search || '').toLowerCase();
  const tag = (query.tag || '').toLowerCase();
  let list = db.projects.filter((p) => p.ownerId === user.id);
  if (search) {
    list = list.filter((p) =>
      p.name.toLowerCase().includes(search) ||
      p.description.toLowerCase().includes(search) ||
      Object.keys(p.files).some((f) => f.toLowerCase().includes(search))
    );
  }
  if (tag) list = list.filter((p) => p.techStack.toLowerCase().includes(tag));
  list.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  sendJSON(res, 200, list.map(publicProject));
}

function findProjectOr404(res, id) {
  const project = db.projects.find((p) => p.id === id);
  if (!project) { sendJSON(res, 404, { error: 'Project not found' }); return null; }
  return project;
}

function handleGetProject(req, res, user, projectId) {
  const project = findProjectOr404(res, projectId);
  if (!project) return;
  if (project.ownerId !== user.id && !project.isPublic) return sendJSON(res, 403, { error: 'This project is private' });
  sendJSON(res, 200, { ...publicProject(project), files: project.files });
}

async function handlePatchProject(req, res, user, projectId) {
  const project = findProjectOr404(res, projectId);
  if (!project) return;
  if (project.ownerId !== user.id) return sendJSON(res, 403, { error: 'Only the owner can edit this project' });
  const body = await readBody(req);
  ['name', 'description', 'techStack', 'status', 'isPublic'].forEach((k) => {
    if (body[k] !== undefined) project[k] = body[k];
  });
  project.updatedAt = new Date().toISOString();
  logActivity(project.id, user.name, 'updated project settings', '');
  saveDB();
  sendJSON(res, 200, publicProject(project));
}

function handleDeleteProject(req, res, user, projectId) {
  const project = findProjectOr404(res, projectId);
  if (!project) return;
  if (project.ownerId !== user.id) return sendJSON(res, 403, { error: 'Only the owner can delete this project' });
  db.projects = db.projects.filter((p) => p.id !== projectId);
  const dir = path.join(UPLOADS_DIR, projectId);
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  saveDB();
  sendJSON(res, 200, { ok: true });
}

async function handleUploadFile(req, res, user, projectId) {
  const project = findProjectOr404(res, projectId);
  if (!project) return;
  if (project.ownerId !== user.id) return sendJSON(res, 403, { error: 'Only the owner can upload files' });
  const { filename, contentBase64 } = await readBody(req);
  if (!filename || !contentBase64) return sendJSON(res, 400, { error: 'filename and contentBase64 are required' });
  const clean = safeName(filename);
  const projectDir = path.join(UPLOADS_DIR, projectId);
  if (!fs.existsSync(projectDir)) fs.mkdirSync(projectDir, { recursive: true });
  const versions = project.files[clean] || [];
  const version = versions.length + 1;
  const storedName = `v${version}__${clean}`;
  const buffer = Buffer.from(contentBase64, 'base64');
  fs.writeFileSync(path.join(projectDir, storedName), buffer);
  versions.push({ version, storedName, size: buffer.length, uploadedBy: user.name, uploadedAt: new Date().toISOString() });
  project.files[clean] = versions;
  project.updatedAt = new Date().toISOString();
  logActivity(project.id, user.name, version === 1 ? 'uploaded file' : `uploaded new version (v${version})`, clean);
  saveDB();
  sendJSON(res, 201, { filename: clean, version, size: buffer.length });
}

function handleDownloadFile(req, res, user, projectId, filename, query) {
  const project = findProjectOr404(res, projectId);
  if (!project) return;
  if (project.ownerId !== user.id && !project.isPublic) return sendJSON(res, 403, { error: 'This project is private' });
  const versions = project.files[filename];
  if (!versions || !versions.length) return sendJSON(res, 404, { error: 'File not found' });
  const wanted = query.version ? parseInt(query.version, 10) : versions[versions.length - 1].version;
  const entry = versions.find((v) => v.version === wanted);
  if (!entry) return sendJSON(res, 404, { error: 'Version not found' });
  const filePath = path.join(UPLOADS_DIR, projectId, entry.storedName);
  if (!fs.existsSync(filePath)) return sendJSON(res, 404, { error: 'File missing on disk' });
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Access-Control-Allow-Origin': '*',
  });
  fs.createReadStream(filePath).pipe(res);
}

function handleDeleteFile(req, res, user, projectId, filename) {
  const project = findProjectOr404(res, projectId);
  if (!project) return;
  if (project.ownerId !== user.id) return sendJSON(res, 403, { error: 'Only the owner can delete files' });
  if (!project.files[filename]) return sendJSON(res, 404, { error: 'File not found' });
  const dir = path.join(UPLOADS_DIR, projectId);
  project.files[filename].forEach((v) => {
    const p = path.join(dir, v.storedName);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  });
  delete project.files[filename];
  project.updatedAt = new Date().toISOString();
  logActivity(project.id, user.name, 'deleted file', filename);
  saveDB();
  sendJSON(res, 200, { ok: true });
}

function handleShareRotate(req, res, user, projectId) {
  const project = findProjectOr404(res, projectId);
  if (!project) return;
  if (project.ownerId !== user.id) return sendJSON(res, 403, { error: 'Only the owner can manage sharing' });
  project.shareToken = crypto.randomBytes(8).toString('hex');
  saveDB();
  sendJSON(res, 200, { shareToken: project.shareToken });
}

function handleShareView(req, res, token) {
  const project = db.projects.find((p) => p.shareToken === token);
  if (!project) return sendJSON(res, 404, { error: 'Invalid or expired share link' });
  sendJSON(res, 200, { ...publicProject(project), files: project.files });
}

function handleActivity(req, res, user, projectId) {
  const project = findProjectOr404(res, projectId);
  if (!project) return;
  if (project.ownerId !== user.id && !project.isPublic) return sendJSON(res, 403, { error: 'This project is private' });
  sendJSON(res, 200, db.activity.filter((a) => a.projectId === projectId).slice(0, 100));
}

// ---------- Static frontend ----------
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
function serveStatic(req, res, pathname) {
  let filePath = pathname === '/' ? '/index.html' : pathname;
  const full = path.join(FRONTEND_DIR, filePath);
  if (!full.startsWith(FRONTEND_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    const index = path.join(FRONTEND_DIR, 'index.html');
    if (fs.existsSync(index)) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return fs.createReadStream(index).pipe(res);
    }
    res.writeHead(404); return res.end('Not found');
  }
  const ext = path.extname(full);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
}

// ---------- Router ----------
const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;
  const query = parsed.query;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    });
    return res.end();
  }

  if (!pathname.startsWith('/api/')) return serveStatic(req, res, pathname);

  try {
    // Public, no-auth routes
    if (pathname === '/api/signup' && req.method === 'POST') return await handleSignup(req, res);
    if (pathname === '/api/login' && req.method === 'POST') return await handleLogin(req, res);
    let m = pathname.match(/^\/api\/share\/([a-f0-9]+)$/);
    if (m && req.method === 'GET') return handleShareView(req, res, m[1]);

    // Everything below requires auth
    const user = getUserFromReq(req);
    if (!user) return sendJSON(res, 401, { error: 'Sign in to continue' });

    if (pathname === '/api/projects' && req.method === 'POST') return await handleCreateProject(req, res, user);
    if (pathname === '/api/projects' && req.method === 'GET') return handleListProjects(req, res, user, query);

    m = pathname.match(/^\/api\/projects\/([a-f0-9]+)$/);
    if (m && req.method === 'GET') return handleGetProject(req, res, user, m[1]);
    if (m && req.method === 'PATCH') return await handlePatchProject(req, res, user, m[1]);
    if (m && req.method === 'DELETE') return handleDeleteProject(req, res, user, m[1]);

    m = pathname.match(/^\/api\/projects\/([a-f0-9]+)\/files$/);
    if (m && req.method === 'POST') return await handleUploadFile(req, res, user, m[1]);

    m = pathname.match(/^\/api\/projects\/([a-f0-9]+)\/files\/([^/]+)$/);
    if (m && req.method === 'GET') return handleDownloadFile(req, res, user, m[1], decodeURIComponent(m[2]), query);
    if (m && req.method === 'DELETE') return handleDeleteFile(req, res, user, m[1], decodeURIComponent(m[2]));

    m = pathname.match(/^\/api\/projects\/([a-f0-9]+)\/share$/);
    if (m && req.method === 'POST') return handleShareRotate(req, res, user, m[1]);

    m = pathname.match(/^\/api\/projects\/([a-f0-9]+)\/activity$/);
    if (m && req.method === 'GET') return handleActivity(req, res, user, m[1]);

    sendJSON(res, 404, { error: 'Unknown route' });
  } catch (err) {
    sendJSON(res, 500, { error: err.message || 'Server error' });
  }
});

server.listen(PORT, () => {
  console.log(`CloudVault backend running at http://localhost:${PORT}`);
});
