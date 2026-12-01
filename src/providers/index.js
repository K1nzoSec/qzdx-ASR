// 服务商注册表。新增服务商：在本目录写一个模块，导出
//   name: string
//   checkConfig(): string | null        —— 缺配置时返回提示文字
//   transcribe(filePath, { speakerCount }, onStatus): Promise<{
//     durationSec?: number,
//     segments: [{ start: 秒, end: 秒, speaker: 任意 id 或 null, text }],
//     warnings?: string[]
//   }>
//   onStatus(status, message)，status 取 'uploading' | 'transcribing'
//   返回值里可以带 billedSec（计费秒数）和 costCNY（本次费用，元）
// 可选：getBalance(): Promise<{ configured, available?, cash?, currency?, hint? }>
// 然后在下面的 PROVIDERS 里加一行。

const PROVIDERS = {
  dashscope: () => import('./dashscope.js'),
  mock: () => import('./mock.js'),
};

export async function loadProvider(name) {
  const load = PROVIDERS[name];
  if (!load) throw new Error(`未知的 ASR_PROVIDER: "${name}"，可选：${Object.keys(PROVIDERS).join(', ')}`);
  return load();
}

/**
 * 统一整理服务商的输出：按时间排序、去掉空句、
 * 把说话人 id 按首次出现的顺序重新编号成 '1','2',…
 */
export function normalizeResult(raw) {
  const map = new Map();
  const segments = (raw.segments || [])
    .filter((s) => s.text && s.text.trim())
    .sort((a, b) => a.start - b.start)
    .map((s) => {
      let speaker = null;
      if (s.speaker != null) {
        if (!map.has(s.speaker)) map.set(s.speaker, String(map.size + 1));
        speaker = map.get(s.speaker);
      }
      return { start: s.start, end: s.end, speaker, text: s.text.trim() };
    });
  const durationSec = raw.durationSec ?? (segments.length ? segments[segments.length - 1].end : 0);
  return {
    durationSec,
    segments,
    speakers: [...map.values()],
    warnings: raw.warnings || [],
    billedSec: raw.billedSec ?? null,
    costCNY: raw.costCNY ?? null,
  };
}
