# 语音转写（MP3 → 中文文字 + 说话人区分）

在本地网页上传 MP3，调用云端 ASR 转成文字，区分说话人，可以给说话人改名，并导出 TXT / SRT / JSON。
只需要 Node.js 22 以上，**没有 npm 依赖**，不用装 Python 和 ffmpeg。

## 1. 买 API Key（阿里云百炼 Fun-ASR）

1. 注册并实名认证阿里云账号。
2. 打开 [百炼控制台](https://bailian.console.aliyun.com/)，开通模型服务（新用户有免费额度）。
3. 地域选 **华北2（北京）**，在「API-KEY」页面创建一个 Key（形如 `sk-...`）。
4. 费用参考：`fun-asr` 原价 0.00022 元/秒，大约 **0.79 元/小时音频**（以控制台为准）。

> 为什么选它：中文和中英混说的识别效果好，自带标点，支持说话人分离，价格低。
> 本工具会把音频上传到百炼的**免费临时存储**（48 小时后自动删除），再交给 Fun-ASR 识别。

## 2. 启动

```powershell
Copy-Item .env.example .env   # 然后用记事本打开 .env，填 DASHSCOPE_API_KEY
npm start
```

浏览器打开 http://127.0.0.1:8000 ，拖入 MP3 即可。

还没有 Key 时，可以先用模拟数据看看界面：

```powershell
npm run mock
```

## 3. 使用说明

- **说话人数**：知道有几个人时选上，结果更准；不确定就选「自动判断」。
- **说话人分离只支持单声道音频**。双声道 MP3 只会识别第 1 个声道，页面会给出提示。
- 建议单个文件不超过 2 小时（Fun-ASR 对较长音频做说话人分离可能失败）。
- 点击文字或时间可以跳到音频对应位置；给说话人改名会自动保存，导出的文件也会使用新名字。
- **去除语气词**开关（默认打开）：删除「嗯」「呃」，以及单独成句的「啊，」「哦，」「哎，」「额，」等；
  有语法作用的句末语气词（好吗、走吧、对啊、是不是……）不会删。开关同时影响显示和导出。
  规则在 `public/shared/clean.js`，比较保守：句中没有标点隔开的「哎」「那那」这类会保留。
- **费用**：每个任务显示「本次费用约 ¥…」，顶部显示本工具累计花费。按接口返回的计费时长 × 单价估算
  （阿里云只对有人说话的部分计费，所以通常比音频时长短）；免费额度内实际不扣钱。

### 显示账户余额（可选）

百炼的 API Key 查不了余额，需要另外配置一对阿里云 AccessKey：

1. 打开 [RAM 访问控制](https://ram.console.aliyun.com/users)，新建一个用户，勾选「使用永久 AccessKey 访问」。
2. 给这个用户授权 **AliyunBSSReadOnlyAccess**（只读费用中心），不要给其它权限。
3. 把 AccessKey ID 和 Secret 填进 `.env` 的 `ALIYUN_ACCESS_KEY_ID` / `ALIYUN_ACCESS_KEY_SECRET`，重启服务。

页面右上角会显示可用额度，点击可刷新。按量计费的扣款有延迟，余额不会在转写完立刻变化。
- 上传的音频和结果保存在 `data/` 目录，在页面上点「删除」会一并删除。
- 服务只监听 `127.0.0.1`，局域网其他机器访问不到。如果需要，在 `.env` 里设置 `HOST=0.0.0.0`。

## 部署到服务器

见 [DEPLOY.md](DEPLOY.md)：Docker / Node 部署、访问密码、Nginx 配置和 HTTP 接口说明。

## 4. 换服务商

服务商代码在 `src/providers/`。新增一个服务商：

1. 新建 `src/providers/xxx.js`，导出 `name`、`checkConfig()`、`transcribe(filePath, { speakerCount }, onStatus)`，
   返回 `{ durationSec, segments: [{ start, end, speaker, text }], warnings }`（时间单位为秒，`speaker` 用服务商原始的 id 即可）。
2. 在 `src/providers/index.js` 的 `PROVIDERS` 里加一行。
3. 在 `.env` 里设置 `ASR_PROVIDER=xxx`。

网页、导出、说话人编号都不用改。

## 5. 开发

```powershell
npm test
```

| 路径 | 说明 |
|---|---|
| `server.js` | 入口，读取配置 |
| `src/app.js` | HTTP 路由、上传、任务队列 |
| `src/jobs.js` | 任务存储（`data/jobs/*.json`） |
| `src/formats.js` | TXT / SRT / JSON 导出 |
| `public/shared/clean.js` | 去除语气词规则（网页和导出共用） |
| `src/aliyun-bss.js` | 查询阿里云账户余额 |
| `src/providers/` | 服务商：`dashscope`（阿里云百炼）、`mock`（模拟数据） |
| `public/` | 网页 |
