// HTTP 服务：静态网页 + 任务 API。只用 Node 内置模块。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { JobStore } from './jobs.js';
import { AuthStore } from './auth.js';
import { EXPORTERS } from './formats.js';
import { normalizeResult } from './providers/index.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(body);
}

async function readJson(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw Object.assign(new Error('JSON 格式错误'), { status: 400 });
  }
}

function looksLikeMp3(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(3);
    fs.readSync(fd, b, 0, 3, 0);
    return b.toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * @param {{ dataDir: string, provider: object, maxUploadBytes: number, concurrency?: number, password?: string, authRequired?: boolean }} opts
 */
export function createApp({ dataDir, provider, maxUploadBytes, concurrency = 2, password = '', authRequired = false }) {
  const store = new JobStore(dataDir);
  const auth = new AuthStore(dataDir);
  const isAuthEnabled = () => Boolean(authRequired || password || auth.hasUsers());

  // 简单的按 IP 登录失败限流（每分钟最多 15 次）
  const loginFailures = new Map();
  function isRateLimited(ip) {
    const now = Date.now();
    const list = (loginFailures.get(ip) || []).filter((t) => now - t < 60_000);
    if (list.length) loginFailures.set(ip, list);
    else loginFailures.delete(ip);
    return list.length >= 15;
  }
  function recordFailure(ip) {
    const now = Date.now();
    const list = (loginFailures.get(ip) || []).filter((t) => now - t < 60_000);
    list.push(now);
    loginFailures.set(ip, list);
  }

  // ---- 后台任务队列 ----
  const queue = [];
  let running = 0;
  const enqueue = (id) => {
    queue.push(id);
    pump();
  };
  function pump() {
    while (running < concurrency && queue.length) {
      const id = queue.shift();
      running++;
      runJob(id).finally(() => {
        running--;
        pump();
      });
    }
  }
  async function runJob(id) {
    const job = store.get(id);
    if (!job) return;
    try {
      const raw = await provider.transcribe(store.uploadPath(id), { speakerCount: job.speakerCount }, (status, message) => {
        if (store.get(id)) store.update(id, { status, message });
      });
      if (!store.get(id)) return; // 期间被删除
      store.update(id, { status: 'done', message: '完成', error: null, finishedAt: Date.now(), ...normalizeResult(raw) });
    } catch (err) {
      console.error(`[job ${id}]`, err);
      if (store.get(id)) store.update(id, { status: 'error', message: '失败', error: err.message });
    }
  }

  // ---- 费用与余额 ----
  let balanceCache = null; // { at, value }
  async function billing(refresh) {
    const jobs = store.list().filter((j) => j.provider === provider.name && typeof j.costCNY === 'number');
    const out = {
      provider: provider.name,
      totalCostCNY: jobs.reduce((s, j) => s + j.costCNY, 0),
      jobCount: jobs.length,
      balance: null,
      balanceError: null,
    };
    if (!provider.getBalance) {
      out.balance = { configured: false, hint: '当前服务商不支持查询余额。' };
      return out;
    }
    if (refresh || !balanceCache || Date.now() - balanceCache.at > 60_000) {
      try {
        balanceCache = { at: Date.now(), value: await provider.getBalance() };
      } catch (err) {
        balanceCache = null;
        out.balanceError = err.message;
        return out;
      }
    }
    out.balance = { ...balanceCache.value, checkedAt: balanceCache.at };
    return out;
  }

  // ---- 路由 ----
  async function handleUpload(req, res) {
    let filename = '';
    try {
      filename = decodeURIComponent(String(req.headers['x-filename'] || ''));
    } catch {
      /* 保持为空 */
    }
    filename = path.basename(filename).slice(0, 200);
    if (!/\.mp3$/i.test(filename)) return sendJson(res, 400, { error: '只支持 .mp3 文件' });

    const declared = Number(req.headers['content-length']);
    if (declared > maxUploadBytes) {
      // 丢弃请求体再回复，否则客户端会收到连接重置而不是 413（网页端在上传前已检查大小）
      req.resume();
      req.on('end', () => sendJson(res, 413, { error: `文件太大，上限 ${Math.round(maxUploadBytes / 1048576)}MB` }));
      return;
    }
    const sc = Number.parseInt(req.headers['x-speaker-count'], 10);
    const speakerCount = sc >= 2 && sc <= 100 ? sc : null;

    const id = store.newId();
    const dest = store.uploadPath(id);
    let bytes = 0;
    const limiter = new Transform({
      transform(chunk, _enc, cb) {
        bytes += chunk.length;
        cb(bytes > maxUploadBytes ? Object.assign(new Error('too large'), { tooLarge: true }) : null, chunk);
      },
    });
    try {
      await pipeline(req, limiter, fs.createWriteStream(dest));
    } catch (err) {
      fs.rmSync(dest, { force: true });
      if (res.writableEnded || res.destroyed) return;
      res.setHeader('Connection', 'close');
      return sendJson(res, err.tooLarge ? 413 : 400, { error: err.tooLarge ? '文件太大' : '上传中断' });
    }
    if (bytes === 0 || !looksLikeMp3(dest)) {
      fs.rmSync(dest, { force: true });
      return sendJson(res, 400, { error: bytes === 0 ? '文件是空的' : '这个文件看起来不是有效的 MP3' });
    }

    const job = store.create({
      id,
      filename,
      size: bytes,
      speakerCount,
      provider: provider.name,
      status: 'queued',
      message: '排队中',
    });
    enqueue(id);
    sendJson(res, 201, job);
  }

  function handleAudio(req, res, id) {
    const file = store.uploadPath(id);
    if (!fs.existsSync(file)) return sendJson(res, 404, { error: '音频不存在' });
    const size = fs.statSync(file).size;
    const headers = { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!m || (!m[1] && !m[2])) {
      res.writeHead(200, { ...headers, 'Content-Length': size });
      return fs.createReadStream(file).pipe(res);
    }
    let start, end;
    if (m[1]) {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    } else {
      start = Math.max(0, size - Number(m[2]));
      end = size - 1;
    }
    if (start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    fs.createReadStream(file, { start, end }).pipe(res);
  }

  function handleStatic(req, res, pathname) {
    let rel;
    try {
      rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    } catch {
      return sendJson(res, 400, { error: 'bad path' });
    }
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const method = req.method;

    // ---- 登录态接口（无需登录即可访问） ----
    if (p === '/api/auth/me' && method === 'GET') {
      const required = isAuthEnabled();
      const session = required ? auth.verifyRequest(req, password) : null;
      return sendJson(res, 200, {
        required,
        authenticated: !required || Boolean(session),
        username: session?.username || null,
        hasUsers: auth.hasUsers(),
      });
    }
    if (p === '/api/auth/login' && method === 'POST') {
      const ip = req.socket?.remoteAddress || 'unknown';
      if (isRateLimited(ip)) {
        return sendJson(res, 429, { error: '尝试次数过多，请 1 分钟后再试' });
      }
      const body = await readJson(req);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const pass = typeof body.password === 'string' ? body.password : '';
      if (!auth.hasUsers()) {
        return sendJson(res, 403, { error: '尚未配置账号，请管理员在终端运行 node users.js set <用户名> 创建账号' });
      }
      if (!username || !pass) {
        return sendJson(res, 400, { error: '请输入用户名和密码' });
      }
      const user = auth.verify(username, pass);
      if (!user) {
        recordFailure(ip);
        return sendJson(res, 401, { error: '用户名或密码错误' });
      }
      loginFailures.delete(ip);
      return sendJson(res, 200, { ok: true, username: user.username }, { 'Set-Cookie': auth.createSessionCookie(user) });
    }
    if (p === '/api/auth/logout' && method === 'POST') {
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': auth.clearSessionCookie() });
    }

    // ---- 其它所有 /api/* 接口均需登录 ----
    if (p.startsWith('/api/') && isAuthEnabled()) {
      const session = auth.verifyRequest(req, password);
      if (!session) return sendJson(res, 401, { error: '请先登录' });
    }

    if (p === '/api/config' && method === 'GET') {
      return sendJson(res, 200, {
        provider: provider.name,
        configError: provider.checkConfig(),
        maxUploadMB: Math.round(maxUploadBytes / 1048576),
      });
    }
    if (p === '/api/billing' && method === 'GET') {
      return sendJson(res, 200, await billing(url.searchParams.get('refresh') === '1'));
    }
    if (p === '/api/jobs' && method === 'GET') return sendJson(res, 200, store.list());
    if (p === '/api/jobs' && method === 'POST') return handleUpload(req, res);

    const m = /^\/api\/jobs\/([^/]+)(\/audio|\/download)?$/.exec(p);
    if (m) {
      const [, id, sub] = m;
      if (!JobStore.isValidId(id) || !store.get(id)) return sendJson(res, 404, { error: '任务不存在' });
      const job = store.get(id);

      if (!sub && method === 'GET') return sendJson(res, 200, job);
      if (!sub && method === 'DELETE') {
        store.remove(id);
        return sendJson(res, 200, { ok: true });
      }
      if (!sub && method === 'PATCH') {
        const body = await readJson(req);
        const names = {};
        for (const [k, v] of Object.entries(body.speakerNames || {})) {
          if ((job.speakers || []).includes(k) && typeof v === 'string') names[k] = v.slice(0, 40);
        }
        return sendJson(res, 200, store.update(id, { speakerNames: names }));
      }
      if (sub === '/audio' && method === 'GET') return handleAudio(req, res, id);
      if (sub === '/download' && method === 'GET') {
        const fmt = url.searchParams.get('fmt') || 'txt';
        const exp = EXPORTERS[fmt];
        if (!exp) return sendJson(res, 400, { error: '格式只能是 txt / srt / json' });
        if (job.status !== 'done') return sendJson(res, 409, { error: '任务还没完成' });
        const clean = url.searchParams.get('clean') === '1';
        const base = job.filename.replace(/\.mp3$/i, '');
        res.writeHead(200, {
          'Content-Type': exp.mime,
          'Content-Disposition': `attachment; filename="transcript.${fmt}"; filename*=UTF-8''${encodeURIComponent(`${base}.${fmt}`)}`,
        });
        // TXT/SRT 加 BOM，方便 Windows 记事本正确识别 UTF-8
        return res.end((fmt === 'json' ? '' : '﻿') + exp.fn(job, { clean }));
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    }

    if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });
    if (method === 'GET' || method === 'HEAD') return handleStatic(req, res, p);
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  const server = http.createServer(async (req, res) => {
    try {
      await route(req, res);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) sendJson(res, err.status || 500, { error: err.message });
      else res.destroy();
    }
  });
  server.requestTimeout = 0; // 大文件上传可能很久
  return server;
}
