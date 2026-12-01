import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseResult } from '../src/providers/dashscope.js';

// 按 Fun-ASR 文档里的结果结构构造
const sample = {
  file_url: 'oss://dashscope-instant/x/audio.mp3',
  properties: { audio_format: 'mp3', channels: [0], original_sampling_rate: 16000, original_duration_in_milliseconds: 9000 },
  transcripts: [
    {
      channel_id: 0,
      content_duration_in_milliseconds: 8000,
      text: '你好。今天开会。好的。',
      sentences: [
        { begin_time: 100, end_time: 2000, text: '你好。', sentence_id: 1, speaker_id: 0, words: [] },
        { begin_time: 2100, end_time: 4000, text: '今天开会。', sentence_id: 2, speaker_id: 0, words: [] },
        { begin_time: 4200, end_time: 6000, text: '好的。', sentence_id: 3, speaker_id: 1, words: [] },
      ],
    },
  ],
};

test('解析 Fun-ASR 结果', () => {
  const r = parseResult(sample);
  assert.equal(r.durationSec, 9);
  assert.deepEqual(r.segments[0], { start: 0.1, end: 2, speaker: 0, text: '你好。' });
  assert.equal(r.segments[2].speaker, 1);
  assert.deepEqual(r.warnings, []);
});

test('双声道 / 没有 speaker_id 时给出提示', () => {
  const data = structuredClone(sample);
  data.properties.channels = [0, 1];
  for (const s of data.transcripts[0].sentences) delete s.speaker_id;
  const r = parseResult(data);
  assert.equal(r.warnings.length, 2);
  assert.equal(r.segments[0].speaker, null);
});
