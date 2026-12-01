// 假的服务商：不需要 key，返回一段固定的双人对话，用来测试网页。
export const name = 'mock';

export function checkConfig() {
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SCRIPT = [
  [0, 'A', '大家好，欢迎收听本期节目。嗯，今天我们聊一聊语音识别。'],
  [0, 'B', '你好，很高兴来到这里。'],
  [0, 'A', '呃，先说说，你平时用 ASR 做什么？'],
  [0, 'B', '嗯，主要是把会议录音转成文字，然后整理纪要。'],
  [0, 'B', '以前手动记录，啊，一个小时的会要整理半天。'],
  [0, 'A', '那说话人区分对你来说很重要吧？'],
  [0, 'B', '对啊，不然看不出谁说了什么。嗯。'],
  [0, 'A', '好的，今天就先聊到这里，谢谢！'],
];

export async function getBalance() {
  return { configured: true, currency: 'CNY', available: 88.88, cash: 88.88, mock: true };
}

export async function transcribe(filePath, opts, onStatus) {
  const delay = Number(process.env.MOCK_DELAY_MS ?? 1500);
  onStatus('uploading', '（模拟）上传中…');
  await sleep(delay);
  onStatus('transcribing', '（模拟）识别中…');
  await sleep(delay);

  let t = 0.5;
  const segments = SCRIPT.map(([, speaker, text]) => {
    const len = Math.max(1.5, text.length * 0.22);
    const seg = { start: t, end: t + len, speaker, text };
    t += len + 0.4;
    return seg;
  });
  return { durationSec: t, segments, billedSec: t, costCNY: t * 0.00022, warnings: ['这是模拟数据，不是真实识别结果。'] };
}
