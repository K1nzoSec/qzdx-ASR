import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeFillers, cleanSegments } from '../public/shared/clean.js';

const cases = [
  // [原文, 期望]
  ['嗯，我觉得可以。', '我觉得可以。'],
  ['我觉得，嗯，可以。', '我觉得，可以。'],
  ['好的，嗯。', '好的。'],
  ['嗯嗯，对，没问题。', '对，没问题。'],
  ['呃这个方案呃还要再看看。', '这个方案还要再看看。'],
  ['啊，原来是这样啊。', '原来是这样啊。'],
  ['额，那个金额不对。', '那个金额不对。'],
  ['哈哈哈，太好了！', '太好了！'],
  ['嗯。', ''],
  ['啊？', ''],
  ['Well, um, I think so.', 'Well, I think so.'],
  ['Uh, the upload page is finished.', 'The upload page is finished.'],
];

// 有语法作用的语气词不能动
const keep = ['好吗？', '是吗？', '走吧。', '对啊，就是这样。', '你呢？', '好呀！', '他额外付了钱。', '这是金额。', '哦买噶'];

test('删除语气词', () => {
  for (const [input, expected] of cases) assert.equal(removeFillers(input), expected, input);
});

test('保留有语法作用的语气词', () => {
  for (const s of keep) assert.equal(removeFillers(s), s);
});

test('只剩语气词的句子整句去掉', () => {
  const segs = [
    { start: 0, end: 1, speaker: '1', text: '嗯。' },
    { start: 1, end: 2, speaker: '1', text: '嗯，好的。' },
    { start: 2, end: 3, speaker: '2', text: '是吗？' },
  ];
  assert.deepEqual(cleanSegments(segs).map((s) => s.text), ['好的。', '是吗？']);
  assert.equal(cleanSegments(segs)[1], segs[2]); // 没变的句子原样返回
});
