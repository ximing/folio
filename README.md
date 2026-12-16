# Folio

多用户私有小说书库、在线阅读器、CLI 上传与书源同步平台（Node 22.15+ LTS / pnpm monorepo / 全 ESM）。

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

- **书本正文存储**：本地文件或 S3 压缩归档，正文和章节目录按用户与版本隔离。
- **封面与图片**：通过 S3 兼容对象存储管理（默认预留 `ATTACHMENT_S3_*`）。
- **书源同步**：`apps/server/src/worker.ts` 独立进程轮询任务队列并调用 `@folio/source-engine` 抓取章节；自定义书源 JSON 放在 `DATA_DIR/sources/`。

## 阅读与界面

Web 针对桌面设计，侧栏可切换书架、最近阅读、缺章书籍、找书与导入、任务队列和巡航与存储。书架可切换封面与列表视图，点击封面直接阅读，点击书名进入详情。阅读时可切换纸白、暖纸与夜读、调整字号、行距及版心宽度，使用专注模式收起工具栏。

Android 使用底部导航，支持上下滚动和左右分页阅读。两端使用相同的书封配色、山水插画与章内进度算法。Web 通用表单控件见 `apps/web/src/components/controls.tsx`，App 基础控件见 `apps/mobile/src/components/`。输入、键盘、文件选择与辅助功能保留平台能力。

## 本地开发

### 环境准备

- Node.js 22.15+（22 LTS）或 23.8+，服务端依赖内置 Zstandard API
- pnpm `10.22.0`
- 外部依赖：PostgreSQL（测试环境已配置 `apps/server/.env.test`，对应测试库 `folio_test`、专用 S3 测试桶 与测试 OIDC realm `aimo-plus-test`）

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

## 正文和目录存储

`BOOK_STORAGE_DRIVER` 控制新入库和替换时的写入位置，默认 `local`。读取始终按每本书的 `books.storage_driver` 和 `file_rel_path` 选择后端，支持本地与 OSS 书籍共存。正文按 UTF-8 字节偏移切片，目录采用版本化 JSON。每次写入使用独立 UUID 版本目录，两个文件就绪后在数据库事务内切换版本。Worker 定期处理 `book_blob_cleanup` 中到期的旧版本和未发布上传，失败会重试。

| 位置 | 内容 |
| --- | --- |
| `DATA_DIR/books/<userId>/<bookId>/<revision>/` | 本地明文 `book.txt` 和 `chapters.json` |
| OSS `books/<userId>/<bookId>/<revision>/` | 独立 Zstd 9 对象 `book.txt.zst` 和 `chapters.json.zst` |
| `DATA_DIR/book-cache/<userId>/<bookId>/<revision>/` | OSS 按需解压后的本地文件，支持单独读取目录 |
| 旧版 `DATA_DIR/books/<userId>/<bookId>/book.txt` | 未迁移老书仍可读取，目录文件缺失时从 `book_chapters` 读取 |

新入库和更新不再写入章节行。同步入 OSS 时不预热正文，首次读取时才解压缓存。进程内合并同一版本的并发下载并保留最近 200 本书的目录。正文缓存、同步断点 `sync-cache/`、本地书籍都使用数据卷，清理时请区分用途。

### 独立配置与容量保护

