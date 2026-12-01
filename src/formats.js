// 把统一格式的转写结果导出成 TXT / SRT / JSON。
// 结果格式：{ segments: [{ start, end, speaker, text }], speakers: ['1','2'], speakerNames: { '1': '张三' } }
// 每个导出函数都接受 { clean: true } 表示去掉语气词。
import { cleanSegments } from '../public/shared/clean.js';

const segmentsOf = (job, opts = {}) => (opts.clean ? cleanSegments(job.segments) : job.segments || []);

export function speakerName(job, speaker) {
  if (speaker == null) return '';
  const custom = job.speakerNames?.[speaker];
  return custom && custom.trim() ? custom.trim() : `说话人${speaker}`;
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** 秒 → HH:MM:SS */
export function clock(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** 秒 → SRT 时间 HH:MM:SS,mmm */
export function srtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

/** 拼接句子：中文直接相连，两边都是拉丁字母/数字时加空格 */
export function joinText(a, b) {
  if (!a) return b;
  if (!b) return a;
  return /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b) ? `${a} ${b}` : a + b;
}

/** 连续同一说话人的句子合并成一段 */
export function paragraphs(segments) {
  const out = [];
  for (const seg of segments) {
    const last = out[out.length - 1];
    if (last && last.speaker === seg.speaker) {
      last.text = joinText(last.text, seg.text);
      last.end = seg.end;
    } else {
      out.push({ speaker: seg.speaker, start: seg.start, end: seg.end, text: seg.text });
    }
  }
  return out;
}

export function toTxt(job, opts) {
  return (
    paragraphs(segmentsOf(job, opts))
      .map((p) => {
        const who = speakerName(job, p.speaker);
        return `[${clock(p.start)}] ${who ? who + '：' : ''}${p.text}`;
      })
      .join('\n\n') + '\n'
  );
}

export function toSrt(job, opts) {
  return segmentsOf(job, opts)
    .map((seg, i) => {
      const who = speakerName(job, seg.speaker);
      return `${i + 1}\n${srtTime(seg.start)} --> ${srtTime(seg.end)}\n${who ? who + '：' : ''}${seg.text}\n`;
    })
    .join('\n');
}

export function toJson(job, opts = {}) {
  const speakers = Object.fromEntries((job.speakers || []).map((s) => [s, speakerName(job, s)]));
  return JSON.stringify(
    {
      filename: job.filename,
      provider: job.provider,
      durationSec: job.durationSec ?? null,
      costCNY: job.costCNY ?? null,
      fillersRemoved: !!opts.clean,
      speakers,
      segments: segmentsOf(job, opts).map((seg) => ({
        start: seg.start,
        end: seg.end,
        speaker: seg.speaker,
        speakerName: speakerName(job, seg.speaker),
        text: seg.text,
      })),
    },
    null,
    2,
  );
}

export const EXPORTERS = {
  txt: { fn: toTxt, mime: 'text/plain; charset=utf-8' },
  srt: { fn: toSrt, mime: 'application/x-subrip; charset=utf-8' },
  json: { fn: toJson, mime: 'application/json; charset=utf-8' },
};
