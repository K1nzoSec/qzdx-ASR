import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import * as mock from '../src/providers/mock.js';

const USERS_CLI = fileURLToPath(new URL('../users.js', import.meta.url));

function runCli(dataDir, args, input) {
  return execFileSync(process.execPath, [USERS_CLI, ...args], {
    env: { ...process.env, DATA_DIR: dataDir },
    encoding: 'utf8',
    ...(input !== undefined ? { input } : {}),
  });
}

test('账密登录完整流程：未配置拦截 → 终端设账密热生效 → 登录/登出 → 改密/删号即刻失效 → Basic 兼容', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-auth-'));
  const server = createApp({ dataDir, provider: mock, maxUploadBytes: 1024, authRequired: true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. 静态登录页可访问，业务 API 返回 401
    assert.equal((await fetch(base + '/')).status, 200);
    assert.equal((await fetch(base + '/api/jobs')).status, 401);
    assert.equal((await fetch(base + '/api/config')).status, 401);
    assert.equal((await fetch(base + '/api/billing')).status, 401);

    const meEmpty = await fetch(base + '/api/auth/me').then((r) => r.json());
    assert.deepEqual(meEmpty, { required: true, authenticated: false, username: null, hasUsers: false });

    const loginNoUser = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: '123' }),
    });
    assert.equal(loginNoUser.status, 403);

    // 2. 管理员终端添加账号，无需重启实时生效，且磁盘不存明文密码
    const outAdd = runCli(dataDir, ['set', 'alice', 'secret123']);
    assert.match(outAdd, /已创建账号：alice/);
    const rawUsers = fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8');
    assert.doesNotMatch(rawUsers, /secret123/);
    assert.match(runCli(dataDir, ['list']), /alice/);

    const meReady = await fetch(base + '/api/auth/me').then((r) => r.json());
    assert.equal(meReady.hasUsers, true);
    assert.equal(meReady.authenticated, false);

    // 3. 错误密码/错误用户名被拒
    const wrong = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'wrong' }),
    });
    assert.equal(wrong.status, 401);

    // 4. 正确账密登录，获得 HttpOnly Cookie
    const loginOk = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret123' }),
    });
    assert.equal(loginOk.status, 200);
    const setCookie = loginOk.headers.get('set-cookie');
    assert.match(setCookie, /asr_session=/);
    assert.match(setCookie, /HttpOnly/);
    const cookie = setCookie.split(';')[0];

    const meAuthed = await fetch(base + '/api/auth/me', { headers: { Cookie: cookie } }).then((r) => r.json());
    assert.deepEqual(meAuthed, { required: true, authenticated: true, username: 'alice', hasUsers: true });
    assert.equal((await fetch(base + '/api/jobs', { headers: { Cookie: cookie } })).status, 200);
    assert.equal((await fetch(base + '/api/config', { headers: { Cookie: cookie } })).status, 200);

    // 5. 兼容 HTTP Basic（curl -u alice:secret123）
    const basicOk = { Authorization: 'Basic ' + Buffer.from('alice:secret123').toString('base64') };
    const basicBad = { Authorization: 'Basic ' + Buffer.from('alice:bad').toString('base64') };
    assert.equal((await fetch(base + '/api/jobs', { headers: basicOk })).status, 200);
    assert.equal((await fetch(base + '/api/jobs', { headers: basicBad })).status, 401);

    // 6. 登出清除 Cookie
    const logout = await fetch(base + '/api/auth/logout', { method: 'POST', headers: { Cookie: cookie } });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);

    // 7. 管理员终端重置密码后，旧 Cookie 立刻失效，新密码生效
    const outReset = runCli(dataDir, ['set', 'alice', 'newpass456']);
    assert.match(outReset, /已更新密码：alice/);
    assert.equal((await fetch(base + '/api/jobs', { headers: { Cookie: cookie } })).status, 401);

    const loginNew = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'newpass456' }),
    });
    assert.equal(loginNew.status, 200);
    const cookie2 = loginNew.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(base + '/api/jobs', { headers: { Cookie: cookie2 } })).status, 200);

    // 8. 管理员终端删除账号后，在线会话立刻失效
    const outDel = runCli(dataDir, ['del', 'alice']);
    assert.match(outDel, /已删除账号：alice/);
    assert.equal((await fetch(base + '/api/jobs', { headers: { Cookie: cookie2 } })).status, 401);

    // 9. 无参数交互式终端输入（从 stdin 读取用户名和密码）
    const outInteractive = runCli(dataDir, ['set'], 'bob\npass9999\n');
    assert.match(outInteractive, /已创建账号：bob/);
    const loginBob = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bob', password: 'pass9999' }),
    });
    assert.equal(loginBob.status, 200);
  } finally {
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
