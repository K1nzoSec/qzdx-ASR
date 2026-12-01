// 入口：npm start（读取 .env），或 npm run mock 用假数据测试。
import os from 'node:os';
import path from 'node:path';
import { createApp } from './src/app.js';
import { AuthStore } from './src/auth.js';
import { startServerConsole } from './src/tty-admin.js';
import { loadProvider } from './src/providers/index.js';

function getLanIps() {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const info of list || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      // 跳过常见代理 TUN(198.18.x.x) 和链路本地地址(169.254.x.x)
      if (info.address.startsWith('198.18.') || info.address.startsWith('169.254.')) continue;
      ips.push(info.address);
    }
  }
  return ips;
}

const argProvider = process.argv.find((a) => a.startsWith('--provider='))?.split('=')[1];
const providerName = argProvider || process.env.ASR_PROVIDER || 'dashscope';
const port = Number(process.env.PORT || 8000);
const host = process.env.HOST || '127.0.0.1';
const dataDir = path.resolve(process.env.DATA_DIR || 'data');
const maxUploadBytes = Number(process.env.MAX_UPLOAD_MB || 1024) * 1024 * 1024;
const password = (process.env.ACCESS_PASSWORD || '').trim();
const authRequired = !['0', 'false', 'off'].includes(String(process.env.AUTH_REQUIRED || '').toLowerCase());
const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(host);

const auth = new AuthStore(dataDir);
const provider = await loadProvider(providerName);
const server = createApp({ dataDir, provider, maxUploadBytes, password, authRequired });

server.listen(port, host, () => {
  const userCount = auth.list().length;
  const authLabel = authRequired ? `已开启（${userCount} 个账号）` : password ? '仅全局密码' : '未开启';
  console.log(`ASR 服务已启动：http://${isLocal ? host : 'localhost'}:${port}${isLocal ? '' : `（监听 ${host}）`}`);
  if (!isLocal) {
    for (const ip of getLanIps()) console.log(`局域网访问：  http://${ip}:${port}`);
  }
  console.log(`服务商：${provider.name}    数据目录：${dataDir}    登录验证：${authLabel}`);
  if (authRequired && userCount === 0 && !process.stdin.isTTY) {
    console.warn('⚠ 尚未设置登录账号，请管理员在终端运行：node --env-file-if-exists=.env users.js');
  }
  const problem = provider.checkConfig();
  if (problem) console.warn(`⚠ ${problem}`);

  if (authRequired && process.stdin.isTTY) {
    startServerConsole(auth, { promptFirstUser: true }).catch((err) => console.error(err));
  }
});

// Docker / systemd 停止服务时立即退出
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));