- 封面继续使用 `ATTACHMENT_S3_*`。正文单独设置 `BOOK_S3_ENDPOINT`、`BOOK_S3_REGION`、`BOOK_S3_BUCKET`、`BOOK_S3_ACCESS_KEY_ID` 和 `BOOK_S3_SECRET_ACCESS_KEY`，真实值仅保存在部署机的 `.env`。为私有桶的 `books/` 前缀配置上传、读取、HEAD 和删除所需权限。
- [阿里云 OSS 的 AWS SDK 接入说明](https://help.aliyun.com/zh/oss/developer-reference/use-aws-sdks-to-access-oss)适用于这里的 S3 接口。北京示例为 `https://s3.oss-cn-beijing.aliyuncs.com`、`cn-beijing`。保持 `BOOK_S3_FORCE_PATH_STYLE=false`，使用 virtual-hosted style。正文客户端的请求和响应校验和策略均为 `WHEN_REQUIRED`。
- 容量配置按 1 GiB = 1024³ 字节计算。`BOOK_CACHE_MAX_GB` 默认 30，范围 1–500。超过上限后后台按最近使用时间淘汰到上限的 85%，正在使用的文件可暂时占用额外空间。
- `CATALOG_MAX_STORAGE_GB` 留空表示关闭预算限制。设置正数后，统计全站当前 S3 版本的两个压缩对象之和，缺少有效大小时回退到正文原始字节数。该估算不含旧版本、待清理对象、封面或流量费用。另有 `SYNC_DISK_MIN_FREE_GB`（默认 15）保护本地数据卷。任一条件触发时暂停自动入队，已排队和运行中的任务仍会继续，手动同步也可继续。条件解除后自动恢复。
- `GET /api/sources/catalog/summary` 返回全局预算上限 `storageLimitBytes`、预算暂停状态 `storageBudgetPaused` 和磁盘暂停状态 `diskSafetyPaused`。`storageUsedBytes` 仅统计当前用户的 OSS 用量，`libraryLogicalBytes` 统计当前用户全部书籍的未压缩正文大小。

## 连载追更

书籍详情页的「追更同步」可随时手动触发。自动检查由 worker 负责，部署机可在环境配置中开启 `SYNC_AUTO_REFRESH_ENABLED=true`。默认关闭。开启后每分钟调度一轮（`SYNC_AUTO_REFRESH_INTERVAL_MS=60000`），每轮最多 4 本（`SYNC_AUTO_REFRESH_BATCH_SIZE=4`），复用书源分组限流、熔断和同步任务队列。首次追更检查优先于排队中的批量入库，每个限流组最多一个自动检查任务。重试按入队时间排序。

- 对有来源的连载，7 天内阅读的书每 2 小时检查一次，普通连载每 12 小时，超过 30 天未更新且近期没有阅读的书每 3 天，状态未知的书每 7 天。已完结书不定时检查，缺章书使用补抓流程。
- 同一书源的完整书先检查目录。标题序列一致时跳过正文。旧目录是新目录的完整前缀时只抓新增章节，复用原文字节并重新生成整本归档。正文与索引作为同一个新版本发布。同步读取绕过阅读缓存，新增章节会触发整本重新压缩和上传。书籍 ID 和既有章节下标保持不变。
- 目录缩短、重排或旧标题变化时保留原书。只对比目录无法识别标题不变的历史正文修订。新增章节下载失败时保留已发布版本，后续重试。

## 智能补章与存储概览

在 Web 侧栏「巡航与存储」查看当前账号的 OSS 归档大小、对应原文大小和节省比例。全站预算、热缓存上限和本地磁盘余量单独列出。归档大小只计算当前版本的正文和目录，和云厂商账单可能有差异。点击「查看缺章书籍」筛选书库，进入详情页可手动补章。任务列表区分追更、补章和整书同步。

- 自动补章默认关闭。设置 `SYNC_AUTO_REPAIR_ENABLED=true` 后，worker 与追更共用调度周期、每轮名额、书源分组和磁盘、预算保护。缺章书（包括已完结书）每次自动入队至少间隔 6 小时，每本每轮最多检查 30 个缺口，优先检查等待最久的记录。仍有缺章的书暂缓常规追更。
- 先重试原书源的暂时性失败，永久缺失直接查备用版本。优先使用当前账号已关联的书源与目录，必要时会向已启用且支持搜索的其他书源发送书名。每轮最多查 5 个候选目录。备用版本须匹配书名、作者、唯一的带编号章名及可用的相邻章名。无法确认的章节保留缺章标记，无法保证所有缺口都有可用版本。
- 只下载缺失章节。成功时按原位置插入，保留已有章节字节并调整阅读位置，生成新的整本归档，核验后切换版本。没有补到章节时不改正文。任务显示本次补回数量与剩余缺章数。

## 从旧版 gzip 归档升级

先确保所有写入进程已切到下述过渡版本，统一写入 Zstd。迁移期间使用过渡镜像 `ghcr.io/ximing/folio-server:9a6455c`，保留数据库备份。独立转换脚本逐本回源，校验原文 SHA-256 和目录，写入全新版本并回读验证，再通过版本条件切换指针。转换不会改变正文、章节偏移和阅读进度。并发更新冲突可重跑，完成的书不会重复转换。

```bash
docker compose exec -T server node apps/server/dist/scripts/convert-gzip-to-zstd.js --dry-run --limit 10
docker compose exec -T server node apps/server/dist/scripts/convert-gzip-to-zstd.js --limit 10
docker compose exec -T server node apps/server/dist/scripts/convert-gzip-to-zstd.js --concurrency 4
docker compose exec -T server node apps/server/dist/scripts/convert-gzip-to-zstd.js --verify
```

只有全部 S3 书籍通过验证后才能部署仅支持 Zstd 的服务。旧版归档由清理队列延迟回收，验证及转换会产生 OSS 请求和回源流量。回滚应使用支持迁移期间两种编码的过渡镜像，避免旧镜像无法读取新对象。

## 生产部署与迁移

### 1. 先以 local 模式上线

在 `main` 的 [release.yml](.github/workflows/release.yml) 成功发布 `ghcr.io/ximing/folio-server:stable` 后操作。禁止在 `biz` 执行 `docker build`。升级前备份数据库和数据卷，并记录旧镜像 SHA。

在 `biz` 的 `/root/apps/folio` 中保留现有 Compose 文件、`.env` 和宿主机挂载路径。首次部署可参考 `docker-compose.prod.yml` 和 `.env.production.example`，确保 server 与 worker 共享同一持久化目录并挂载到 `/data/folio`。以下命令按部署机已有的 `docker-compose.yml` 执行。

```bash
cd /root/apps/folio
# 在 .env 中保持 BOOK_STORAGE_DRIVER=local
docker compose pull && docker compose run --rm migrate && docker compose up -d
docker compose ps
curl -fsS http://127.0.0.1:13019/health
```

验证旧书目录和章节、新书上传、搜索、下载、删除、书源同步。检查新书有目录文件且没有 `book_chapters` 行。健康检查只确认服务可用。

### 2. 配置 OSS 后再切换和迁移

先在部署机补齐独立的 `BOOK_S3_*`，再将 `BOOK_STORAGE_DRIVER` 设为 `s3` 并执行 `docker compose up -d`，确认 server 与 worker 均加载新配置。用测试书验证上传、冷读、搜索、下载和删除，再分批迁移。以下脚本从 server 容器运行，以便复用同一套配置和数据卷。

```bash
# 只检查本地文件、SHA-256 和目录。此步骤也可在 local 上线后执行
docker compose exec -T server node apps/server/dist/scripts/migrate-books-to-oss.js --dry-run

# 小批量试迁移，核对读回结果后再迁移剩余书籍
docker compose exec -T server node apps/server/dist/scripts/migrate-books-to-oss.js --limit 10 --concurrency 2
docker compose exec -T server node apps/server/dist/scripts/migrate-books-to-oss.js

# 只校验 S3 版本，直接从 OSS 读取正文和目录
docker compose exec -T server node apps/server/dist/scripts/migrate-books-to-oss.js --verify
```

默认并发 4，`--concurrency` 允许 1–32，`--limit N` 限制本轮处理本数。每本书上传后检查两个 HEAD 长度、回读正文 SHA-256 并比对章节目录，随后核对数据库版本、更新书籍记录并删除该书的旧章节行。版本冲突或校验失败会使命令非零退出，已成功切换的书籍在重跑迁移时自动跳过。

### 3. 核验后按需清理

默认保留本地原件。确认备份可用、迁移结果正确后再选择清理步骤。全量复核会重新下载对象，请预留流量和时间。

| 参数 | 作用 |
| --- | --- |
| `--delete-local` | 随本轮迁移，在每本书事务提交成功后删除该书本地原件 |
| `--cleanup-local` | 单独运行，重新校验已迁移书的当前 S3 版本后删除保留原件，支持断点重跑 |
| `--truncate-pg-chapters` | 先迁移剩余本地书，再全量校验 S3。短暂锁定书籍表，确认无本地书且版本快照未变后执行 `TRUNCATE TABLE book_chapters`，保留表结构 |

`--dry-run`、`--verify` 和 `--cleanup-local` 互斥，均不能搭配 `--delete-local` 或 `--truncate-pg-chapters`。清空章节表时禁止设置 `--limit`。若复核期间仍有新书入库或内容替换，暂停写入后重试清表。

### 4. 回滚

仅当配置和全部书籍均为 `local` 时，才可退回依赖 PG 章节行的旧镜像。先停写，使用当前版本的镜像回填目录，确认成功后再切换到旧镜像 SHA。

```bash
docker compose stop worker server
docker compose run --rm --no-deps server node apps/server/dist/scripts/restore-pg-chapters.js --dry-run
docker compose run --rm --no-deps server node apps/server/dist/scripts/restore-pg-chapters.js
# 在 .env 中将 FOLIO_IMAGE_TAG 指向已记录的旧镜像 SHA
docker compose pull && docker compose up -d
```

已有 S3 书籍时，请保留支持混合读取的镜像和 `BOOK_S3_*` 配置。改回 `local` 只会改变后续写入位置。若必须还原整套旧系统，需使用一致的迁移前数据库和数据卷备份，并先处理备份后的增量数据。

### 5. 入口 Nginx 反代

参考 [deploy/nginx/folio.aimo.plus.conf](deploy/nginx/folio.aimo.plus.conf) 部署至入口机 `/root/apps/nginx/sites/aimo.plus/folio.aimo.plus.conf`，并在入口机本地新建不入库的 `folio.aimo.plus.upstream` 定义 `upstream folio_app { server <origin-ip>:13019; }`。模板已配置 `client_max_body_size 110m;` 与 `proxy_buffering off;` 以支持最大 100MB TXT 上传。
