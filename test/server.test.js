// 用 mock 服务商跑一遍完整流程：上传 → 轮询 → 改名 → 下载 → 删除
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import * as mock from '../src/providers/mock.js';

process.env.MOCK_DELAY_MS = '20';
let server, base, dataDir;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-test-'));
  server = createApp({ dataDir, provider: mock, maxUploadBytes: 1024 * 1024 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const fakeMp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2000, 1)]);
const upload = (body, name = '会议 录音.mp3', extra = {}) =>
  fetch(`${base}/api/jobs`, { method: 'POST', body, headers: { 'x-filename': encodeURIComponent(name), ...extra } });

test('首页和配置接口', async () => {
  const html = await fetch(base + '/').then((r) => r.text());
  assert.match(html, /语音转写/);
  const cfg = await fetch(base + '/api/config').then((r) => r.json());
  assert.equal(cfg.provider, 'mock');
  assert.equal(cfg.configError, null);
});

test('拒绝非 MP3、空文件、超大文件，以及路径穿越', async () => {
  assert.equal((await upload(fakeMp3, 'a.wav')).status, 400);
  assert.equal((await upload(Buffer.from('not an mp3 file'))).status, 400);
  assert.equal((await upload(Buffer.alloc(2 * 1024 * 1024, 0xff))).status, 413);
  assert.equal((await fetch(base + '/..%2F..%2Fpackage.json')).status, 404);
  assert.equal((await fetch(base + '/api/jobs/..%2Fx')).status, 404);
});

test('完整流程', async () => {
  const res = await upload(fakeMp3, '会议 录音.mp3', { 'x-speaker-count': '2' });
  assert.equal(res.status, 201);
  const { id } = await res.json();

  let job;
  for (let i = 0; i < 100; i++) {
    job = await fetch(`${base}/api/jobs/${id}`).then((r) => r.json());
    if (job.status === 'done' || job.status === 'error') break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.filename, '会议 录音.mp3');
  assert.equal(job.speakerCount, 2);
  assert.deepEqual(job.speakers, ['1', '2']);
  assert.ok(job.segments.length > 0);

  const patched = await fetch(`${base}/api/jobs/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ speakerNames: { '1': '主持人', '9': '不存在' } }),
  }).then((r) => r.json());
  assert.deepEqual(patched.speakerNames, { '1': '主持人' });

  const txt = await fetch(`${base}/api/jobs/${id}/download?fmt=txt`);
  assert.match(txt.headers.get('content-disposition'), /filename\*=UTF-8''%E4%BC%9A%E8%AE%AE%20%E5%BD%95%E9%9F%B3\.txt/);
  const body = await txt.text();
  assert.match(body, /\[00:00:00\] 主持人：大家好/);
  assert.match(body, /说话人2：/);

  const srt = await fetch(`${base}/api/jobs/${id}/download?fmt=srt`).then((r) => r.text());
  assert.match(srt, /00:00:00,500 --> /);

  // 去除语气词
  assert.match(body, /嗯，今天/);
  const clean = await fetch(`${base}/api/jobs/${id}/download?fmt=txt&clean=1`).then((r) => r.text());
  assert.doesNotMatch(clean, /[嗯呃]/);
  assert.match(clean, /欢迎收听本期节目。今天我们/);
  assert.match(clean, /对啊，不然看不出谁说了什么。/); // 「对啊」保留

  // 费用
  assert.ok(job.costCNY > 0);
  const bill = await fetch(`${base}/api/billing`).then((r) => r.json());
  assert.equal(bill.jobCount, 1);
  assert.equal(bill.totalCostCNY, job.costCNY);
  assert.equal(bill.balance.available, 88.88);

  const range = await fetch(`${base}/api/jobs/${id}/audio`, { headers: { Range: 'bytes=0-2' } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), 'ID3');

  const list = await fetch(`${base}/api/jobs`).then((r) => r.json());
  assert.equal(list[0].id, id);
  assert.equal(list[0].segments, undefined);

  assert.equal((await fetch(`${base}/api/jobs/${id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(`${base}/api/jobs/${id}`)).status, 404);
});
