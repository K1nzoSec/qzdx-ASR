#!/usr/bin/env node
// 管理员终端账号管理：支持直接运行进入交互菜单，也支持命令行参数。
// 用法：
//   npm run user                         # 交互式菜单
//   npm run user -- set [用户名] [密码]   # 创建账号或重置密码（缺省项交互输入）
//   npm run user -- del [用户名]          # 删除账号
//   npm run user -- list                  # 查看所有账号
import path from 'node:path';
import { AuthStore } from './src/auth.js';
import { interactiveSetUser, interactiveDelUser, printUsers, runUsersMenu } from './src/tty-admin.js';

const dataDir = path.resolve(process.env.DATA_DIR || 'data');
const auth = new AuthStore(dataDir);

function printHelp() {
  console.log(`ASR 管理员账号工具（数据目录：${dataDir}）

用法：
  node --env-file-if-exists=.env users.js                       进入交互式菜单
  node --env-file-if-exists=.env users.js set [用户名] [密码]   创建账号或重置密码（缺省项交互输入）
  node --env-file-if-exists=.env users.js del [用户名]          删除账号
  node --env-file-if-exists=.env users.js list                  查看所有账号

示例：
  npm run user
  npm run user -- set admin
  npm run user -- set alice 123456
  npm run user -- list
  npm run user -- del alice

Docker 环境：
  docker compose exec -it asr node users.js`);
}

async function main() {
  const [cmd, arg1, arg2] = process.argv.slice(2);

  if (!cmd) {
    if (process.stdin.isTTY) {
      await runUsersMenu(auth);
    } else {
      printHelp();
      console.log(`\n当前已配置账号数：${auth.list().length}`);
    }
    return;
  }

  if (cmd === '-h' || cmd === '--help' || cmd === 'help') {
    printHelp();
    console.log(`\n当前已配置账号数：${auth.list().length}`);
    return;
  }

  if (cmd === 'list' || cmd === 'ls') {
    printUsers(auth);
    return;
  }

  if (cmd === 'set' || cmd === 'add') {
    const ok = await interactiveSetUser(auth, arg1, arg2);
    if (!ok) process.exit(1);
    return;
  }

  if (cmd === 'del' || cmd === 'rm' || cmd === 'remove') {
    const ok = await interactiveDelUser(auth, arg1);
    if (!ok) process.exit(1);
    return;
  }

  console.error(`未知命令：${cmd}`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  if (!err.aborted) console.error(`错误：${err.message}`);
  process.exit(1);
});
