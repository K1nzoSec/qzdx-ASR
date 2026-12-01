// 终端交互输入工具：供 server.js 启动/运行时交互管理，以及 users.js 单独运行使用。
import readline from 'node:readline';
import { validateUsername, validatePassword } from './auth.js';

// 非 TTY 管道输入时复用同一个行读取器，避免多次 createInterface 丢弃后续缓冲行
let pipeLines = null;
async function readPipeLine(question) {
  process.stdout.write(question);
  if (!pipeLines) {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    pipeLines = rl[Symbol.asyncIterator]();
  }
  const { value, done } = await pipeLines.next();
  return done ? null : value;
}

/** 从 stdin 读一行（兼容 TTY 和管道输入） */
export function askLine(question) {
  if (!process.stdin.isTTY) return readPipeLine(question);
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.once('SIGINT', () => {
      rl.close();
      process.stdout.write('\n');
      reject(Object.assign(new Error('已取消'), { aborted: true }));
    });
    rl.once('close', () => {
      if (!answered) resolve(null);
    });
    rl.question(question, (ans) => {
      answered = true;
      rl.close();
      resolve(ans);
    });
  });
}

/** 从 stdin 读密码（TTY 下隐藏回显；非 TTY 下按行读取） */
export function askPassword(question) {
  if (!process.stdin.isTTY) return askLine(question);
  return new Promise((resolve, reject) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    const prevRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(Boolean(prevRaw));
      stdin.pause();
    };
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') {
          cleanup();
          process.stdout.write('\n');
          return resolve(value);
        }
        if (c === '\u0003') {
          cleanup();
          process.stdout.write('\n');
          return reject(Object.assign(new Error('已取消'), { aborted: true }));
        }
        if (c === '\u007f' || c === '\b') {
          if (value.length > 0) value = value.slice(0, -1);
          continue;
        }
        value += c;
      }
    };
    stdin.on('data', onData);
  });
}

export function printUsers(auth) {
  const list = auth.list();
  if (!list.length) {
    console.log('当前还没有配置任何账号。');
    return;
  }
  console.log(`共 ${list.length} 个账号：`);
  for (const u of list) {
    const updated = new Date(u.updatedAt).toLocaleString('zh-CN');
    console.log(`  - ${u.username}\t(更新于 ${updated})`);
  }
}

export async function interactiveSetUser(auth, presetUsername, presetPassword) {
  let username = presetUsername;
  if (!username) {
    const ans = await askLine('请输入用户名：');
    if (ans == null) return false;
    username = ans.trim();
  }
  const uErr = validateUsername(username);
  if (uErr) {
    console.error(`错误：${uErr}`);
    return false;
  }

  let password = presetPassword;
  if (password === undefined) {
    password = await askPassword(`请输入 ${username} 的密码：`);
    if (password == null) return false;
    const pErr = validatePassword(password);
    if (pErr) {
      console.error(`错误：${pErr}`);
      return false;
    }
    if (process.stdin.isTTY) {
      const confirm = await askPassword('请再次输入密码确认：');
      if (confirm !== password) {
        console.error('错误：两次输入的密码不一致');
        return false;
      }
    }
  } else {
    const pErr = validatePassword(password);
    if (pErr) {
      console.error(`错误：${pErr}`);
      return false;
    }
  }

  const res = auth.setUser(username, password);
  console.log(res.created ? `✓ 已创建账号：${res.username}` : `✓ 已更新密码：${res.username}（原有登录态已自动失效）`);
  return true;
}

export async function interactiveDelUser(auth, presetUsername) {
  let username = presetUsername;
  if (!username) {
    printUsers(auth);
    if (!auth.hasUsers()) return false;
    const ans = await askLine('请输入要删除的用户名：');
    if (ans == null) return false;
    username = ans.trim();
  }
  if (!username) {
    console.error('错误：用户名不能为空');
    return false;
  }
  if (auth.removeUser(username)) {
    console.log(`✓ 已删除账号：${username}`);
    return true;
  }
  console.error(`错误：账号不存在：${username}`);
  return false;
}

/** 独立交互菜单（直接运行 node users.js 无参数时进入） */
export async function runUsersMenu(auth) {
  console.log(`ASR 管理员账号管理（数据目录：${auth.dataDir}）`);
  while (true) {
    console.log('\n请选择操作：1) 添加/修改账号  2) 查看账号  3) 删除账号  0) 退出');
    let choice;
    try {
      choice = await askLine('> ');
    } catch (err) {
      if (err.aborted) return;
      throw err;
    }
    if (choice == null) return;
    const c = choice.trim();
    try {
      if (c === '0' || c === 'q' || c === 'exit') return;
      if (c === '1') await interactiveSetUser(auth);
      else if (c === '2') printUsers(auth);
      else if (c === '3') await interactiveDelUser(auth);
      else if (c) console.log('请输入 1 / 2 / 3 / 0');
    } catch (err) {
      if (err.aborted) console.log('已取消当前操作。');
      else console.error(`错误：${err.message}`);
    }
  }
}

/** 服务运行时内置终端控制台：首次无账号时直接引导输入，运行期间随时可输命令管理账号 */
export async function startServerConsole(auth, { promptFirstUser = true } = {}) {
  if (!process.stdin.isTTY) return;

  if (promptFirstUser && !auth.hasUsers()) {
    console.log('\n当前还没有登录账号，请直接在此输入创建第一个账号（按 Ctrl+C 退出服务）：');
    while (!auth.hasUsers()) {
      try {
        await interactiveSetUser(auth);
      } catch (err) {
        if (err.aborted) process.exit(0);
        console.error(`错误：${err.message}`);
      }
    }
  }

  console.log('\n管理员终端命令：set [用户名] [密码]  |  list  |  del [用户名]  |  help（Ctrl+C 停止服务）');
  while (true) {
    let line;
    try {
      line = await askLine('asr> ');
    } catch (err) {
      if (err.aborted) process.exit(0);
      throw err;
    }
    if (line == null) return;
    const parts = line.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    const [cmd, arg1, ...rest] = parts;
    const arg2 = rest.length ? rest.join(' ') : undefined;

    try {
      if (cmd === 'set' || cmd === 'add') {
        await interactiveSetUser(auth, arg1, arg2);
      } else if (cmd === 'list' || cmd === 'ls') {
        printUsers(auth);
      } else if (cmd === 'del' || cmd === 'rm' || cmd === 'remove') {
        await interactiveDelUser(auth, arg1);
      } else if (cmd === 'help' || cmd === '?') {
        console.log('命令：set [用户名] [密码]  |  list  |  del [用户名]  |  quit');
      } else if (cmd === 'quit' || cmd === 'exit') {
        process.exit(0);
      } else {
        console.log(`未知命令：${cmd}（输入 help 查看可用命令）`);
      }
    } catch (err) {
      if (err.aborted) console.log('已取消当前操作。');
      else console.error(`错误：${err.message}`);
    }
  }
}
