// 任务存储：内存 Map + 每个任务一个 JSON 文件，服务重启后历史还在。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ACTIVE = new Set(['queued', 'uploading', 'transcribing']);
const ID_RE = /^[a-z0-9]{8,40}$/;

export class JobStore {
  constructor(dataDir) {
    this.jobsDir = path.join(dataDir, 'jobs');
    this.uploadsDir = path.join(dataDir, 'uploads');
    fs.mkdirSync(this.jobsDir, { recursive: true });
    fs.mkdirSync(this.uploadsDir, { recursive: true });
    this.jobs = new Map();

    for (const file of fs.readdirSync(this.jobsDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const job = JSON.parse(fs.readFileSync(path.join(this.jobsDir, file), 'utf8'));
        if (!ID_RE.test(job.id)) continue;
        if (ACTIVE.has(job.status)) {
          Object.assign(job, { status: 'error', message: '失败', error: '服务重启，任务被中断，请重新上传。' });
          this.#save(job);
        }
        this.jobs.set(job.id, job);
      } catch (err) {
        console.warn(`跳过损坏的任务文件 ${file}: ${err.message}`);
      }
    }
  }

  static isValidId(id) {
    return typeof id === 'string' && ID_RE.test(id);
  }

  newId() {
    return Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
  }

  uploadPath(id) {
    return path.join(this.uploadsDir, `${id}.mp3`);
  }

  create(fields) {
    const now = Date.now();
    const job = { speakerNames: {}, ...fields, createdAt: now, updatedAt: now };
    this.jobs.set(job.id, job);
    this.#save(job);
    return job;
  }

  get(id) {
    return this.jobs.get(id);
  }

  /** 列表只返回摘要，不带全文 */
  list() {
    return [...this.jobs.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(({ segments, ...rest }) => ({ ...rest, segmentCount: segments?.length ?? 0 }));
  }

  update(id, patch) {
    const job = this.jobs.get(id);
    if (!job) return null;
    Object.assign(job, patch, { updatedAt: Date.now() });
    this.#save(job);
    return job;
  }

  remove(id) {
    if (!this.jobs.delete(id)) return false;
    fs.rmSync(path.join(this.jobsDir, `${id}.json`), { force: true });
    fs.rmSync(this.uploadPath(id), { force: true });
    return true;
  }

  #save(job) {
    const file = path.join(this.jobsDir, `${job.id}.json`);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(job));
    fs.renameSync(tmp, file);
  }
}
