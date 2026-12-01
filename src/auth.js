// 账号存储与登录态校验：基于 scrypt 密码哈希 + HMAC 签名 Cookie（零外部依赖）。
// 管理员通过终端 users.js 增删改账号后，服务无需重启即可实时生效。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const COOKIE_NAME = 'asr_session';
export const SESSION_TTL_SEC = 7 * 24 * 3600; // 7 天

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    out[k] = v;
  }
  return out;
}

export function validateUsername(username) {
  if (typeof username !== 'string') return '用户名不能为空';
  const u = username.trim();
  if (!u) return '用户名不能为空';
  if (u.length > 32) return '用户名最多 32 个字符';
  if (/[\r\n\t:]/.test(u)) return '用户名不能包含冒号或换行符';
  return null;
}

export function validatePassword(password) {
  if (typeof password !== 'string' || !password.length) return '密码不能为空';
  if (password.length > 128) return '密码最多 128 个字符';
  return null;
}

export class AuthStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.usersFile = path.join(dataDir, 'users.json');
    this.secretFile = path.join(dataDir, '.session-secret');
    fs.mkdirSync(dataDir, { recursive: true });
    this._cacheMtime = -1;
    this._users = {};
    this._secret = null;
  }

  #loadUsers() {
    let stat;
    try {
      stat = fs.statSync(this.usersFile);
    } catch {
      this._cacheMtime = -1;
      this._users = {};
      return this._users;
    }
    if (stat.mtimeMs !== this._cacheMtime) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.usersFile, 'utf8'));
        this._users = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        this._cacheMtime = stat.mtimeMs;
      } catch (err) {
        console.warn(`读取账号文件失败：${err.message}`);
        this._users = {};
      }
    }
    return this._users;
  }

  #saveUsers(users) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.usersFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(users, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.usersFile);
    this._users = users;
    this._cacheMtime = fs.statSync(this.usersFile).mtimeMs;
  }

  #getSecret() {
    if (this._secret) return this._secret;
    try {
      const s = fs.readFileSync(this.secretFile, 'utf8').trim();
      if (s.length >= 32) {
        this._secret = s;
        return s;
      }
    } catch {
      /* 首次启动生成新密钥 */
    }
    const secret = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.secretFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, secret + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.secretFile);
    this._secret = secret;
    return secret;
  }

  hasUsers() {
    return Object.keys(this.#loadUsers()).length > 0;
  }

  list() {
    const users = this.#loadUsers();
    return Object.entries(users)
      .map(([username, u]) => ({ username, createdAt: u.createdAt, updatedAt: u.updatedAt }))
      .sort((a, b) => a.username.localeCompare(b.username));
  }

  setUser(rawUsername, password) {
    const uErr = validateUsername(rawUsername);
    if (uErr) throw new Error(uErr);
    const pErr = validatePassword(password);
    if (pErr) throw new Error(pErr);

    const username = rawUsername.trim();
    const users = { ...this.#loadUsers() };
    const prev = users[username];
    const now = prev ? Math.max(Date.now(), (prev.updatedAt || 0) + 1) : Date.now();
    const salt = crypto.randomBytes(16).toString('hex');
    users[username] = {
      salt,
      hash: hashPassword(password, salt),
      createdAt: prev?.createdAt || now,
      updatedAt: now,
    };
    this.#saveUsers(users);
    return { username, created: !prev };
  }

  removeUser(rawUsername) {
    const username = String(rawUsername || '').trim();
    const users = { ...this.#loadUsers() };
    if (!users[username]) return false;
    delete users[username];
    this.#saveUsers(users);
    return true;
  }

  verify(rawUsername, password) {
    if (typeof rawUsername !== 'string' || typeof password !== 'string') return null;
    const username = rawUsername.trim();
    const users = this.#loadUsers();
    const rec = users[username];
    if (!rec || !rec.salt || !rec.hash) return null;
    const calc = hashPassword(password, rec.salt);
    if (!safeEqual(calc, rec.hash)) return null;
    return { username, updatedAt: rec.updatedAt };
  }

  #sign(payloadB64) {
    return crypto.createHmac('sha256', this.#getSecret()).update(payloadB64).digest('base64url');
  }

  createSessionToken(user) {
    const payload = { u: user.username, v: user.updatedAt, exp: Date.now() + SESSION_TTL_SEC * 1000 };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    return `${payloadB64}.${this.#sign(payloadB64)}`;
  }

  createSessionCookie(user) {
    const token = this.createSessionToken(user);
    return `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_SEC}`;
  }

  clearSessionCookie() {
    return `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
  }

  verifySessionToken(token) {
    if (typeof token !== 'string') return null;
    const dot = token.indexOf('.');
    if (dot <= 0) return null;
    const payloadB64 = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    if (!safeEqual(sig, this.#sign(payloadB64))) return null;

    let payload;
    try {
      payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!payload || typeof payload.u !== 'string' || typeof payload.exp !== 'number') return null;
    if (Date.now() > payload.exp) return null;

    const users = this.#loadUsers();
    const rec = users[payload.u];
    if (!rec || rec.updatedAt !== payload.v) return null;
    return { username: payload.u, method: 'cookie' };
  }

  /** 校验请求：支持浏览器 Cookie 登录态，也兼容 CLI/curl 的 HTTP Basic 认证 */
  verifyRequest(req, legacyPassword = '') {
    const cookies = parseCookies(req.headers.cookie || '');
    if (cookies[COOKIE_NAME]) {
      const session = this.verifySessionToken(cookies[COOKIE_NAME]);
      if (session) return session;
    }

    const m = /^Basic\s+(.+)$/i.exec(req.headers.authorization || '');
    if (m) {
      const decoded = Buffer.from(m[1], 'base64').toString('utf8');
      const idx = decoded.indexOf(':');
      if (idx >= 0) {
        const u = decoded.slice(0, idx);
        const p = decoded.slice(idx + 1);
        const matched = this.verify(u, p);
        if (matched) return { username: matched.username, method: 'basic' };
        if (legacyPassword) {
          const a = crypto.createHash('sha256').update(p).digest();
          const b = crypto.createHash('sha256').update(legacyPassword).digest();
          if (crypto.timingSafeEqual(a, b)) return { username: u || 'admin', method: 'legacy-basic' };
        }
      }
    }
    return null;
  }
}
