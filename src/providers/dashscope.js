// 阿里云百炼 Fun-ASR 录音文件识别（RESTful）。
// 流程：getPolicy → 上传到百炼临时存储（oss://，48 小时有效）→ 提交异步任务 → 轮询 → 下载结果 JSON。
// 文档：
//   https://help.aliyun.com/zh/model-studio/get-temporary-file-url
//   https://help.aliyun.com/zh/model-studio/fun-asr-recorded-speech-recognition-http-api
import fs from 'node:fs';
import path from 'node:path';
import { bssConfigured, queryAccountBalance } from '../aliyun-bss.js';

export const name = 'dashscope';

// 单价（元/秒）。fun-asr 华北2（北京）原价 0.00022；有优惠或换模型时在 .env 里改
const pricePerSec = () => Number(process.env.DASHSCOPE_PRICE_PER_SEC || 0.00022);

/** 账户余额：需要在 .env 里另外配置 AccessKey */
export async function getBalance() {
  if (!bssConfigured()) {
    return { configured: false, hint: '要显示余额，需要在 .env 里配置 ALIYUN_ACCESS_KEY_ID / ALIYUN_ACCESS_KEY_SECRET（见 README）。' };
  }
  return { configured: true, ...(await queryAccountBalance()) };
}

const cfg = () => ({
  apiKey: (process.env.DASHSCOPE_API_KEY || '').trim(),
  base: (process.env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com').replace(/\/+$/, ''),
  model: process.env.DASHSCOPE_MODEL || 'fun-asr',
  language: process.env.DASHSCOPE_LANGUAGE ?? 'zh',
  pollMs: Number(process.env.DASHSCOPE_POLL_MS || 3000),
  timeoutMs: Number(process.env.DASHSCOPE_TIMEOUT_MIN || 180) * 60_000,
});

export function checkConfig() {
  return cfg().apiKey ? null : '还没有配置 DASHSCOPE_API_KEY：请在 .env 里填写阿里云百炼的 API Key，然后重启服务。';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 调用百炼接口；非 2xx 时把 code/message 拼进错误信息 */
async function api(url, init = {}) {
  const res = await fetch(url, init);
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { message: text.slice(0, 300) };
  }
  if (!res.ok) {
    const code = body.code ? ` ${body.code}` : '';
    throw new Error(`阿里云接口错误 HTTP ${res.status}${code}：${body.message || res.statusText}`);
  }
  return body;
}

async function uploadTemp(c, filePath, onStatus) {
  const policyRes = await api(`${c.base}/api/v1/uploads?action=getPolicy&model=${encodeURIComponent(c.model)}`, {
    headers: { Authorization: `Bearer ${c.apiKey}`, 'Content-Type': 'application/json' },
  });
  const p = policyRes.data;
  if (!p?.upload_host || !p?.upload_dir) throw new Error('获取上传凭证失败：返回内容缺少 upload_host / upload_dir');

  const size = fs.statSync(filePath).size;
  const maxMb = Number(p.max_file_size_mb);
  if (maxMb && size > maxMb * 1024 * 1024) {
    throw new Error(`文件 ${(size / 1048576).toFixed(1)}MB，超过 ${c.model} 临时存储上限 ${maxMb}MB。`);
  }

  // 用纯 ASCII 文件名，避免中文文件名在 OSS key 里出问题
  const ext = (path.extname(filePath).toLowerCase().match(/^\.[a-z0-9]{1,5}$/) || ['.mp3'])[0];
  const key = `${p.upload_dir}/audio_${Date.now()}${ext}`;
  const form = new FormData();
  form.append('OSSAccessKeyId', p.oss_access_key_id);
  form.append('Signature', p.signature);
  form.append('policy', p.policy);
  form.append('x-oss-object-acl', p.x_oss_object_acl);
  form.append('x-oss-forbid-overwrite', p.x_oss_forbid_overwrite);
  form.append('key', key);
  form.append('success_action_status', '200');
  form.append('file', await fs.openAsBlob(filePath), `audio${ext}`); // 必须是最后一个字段

  onStatus('uploading', `上传到阿里云临时存储…（${(size / 1048576).toFixed(1)}MB）`);
  const up = await fetch(p.upload_host, { method: 'POST', body: form });
  if (!up.ok) {
    const t = await up.text();
    const m = /<Message>([^<]*)<\/Message>/.exec(t);
    throw new Error(`上传到临时存储失败 HTTP ${up.status}：${m ? m[1] : t.slice(0, 200)}`);
  }
  return `oss://${key}`;
}

async function submit(c, fileUrl, speakerCount) {
  const parameters = { channel_id: [0], diarization_enabled: true };
  if (speakerCount) parameters.speaker_count = speakerCount;
  if (c.language) parameters.language_hints = [c.language];

  const body = await api(`${c.base}/api/v1/services/audio/asr/transcription`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${c.apiKey}`,
      'Content-Type': 'application/json',
      'X-DashScope-Async': 'enable',
      'X-DashScope-OssResourceResolve': 'enable',
    },
    body: JSON.stringify({ model: c.model, input: { file_urls: [fileUrl] }, parameters }),
  });
  const taskId = body.output?.task_id;
  if (!taskId) throw new Error(`提交任务失败：返回内容没有 task_id（${JSON.stringify(body).slice(0, 200)}）`);
  return taskId;
}

async function waitForResult(c, taskId, onStatus) {
  const started = Date.now();
  for (;;) {
    const body = await api(`${c.base}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${c.apiKey}` },
    });
    const out = body.output || {};
    const status = out.task_status;
    if (status === 'SUCCEEDED') {
      const r = out.results?.[0];
      if (!r || r.subtask_status !== 'SUCCEEDED' || !r.transcription_url) {
        throw new Error(`识别失败：${r?.code || ''} ${r?.message || r?.subtask_status || '没有结果'}`.trim());
      }
      const billed = Number(body.usage?.duration);
      return { resultUrl: r.transcription_url, billedSec: Number.isFinite(billed) ? billed : null };
    }
    if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
      const r = out.results?.[0];
      throw new Error(`识别任务 ${status}：${out.code || r?.code || ''} ${out.message || r?.message || ''}`.trim());
    }
    const waited = Math.round((Date.now() - started) / 1000);
    if (Date.now() - started > c.timeoutMs) throw new Error(`识别超时（已等待 ${waited} 秒），任务 ID：${taskId}`);
    onStatus('transcribing', `云端识别中（${status === 'RUNNING' ? '处理中' : '排队中'}）… 已等待 ${waited} 秒`);
    await sleep(c.pollMs);
  }
}

/** 把 Fun-ASR 的结果 JSON 转成统一格式（导出给测试用） */
export function parseResult(data) {
  const warnings = [];
  const transcripts = data.transcripts || [];
  const channels = data.properties?.channels;
  if (Array.isArray(channels) && channels.length > 1) {
    warnings.push(`音频有 ${channels.length} 个声道，只识别了第 1 个声道；说话人分离只支持单声道音频。`);
  }
  const segments = [];
  for (const t of transcripts) {
    for (const s of t.sentences || []) {
      segments.push({ start: s.begin_time / 1000, end: s.end_time / 1000, speaker: s.speaker_id ?? null, text: s.text || '' });
    }
  }
  if (segments.length && segments.every((s) => s.speaker == null)) {
    warnings.push('服务没有返回说话人信息（可能是双声道音频，或只检测到一个人）。');
  }
  const ms = data.properties?.original_duration_in_milliseconds ?? transcripts[0]?.content_duration_in_milliseconds;
  return { durationSec: ms != null ? ms / 1000 : undefined, segments, warnings };
}

export async function transcribe(filePath, { speakerCount } = {}, onStatus = () => {}) {
  const c = cfg();
  const missing = checkConfig();
  if (missing) throw new Error(missing);

  onStatus('uploading', '获取上传凭证…');
  const ossUrl = await uploadTemp(c, filePath, onStatus);

  onStatus('transcribing', '提交识别任务…');
  const taskId = await submit(c, ossUrl, speakerCount);
  const { resultUrl, billedSec } = await waitForResult(c, taskId, onStatus);

  onStatus('transcribing', '下载识别结果…');
  const res = await fetch(resultUrl);
  if (!res.ok) throw new Error(`下载识别结果失败 HTTP ${res.status}`);
  const result = parseResult(await res.json());

  // 费用：优先用接口返回的计费时长，没有就用音频时长
  const sec = billedSec ?? result.durationSec ?? null;
  return { ...result, billedSec: sec, costCNY: sec == null ? null : sec * pricePerSec() };
}
