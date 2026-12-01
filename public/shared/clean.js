// 去除语气词（规则保守，宁可少删也不误删）。网页和服务端导出共用这一份代码。
//
// 会删：
//   · 纯填充音，出现在任何位置都删：嗯、呃、呣（正常词语里不会出现这几个字）
//   · 单独成句的感叹/应答音：「啊，」「哦。」「额，」「哎，」「哈哈」……
//     只有前后都是标点、开头或结尾时才删，所以「金额」「好啊」「是吗」「对吧」都不会动
//   · 英文填充音：um、uh、erm、hmm
// 不删：句末有语法作用的语气词（吗、呢、吧、啊、呀、嘛……），比如「好吗？」「走吧。」

const ALWAYS = /[嗯呃呣]+/g;
const STANDALONE = /^(?:[啊哦噢喔哎唉诶欸额呀哈哼唔])+$/;
const EN_FILLER = /\b(?:u+m+|u+h+|e+r+m+|h+m+|m+h+m+)\b[\s,]*/gi;
const DELIM = /([，。！？、；：,.!?;:…~～]+)/;
const TERMINAL = /[。！？.!?…]/;

export function removeFillers(text) {
  if (!text) return '';
  const parts = text.split(DELIM); // 偶数下标是分句，奇数下标是标点
  let out = '';
  for (let i = 0; i < parts.length; i += 2) {
    let clause = parts[i].replace(ALWAYS, '').replace(EN_FILLER, '').replace(/\s{2,}/g, ' ');
    const delim = parts[i + 1] || '';
    if (STANDALONE.test(clause.trim())) clause = '';

    if (clause.trim()) {
      if (/[，、；：,;:]$/.test(out)) clause = (/[,;:]$/.test(out) ? ' ' : '') + clause.trimStart();
      out += clause + delim;
    } else if (delim && TERMINAL.test(delim) && out) {
      // 删掉的是句末那一截：把前面的逗号换成句号等结束符
      out = out.replace(/[，、；：,;:\s]+$/, '') + delim;
    }
    // 其它情况：这一截只剩语气词，连同后面的逗号一起去掉
  }
  out = out.trim();
  if (/^[\s，。！？、；：,.!?;:…~～]*$/.test(out)) return '';
  // 英文句首的填充词删掉后，把下一个词首字母改成大写
  if (/^[A-Za-z]*[A-Z]/.test(text.trim()) && /^[a-z]/.test(out)) out = out[0].toUpperCase() + out.slice(1);
  return out;
}

/** 对一组句子去语气词；变成空的句子直接去掉 */
export function cleanSegments(segments) {
  const out = [];
  for (const seg of segments || []) {
    const text = removeFillers(seg.text);
    if (text) out.push(text === seg.text ? seg : { ...seg, text });
  }
  return out;
}
