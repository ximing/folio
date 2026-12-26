# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概览

Folio — 多用户私有小说书库、在线阅读器、CLI 上传与书源同步平台。pnpm monorepo，Node 22.19+ LTS，全 ESM（相对导入必须带 `.js` 后缀，tsconfig NodeNext 风格，新文件保持一致）。

### 子系统与包结构

- `apps/server` — Fastify 5 + Drizzle ORM + PostgreSQL 后端服务（默认端口 `3026`），含独立异步 `worker` 进程（`src/worker.ts`），生产环境同时托管 `apps/web/dist` 静态资源。
- `apps/web` — Vite + React 19 + React Router 7 书架与在线阅读器（开发端口 `5197`，代理 `/api` 与 `/health` 到 `:3026`）。
- `apps/cli` — `folio` CLI 工具（`commander`），支持 `folio config set`、`folio upload`、`folio list`、`folio download`、`folio delete`、`folio source search`、`folio source sync`。
- `apps/mobile` — Expo 54 + React Native 0.81 + Expo Router 6 Android 阅读器（`@folio/mobile`，包名 `plus.aimo.folio`），支持上下滚动/左右分页双模式阅读、整本离线缓存、OIDC/PAT/邮箱登录及 `apk-updater` 应用内自更新。
- `apps/harmony` — 原生 ArkTS、ArkUI 阅读器（`plus.aimo.folio`），适配手机、平板和折叠屏。独立 DevEco 工程，接口与 DTO 及 api-client 保持一致。测试和构建见 [鸿蒙开发说明](apps/harmony/README.md)。
- `packages/dto` — 跨端共享的 Zod Schema 与类型定义（`@folio/dto`，API 契约唯一来源）。
- `packages/api-client` — 跨端 HTTP 客户端（`@folio/api-client`，Bearer/Cookie 鉴权与 401 自动续期）。
- `packages/source-engine` — 书源规则解析与抓取引擎（`@folio/source-engine`），运行时只从 `DATA_DIR/sources/*.json` 加载部署者的私有规则。公开仓库与镜像禁止包含真实书源，测试使用虚构站点。
- `deploy/nginx/folio.aimo.plus.conf` — 入口 Nginx 反代配置模板（`client_max_body_size 110m;`、`proxy_buffering off;`）。

## 全局规则

Codex 的根指令在 `AGENTS.md`。改下面这些全局规则或常用命令时，两处一起改。

- **ESM 导入**：TypeScript 相对导入一律带 `.js` 后缀。
- **契约先行**：前后端与 CLI 共享类型均从 `@folio/dto` 导入；修改 API 先改 `packages/dto` 并重新构建。
- **数据库迁移**：改表结构必须走 `apps/server/src/db/schema.ts` → `migrate:generate` → `migrate`，禁止手改数据库。
- **正文和目录** 统一使用 `apps/server/src/storage/book-store.ts`。新版本写入独立 UUID 目录，按 `books.storage_driver` 和 `file_rel_path` 混合读取本地明文及 S3 Zstd 9 对象。旧书缺少本地目录时回退 `book_chapters`，新入库和替换不写章节行。S3 读缓存位于 `DATA_DIR/book-cache`。
- **存储配置** 正文使用 `BOOK_S3_*`，OSS 使用 virtual-hosted style。封面独立使用 `ATTACHMENT_S3_*`。禁止提交私有桶名和凭证。
- **测试隔离** 测试只加载 `apps/server/.env.test`，使用专用数据库、测试桶和 OIDC realm，绝不混用开发或生产凭证。
- **安全与隐私**：禁止把真实密钥、Token、`.env` 或入口源站 IP 提交进仓库；`.env.production.example` 只放 `change-me` 占位符，Nginx 源站 IP 写在入口机本地 `folio.aimo.plus.upstream`。

## 常用命令

```bash
pnpm install
./dev.sh                                         # 一键构建库、迁移并启动 server(:3026) + worker + web(:5197)

pnpm --filter @folio/dto build
pnpm --filter @folio/source-engine build
pnpm --filter @folio/api-client build
pnpm dev                                         # server :3026 + web :5197
pnpm dev:worker                                  # 书源同步 worker
pnpm typecheck                                   # 全仓库 tsc
pnpm build                                       # 全仓库构建

# 测试与移动端校验
pnpm --filter @folio/source-engine test
pnpm --filter @folio/api-client test
pnpm --filter @folio/cli test
pnpm --filter @folio/web test
pnpm --filter @folio/mobile test
pnpm --filter @folio/mobile lint:tokens
pnpm --filter @folio/server test

# 数据库迁移
pnpm --filter @folio/server migrate:generate
pnpm --filter @folio/server migrate
```

## 生产部署

- Docker 镜像由 `Dockerfile`（多阶段 `node:22-slim`，含 `argon2` 原生依赖、`drizzle` 与 `apps/web/dist`）构建，`.github/workflows/release.yml` 推送至 `ghcr.io/ximing/folio-server:stable`。
- 保留 `biz` 上 `/root/apps/folio` 现有 Compose 配置及宿主机挂载，server 与 worker 共享 `/data/folio`。server 暴露 `13019:3026`，worker 清空代理变量直连国内书源。
- 禁止在 `biz` 执行 `docker build`。等 GitHub Actions 发布后执行 `docker compose pull && docker compose run --rm migrate && docker compose up -d`，先验证 `local`，配置好 OSS 后再切换 `s3`。迁移、核验、清理及回滚按 [开发者文档](DEVELOPMENT.md#生产部署与迁移) 分阶段执行。
