# Folio

多用户私有小说书库、在线阅读器、CLI 上传与书源同步平台（Node 22+ / pnpm monorepo / 全 ESM）。

## 架构概览

```text
apps/
  server/          Fastify 5 + Drizzle ORM + PostgreSQL（端口 3026）
                   同时提供 REST API、独立 worker 进程与生产环境 Web 静态托管
  web/             Vite + React 19 + React Router 7 书架与在线阅读器（开发端口 5197）
  cli/             folio 命令行工具（上传 TXT、管理书库、搜索与同步书源）
packages/
  dto/             跨端共享的 Zod Schema 与 TypeScript 类型契约（@folio/dto）
  source-engine/   书源规则解析与抓取引擎，内置 sources/builtin.json（@folio/source-engine）
deploy/
  nginx/           入口 Nginx 站点模板（folio.aimo.plus.conf）
```

- **书本正文存储**：按用户隔离存储在 `DATA_DIR/books/<userId>/<bookId>/book.txt`（原子写入与路径校验），章节按字节偏移切片读取。
- **封面与图片**：通过 S3 兼容对象存储管理（默认预留 `ATTACHMENT_S3_*`）。
- **书源同步**：`apps/server/src/worker.ts` 独立进程轮询任务队列并调用 `@folio/source-engine` 抓取章节；自定义书源 JSON 放在 `DATA_DIR/sources/`。

## 本地开发

### 环境准备

- Node.js `>= 22`
- pnpm `10.22.0`
- 外部依赖：PostgreSQL（测试环境已配置 `apps/server/.env.test`，对应测试库 `folio_test`、S3 测试桶 `folio-test` 与测试 OIDC realm `aimo-plus-test`）

### 安装与启动

```bash
pnpm install

# 配置本地开发环境变量（勿提交 .env）
cp .env.production.example apps/server/.env
# 按本地开发库、测试密钥与 WEB_ORIGIN=http://localhost:5197 调整 apps/server/.env

# 一键启动：构建共享包 → 执行迁移 → 启动 server(:3026) + worker + web(:5197)
./dev.sh
```

也可以分终端手动运行：

```bash
pnpm --filter @folio/dto build
pnpm --filter @folio/source-engine build
pnpm --filter @folio/server migrate
pnpm dev          # 并行启动 server :3026 与 web :5197
pnpm dev:worker   # 另开终端启动书源同步 worker
```

### 常用验证命令

```bash
pnpm typecheck
pnpm build
pnpm --filter @folio/source-engine test
pnpm --filter @folio/cli test
pnpm --filter @folio/web test
pnpm --filter @folio/server test
```

## CLI 使用（`@folio/cli`）

构建后可执行 `folio`（或通过 `node apps/cli/dist/cli.js` 运行）：

```bash
# 1. 配置服务端地址与 APP Key（写入 ~/.config/folio/config.json）
folio config set --url https://folio.aimo.plus --key flo_your_app_key
folio config show
folio whoami

# 2. 上传单本 TXT 或递归上传目录
folio upload ./novels/demo.txt --title "示例书名" --author "作者" --tags "玄幻,完本"
folio upload ./novels/ --on-duplicate replace --continue-on-error

# 3. 检索、下载与删除
folio list --q "关键字" --sort last_read_desc
folio download <bookId> -o ./downloads/
folio delete <bookId> --yes

# 4. 书源搜索与同步（支持 --watch 实时轮询进度）
folio source search "书名关键字"
folio source sync "https://example.com/book/123" --tags "连载" --watch
```

也支持通过环境变量 `FOLIO_URL` / `FOLIO_API_KEY` 或全局参数 `--url` / `--key` / `--json` 覆盖配置文件。

## 生产部署（`biz` + `/mnt/data/folio`）

生产镜像由 `.github/workflows/release.yml` 构建并推送到 `ghcr.io/ximing/folio-server:stable`（同时附带 commit SHA 标签）。

### 1. 在 `biz` 准备配置与数据目录

```bash
mkdir -p /mnt/data/folio
cp .env.production.example .env
# 填写 PG_*、JWT_SECRET、COOKIE_SECRET、ATTACHMENT_S3_*（bucket 为 folio-prod）等真实生产值
```

### 2. 拉取镜像、迁移并启动

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml run --rm migrate
docker compose -f docker-compose.prod.yml up -d
```

- `folio-server`：监听宿主机 `13018 -> 3026`，挂载 `/mnt/data/folio:/data/folio`，托管 API 与 Web 静态资源，健康检查 `GET /health`。
- `folio-worker`：挂载 `/mnt/data/folio:/data/folio`，显式清空 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`，确保国内书源直连抓取。

### 3. 入口 Nginx 反代

参考 [deploy/nginx/folio.aimo.plus.conf](deploy/nginx/folio.aimo.plus.conf) 部署至入口机 `/root/apps/nginx/sites/aimo.plus/folio.aimo.plus.conf`，并在入口机本地新建不入库的 `folio.aimo.plus.upstream` 定义 `upstream folio_app { server <origin-ip>:13018; }`。模板已配置 `client_max_body_size 110m;` 与 `proxy_buffering off;` 以支持最大 100MB TXT 上传。
