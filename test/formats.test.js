import { test } from 'node:test';
import assert from 'node:assert/strict';
import { srtTime, clock, toTxt, toSrt, toJson, paragraphs, joinText } from '../src/formats.js';
import { normalizeResult } from '../src/providers/index.js';

const job = {
  filename: 'meeting.mp3',
  provider: 'mock',
  durationSec: 10,
  speakers: ['1', '2'],
  speakerNames: { '1': '张三' },
  segments: [
    { start: 0.5, end: 2, speaker: '1', text: '你好。' },
    { start: 2.1, end: 3.5, speaker: '1', text: '今天开会。' },
    { start: 3.6, end: 5.25, speaker: '2', text: '好的。' },
  ],
};

test('时间格式', () => {
  assert.equal(srtTime(0), '00:00:00,000');
  assert.equal(srtTime(3725.0456), '01:02:05,046');
  assert.equal(clock(3725.9), '01:02:05');
});

test('中英文拼接', () => {
  assert.equal(joinText('你好。', '世界'), '你好。世界');
  assert.equal(joinText('hello', 'world'), 'hello world');
});

test('同一说话人连续句子合并成段', () => {
  const p = paragraphs(job.segments);
  assert.equal(p.length, 2);
  assert.deepEqual(p[0], { speaker: '1', start: 0.5, end: 3.5, text: '你好。今天开会。' });
});

test('TXT 使用自定义名字，没改名的用默认名', () => {
  assert.equal(toTxt(job), '[00:00:00] 张三：你好。今天开会。\n\n[00:00:03] 说话人2：好的。\n');
});

test('SRT 每句一条', () => {
  const srt = toSrt(job);
  assert.match(srt, /^1\n00:00:00,500 --> 00:00:02,000\n张三：你好。\n/);
  assert.match(srt, /\n3\n00:00:03,600 --> 00:00:05,250\n说话人2：好的。\n$/);
});

test('JSON 带说话人名字', () => {
  const j = JSON.parse(toJson(job));
  assert.deepEqual(j.speakers, { '1': '张三', '2': '说话人2' });
  assert.equal(j.segments[2].speakerName, '说话人2');
});

test('normalizeResult 按首次出现顺序重新编号说话人，去掉空句', () => {
  const r = normalizeResult({
    segments: [
      { start: 5, end: 6, speaker: 0, text: 'B' },
      { start: 1, end: 2, speaker: 3, text: 'A' },
      { start: 3, end: 4, speaker: 3, text: '  ' },
    ],
  });
  assert.deepEqual(r.speakers, ['1', '2']);
  assert.deepEqual(r.segments.map((s) => [s.speaker, s.text]), [['1', 'A'], ['2', 'B']]);
  assert.equal(r.durationSec, 6);
});
