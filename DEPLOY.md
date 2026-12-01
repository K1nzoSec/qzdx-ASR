# 部署到服务器

这是一个网页版的语音转写工具：上传 MP3，调用阿里云百炼 Fun-ASR 转成中文文字，并区分说话人。
没有 npm 依赖，只需要 **Node.js 22+**，或者 **Docker**。

压缩包里的 `.env` 已经配好（API Key、监听 0.0.0.0:8000），解压就能跑。

## 方式一：Docker Compose（推荐）

```bash
cd asr-web
docker compose up -d --build
docker compose logs -f      # 看到“ASR 服务已启动”就好了
```

浏览器打开 `http://服务器IP:8000`。
上传的音频和结果保存在 Docker 卷 `asr-data` 里，重建容器不会丢。

更新代码：替换文件后执行 `docker compose up -d --build`。

## 方式二：直接用 Node.js 22+

```bash
cd asr-web
node --version              # 需要 v22.9 以上
npm start                   # 会自动读取 .env
```

长期运行可以用 pm2：`pm2 start "npm start" --name asr`；
也可以用 systemd，ExecStart 写成 `/usr/bin/node --env-file=.env server.js`，WorkingDirectory 写成项目目录。

## 放在 Nginx 后面（可选）

```nginx
location /asr/ {                      # 也可以直接用 location /
    proxy_pass http://127.0.0.1:8000/;
    client_max_body_size 1100m;       # 允许上传大文件
    proxy_request_buffering off;      # 边传边写，不在 Nginx 缓存整个文件
    proxy_read_timeout 600s;
    proxy_send_timeout 600s;
}
```

网页里用的都是相对路径，挂在子路径（如 `/asr/`）下也能用。
前面有 Nginx 时，可以把 `docker-compose.yml` 里的端口改成 `"127.0.0.1:8000:8000"`，不直接对外暴露。

## 账号管理（默认需登录后使用）

服务默认开启账密登录，管理员在服务器终端设置账号密码（无需重启服务，实时生效）：

```bash
# 直接运行 Node 环境
npm run user -- set admin           # 交互式输入密码（不回显）
npm run user -- set alice 123456    # 或直接传密码
npm run user -- list                # 查看所有账号
npm run user -- del alice           # 删除账号（登录态立刻失效）

# Docker 环境
docker compose exec asr node users.js set admin
```

账号密码使用 `scrypt` 加盐哈希保存在 `data/users.json`。如需临时关闭登录验证，可在 `.env` 中设置 `AUTH_REQUIRED=0`。

## 配置项（`.env`）

| 变量 | 说明 |
|---|---|
| `DASHSCOPE_API_KEY` | 阿里云百炼 API Key（必填） |
| `AUTH_REQUIRED` | 是否强制登录，默认 `1`（开启）；设为 `0` 关闭 |
| `HOST` / `PORT` | 监听地址和端口，服务器上用 `0.0.0.0` / `8000` |
| `ALIYUN_ACCESS_KEY_ID` / `ALIYUN_ACCESS_KEY_SECRET` | 可选，用来在右上角显示账户余额（只读权限） |
| `MAX_UPLOAD_MB` | 单个文件上限，默认 1024 |
| `DATA_DIR` | 数据目录，默认 `./data` |

## HTTP 接口（如果要从别的程序调用）

（已开启登录时，curl 加上 `-u 用户名:密码` 即可通过 HTTP Basic 校验。）

```bash
# 1. 上传（请求体就是 MP3 文件本身；文件名要 URL 编码）
curl -X POST http://服务器:8000/api/jobs \
  -H "x-filename: meeting.mp3" -H "x-speaker-count: 2" \
  --data-binary @meeting.mp3
# → 201 {"id":"mx0...","status":"queued",...}

# 2. 查询进度：status 依次是 queued → uploading → transcribing → done / error
curl http://服务器:8000/api/jobs/<id>

# 3. 下载结果：fmt = txt | srt | json；clean=1 表示去掉语气词
curl "http://服务器:8000/api/jobs/<id>/download?fmt=json&clean=1"
```

其它接口：`GET /api/jobs`（任务列表）、`DELETE /api/jobs/<id>`（删除任务和音频）、
`PATCH /api/jobs/<id>`（请求体 `{"speakerNames":{"1":"张三"}}`，给说话人改名）、
`GET /api/billing`（余额和累计费用）。

`json` 格式的结果：

```json
{
  "filename": "meeting.mp3",
  "durationSec": 332.6,
  "costCNY": 0.06,
  "speakers": { "1": "张三", "2": "说话人2" },
  "segments": [{ "start": 0.2, "end": 3.7, "speaker": "1", "speakerName": "张三", "text": "大家好。" }]
}
```

## 注意

- 说话人分离只支持**单声道**音频；双声道 MP3 只识别第 1 个声道，页面会提示。
- 每次转写按有效语音时长计费（约 0.79 元/小时），费用记在 Key 所有者的阿里云账户上。
- 任务队列在内存里，服务重启时正在处理的任务会标记为失败，重新上传即可。
