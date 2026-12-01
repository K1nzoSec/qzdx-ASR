import { cleanSegments } from './shared/clean.js';

const $ = (id) => document.getElementById(id);
const BUSY = new Set(['queued', 'uploading', 'transcribing']);
const STATUS_TEXT = { queued: '排队中', uploading: '上传中', transcribing: '识别中', done: '完成', error: '失败' };

let config = { maxUploadMB: 1024 };
let authRequired = false;
let currentId = null;
let current = null;
let pollTimer = null;
let saveTimer = null;
let cleanOn = true;
try {
  cleanOn = localStorage.getItem('asr.clean') !== '0';
} catch { /* 存储不可用时用默认值 */ }

/** 小工具：创建元素（文字一律走 textContent，避免 XSS） */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.includes('-')) el.setAttribute(k, v);
    else el[k] = v;
  }
  for (const c of children.flat()) if (c != null) el.append(c);
  return el;
}

async function api(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && url !== 'api/auth/login') {
    showLogin('登录已失效，请重新登录', true);
    throw new Error(data.error || '请先登录');
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const pad = (n) => String(n).padStart(2, '0');
function clock(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const hh = Math.floor(s / 3600);
  return (hh ? `${hh}:` : '') + `${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
const mb = (b) => `${(b / 1048576).toFixed(1)}MB`;
const when = (t) => new Date(t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const color = (spk) => `var(--spk${((Number(spk) - 1) % 8) + 1})`;
const nameOf = (job, spk) => (spk == null ? '' : job.speakerNames?.[spk]?.trim() || `说话人${spk}`);
const joinText = (a, b) => (/[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b) ? `${a} ${b}` : a + b);
/** 人民币金额：小于 1 元显示 4 位小数，方便看清几分几厘 */
const yuan = (n) => `¥${n < 1 ? n.toFixed(4) : n.toFixed(2)}`;

// ---------- 余额与费用 ----------
async function loadBilling(refresh = false) {
  const btn = $('balance');
  let b;
  try {
    b = await api(`api/billing${refresh ? '?refresh=1' : ''}`);
  } catch (err) {
    btn.textContent = '余额 查询失败';
    btn.title = err.message;
    return;
  }
  if (b.balanceError) {
    btn.textContent = '余额 查询失败';
    btn.title = `${b.balanceError}\n点击重试`;
  } else if (!b.balance?.configured) {
    btn.textContent = '余额 未配置';
    btn.title = b.balance?.hint || '';
  } else {
    const amt = b.balance.available ?? b.balance.cash;
    btn.textContent = `余额 ${amt == null ? '—' : yuan(amt)}${b.balance.mock ? '（模拟）' : ''}`;
    btn.title = `阿里云账户可用额度，更新于 ${new Date(b.balance.checkedAt).toLocaleTimeString('zh-CN')}。\n按量计费的扣款可能有延迟，点击刷新。`;
  }
  $('spent').textContent = b.jobCount ? `本工具累计 ${yuan(b.totalCostCNY)}` : '';
  $('spent').title = '按原价估算的总费用；免费额度内实际不扣钱';
}
$('balance').addEventListener('click', () => {
  $('balance').textContent = '余额 刷新中…';
  loadBilling(true);
});

// ---------- 去除语气词开关 ----------
$('clean').checked = cleanOn;
$('clean').addEventListener('change', (e) => {
  cleanOn = e.target.checked;
  try {
    localStorage.setItem('asr.clean', cleanOn ? '1' : '0');
  } catch { /* 忽略 */ }
  if (current?.status === 'done') {
    updateDownloads(current);
    renderTranscript(current);
  }
});

function updateDownloads(job) {
  for (const [id, fmt] of [['dlTxt', 'txt'], ['dlSrt', 'srt'], ['dlJson', 'json']]) {
    $(id).href = `api/jobs/${job.id}/download?fmt=${fmt}&clean=${cleanOn ? 1 : 0}`;
  }
}

// ---------- 登录与登出 ----------
function showLogin(errorMsg = '', hasUsers = true) {
  clearTimeout(pollTimer);
  $('audio').removeAttribute('src');
  $('appShell').hidden = true;
  $('loginScreen').hidden = false;
  $('loginNoUsers').hidden = hasUsers;
  $('loginError').hidden = !errorMsg;
  $('loginError').textContent = errorMsg;
  $('loginBtn').disabled = false;
  $('loginBtn').textContent = '登录';
  ($('loginUser').value ? $('loginPass') : $('loginUser')).focus();
}

async function enterApp(username) {
  $('loginScreen').hidden = true;
  $('appShell').hidden = false;
  if (authRequired && username) {
    $('userName').textContent = username;
    $('userBox').hidden = false;
  } else {
    $('userBox').hidden = true;
  }
  await loadApp();
}

$('loginForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const username = $('loginUser').value.trim();
  const password = $('loginPass').value;
  if (!username || !password) {
    $('loginError').textContent = '请输入用户名和密码';
    $('loginError').hidden = false;
    return;
  }
  $('loginBtn').disabled = true;
  $('loginBtn').textContent = '登录中…';
  $('loginError').hidden = true;
  try {
    const res = await api('api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    $('loginPass').value = '';
    await enterApp(res.username);
  } catch (err) {
    $('loginError').textContent = err.message;
    $('loginError').hidden = false;
    $('loginBtn').disabled = false;
    $('loginBtn').textContent = '登录';
    $('loginPass').select();
  }
});

$('logoutBtn').addEventListener('click', async () => {
  try {
    await fetch('api/auth/logout', { method: 'POST' });
  } catch { /* 忽略网络错误，直接回登录页 */ }
  showEmpty();
  showLogin('', true);
});

// ---------- 初始化 ----------
async function init() {
  try {
    const me = await api('api/auth/me');
    authRequired = Boolean(me.required);
    if (me.required && !me.authenticated) {
      showLogin('', me.hasUsers);
      return;
    }
    await enterApp(me.username);
  } catch (err) {
    $('appShell').hidden = false;
    $('banner').textContent = `无法连接服务：${err.message}`;
    $('banner').hidden = false;
  }
}

async function loadApp() {
  $('banner').hidden = true;
  try {
    config = await api('api/config');
    $('provider').textContent = config.provider === 'mock' ? '模拟数据' : config.provider;
    $('limit').textContent = `单个文件不超过 ${config.maxUploadMB}MB`;
    if (config.configError) {
      $('banner').textContent = config.configError;
      $('banner').hidden = false;
    }
  } catch (err) {
    $('banner').textContent = `无法连接服务：${err.message}`;
    $('banner').hidden = false;
    return;
  }
  loadBilling();
  await refreshList();
  const fromHash = location.hash.slice(1);
  if (fromHash) select(fromHash);
}

// ---------- 上传 ----------
const drop = $('drop');
['dragenter', 'dragover'].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((e) => drop.addEventListener(e, () => drop.classList.remove('over')));
drop.addEventListener('drop', (ev) => {
  ev.preventDefault();
  const f = ev.dataTransfer.files[0];
  if (f) upload(f);
});
$('file').addEventListener('change', (ev) => {
  const f = ev.target.files[0];
  if (f) upload(f);
  ev.target.value = '';
});

function upload(file) {
  if (!/\.mp3$/i.test(file.name)) return alert('只支持 .mp3 文件');
  if (file.size > config.maxUploadMB * 1048576) return alert(`文件太大（${mb(file.size)}），上限 ${config.maxUploadMB}MB`);

  $('uploading').hidden = false;
  $('upName').textContent = `上传 ${file.name}（${mb(file.size)}）`;
  $('upBar').style.width = '0%';

  const xhr = new XMLHttpRequest();
  xhr.open('POST', 'api/jobs');
  xhr.setRequestHeader('Content-Type', 'audio/mpeg');
  xhr.setRequestHeader('x-filename', encodeURIComponent(file.name));
  const sc = $('speakers').value;
  if (sc) xhr.setRequestHeader('x-speaker-count', sc);
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) $('upBar').style.width = `${(e.loaded / e.total) * 100}%`;
  };
  xhr.onload = async () => {
    $('uploading').hidden = true;
    if (xhr.status === 401) return showLogin('登录已失效，请重新登录', true);
    let data = {};
    try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
    if (xhr.status !== 201) return alert(`上传失败：${data.error || xhr.status}`);
    await refreshList();
    select(data.id);
  };
  xhr.onerror = () => {
    $('uploading').hidden = true;
    alert('上传失败：网络错误');
  };
  xhr.send(file);
}

// ---------- 历史列表 ----------
async function refreshList() {
  let jobs = [];
  try { jobs = await api('api/jobs'); } catch { return; }
  $('noJobs').hidden = jobs.length > 0;
  $('jobs').replaceChildren(
    ...jobs.map((j) => {
      const cls = j.status === 'done' ? 'done' : j.status === 'error' ? 'error' : 'busy';
      return h('li', {},
        h('button', { type: 'button', class: j.id === currentId ? 'sel' : '', title: j.filename, onclick: () => select(j.id) },
          h('span', { class: 'job-name', textContent: j.filename }),
          h('span', { class: 'job-time', textContent: when(j.createdAt) }),
          h('span', { class: `pill ${cls}`, textContent: STATUS_TEXT[j.status] || j.status }),
        ),
      );
    }),
  );
}

// ---------- 任务详情 ----------
async function select(id) {
  clearTimeout(pollTimer);
  currentId = id;
  current = null;
  history.replaceState(null, '', `#${id}`);
  $('audio').removeAttribute('src');
  await load();
  refreshList();
}

async function load() {
  const id = currentId;
  let job;
  try {
    job = await api(`api/jobs/${id}`);
  } catch {
    if (id === currentId) showEmpty();
    return;
  }
  if (id !== currentId) return;
  const prevStatus = current?.status;
  current = job;
  render(job, prevStatus !== job.status);
  if (BUSY.has(job.status)) {
    pollTimer = setTimeout(load, 2000);
  } else if (prevStatus && prevStatus !== job.status) {
    refreshList();
    if (job.status === 'done') loadBilling(true);
  }
}

function showEmpty() {
  currentId = null;
  current = null;
  history.replaceState(null, '', location.pathname);
  $('empty').hidden = false;
  $('view').hidden = true;
}

function render(job, statusChanged) {
  $('empty').hidden = true;
  $('view').hidden = false;
  $('title').textContent = job.filename;

  const meta = [mb(job.size), when(job.createdAt)];
  if (job.durationSec) meta.push(`时长 ${clock(job.durationSec)}`);
  if (job.speakers?.length) meta.push(`${job.speakers.length} 位说话人`);
  if (job.speakerCount) meta.push(`指定 ${job.speakerCount} 人`);
  if (typeof job.costCNY === 'number') meta.push(`本次费用约 ${yuan(job.costCNY)}`);
  $('meta').textContent = meta.join(' · ');

  const st = $('status');
  st.className = `status ${job.status === 'done' ? 'done' : job.status === 'error' ? 'error' : ''}`;
  st.replaceChildren(
    ...(BUSY.has(job.status) ? [h('span', { class: 'spinner' })] : []),
    job.status === 'error' ? `失败：${job.error || '未知错误'}` : job.message || STATUS_TEXT[job.status],
  );

  $('warnings').replaceChildren(...(job.warnings || []).map((w) => h('li', { textContent: w })));

  const audio = $('audio');
  if (!audio.getAttribute('src')) audio.src = `api/jobs/${job.id}/audio`;

  const done = job.status === 'done';
  $('result').hidden = !done;
  if (done && statusChanged) renderResult(job);
}

function renderResult(job) {
  updateDownloads(job);

  $('names').replaceChildren(
    ...(job.speakers || []).map((spk) =>
      h('label', { class: 'name', style: `--c:${color(spk)}` },
        h('i'),
        h('input', {
          type: 'text',
          value: job.speakerNames?.[spk] || '',
          placeholder: `说话人${spk}`,
          maxLength: 40,
          'aria-label': `说话人${spk} 的名字`,
          oninput: (e) => renameSpeaker(spk, e.target.value),
        }),
      ),
    ),
  );
  renderTranscript(job);
}

function renderTranscript(job) {
  const all = job.segments || [];
  const cleaned = cleanSegments(all);
  const changed = all.length - cleaned.filter((s) => all.includes(s)).length;
  $('cleanCount').textContent = changed ? `（${changed} 句有语气词）` : '（没有发现语气词）';
  const segs = cleanOn ? cleaned : all;

  const paras = [];
  for (const seg of segs) {
    const last = paras[paras.length - 1];
    if (last && last.speaker === seg.speaker) last.segs.push(seg);
    else paras.push({ speaker: seg.speaker, segs: [seg] });
  }
  $('transcript').replaceChildren(
    ...paras.map((p) => {
      const start = p.segs[0].start;
      let prev = '';
      const spans = p.segs.map((s) => {
        const text = prev ? joinText(prev, s.text).slice(prev.length) : s.text;
        prev = s.text;
        return h('span', { class: 's', textContent: text, dataset: { start: s.start, end: s.end }, onclick: () => seek(s.start) });
      });
      return h('div', { class: 'para', style: `--c:${color(p.speaker)}` },
        h('div', { class: 'who-col' },
          h('div', { class: 'who', dataset: { spk: p.speaker ?? '' }, textContent: nameOf(job, p.speaker) }),
          h('button', { type: 'button', class: 'when', textContent: clock(start), onclick: () => seek(start) }),
        ),
        h('div', { class: 'text' }, spans),
      );
    }),
  );
}

function renameSpeaker(spk, value) {
  if (!current) return;
  current.speakerNames = { ...(current.speakerNames || {}), [spk]: value };
  for (const el of document.querySelectorAll(`.who[data-spk="${spk}"]`)) el.textContent = nameOf(current, spk);
  clearTimeout(saveTimer);
  const id = current.id;
  const names = current.speakerNames;
  saveTimer = setTimeout(() => {
    api(`api/jobs/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speakerNames: names }),
    }).catch((err) => alert(`保存名字失败：${err.message}`));
  }, 400);
}

// ---------- 播放联动 ----------
function seek(t) {
  const audio = $('audio');
  audio.currentTime = t;
  audio.play().catch(() => {});
}
let activeSpan = null;
$('audio').addEventListener('timeupdate', () => {
  const t = $('audio').currentTime;
  if (activeSpan && t >= activeSpan.dataset.start && t < activeSpan.dataset.end) return;
  activeSpan?.classList.remove('on');
  activeSpan = [...document.querySelectorAll('#transcript .s')].find((s) => t >= s.dataset.start && t < s.dataset.end) || null;
  activeSpan?.classList.add('on');
});

$('del').addEventListener('click', async () => {
  if (!current || !confirm(`删除「${current.filename}」的音频和转写结果？此操作不能撤销。`)) return;
  try {
    await api(`api/jobs/${current.id}`, { method: 'DELETE' });
  } catch (err) {
    return alert(`删除失败：${err.message}`);
  }
  clearTimeout(pollTimer);
  $('audio').removeAttribute('src');
  showEmpty();
  refreshList();
});

init();
