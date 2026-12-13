# 项目指令（Codex / AGENTS）

## 项目概览

Folio 是多用户私有小说书库、在线阅读器、CLI 上传与书源同步平台。pnpm monorepo，Node 22+，全 ESM（TypeScript 相对导入必须带 `.js` 后缀）。

- `apps/server` — Fastify 5、Drizzle ORM、PostgreSQL（端口 `3026`），含独立异步 `worker` 进程（`src/worker.ts`），生产环境同时托管 `apps/web/dist`。
- `apps/web` — Vite、React 19、React Router 7（开发端口 `5197`，代理 `/api` 与 `/health` 到 `:3026`）。
- `apps/cli` — `folio` CLI（`commander`），支持上传 TXT、管理书库与触发/监听书源同步。
- `apps/mobile` — Expo 54 + React Native 0.81 + Expo Router 6 Android 阅读器（`@folio/mobile`，包名 `plus.aimo.folio`），支持双模式阅读（上下滚动/左右分页）、整本离线缓存、OIDC/PAT/邮箱登录与 `apk-updater` 应用内自更新。
- `packages/dto` — 跨端 Zod 契约与类型（`@folio/dto`）。
- `packages/api-client` — 跨端 HTTP 客户端（`@folio/api-client`，支持 Bearer/Cookie、401 自动 refresh 去重与全量业务接口）。
- `packages/source-engine` — 书源规则解析与抓取引擎（`@folio/source-engine`），内置 `sources/builtin.json`。

Claude 的同文根指令在 `CLAUDE.md`。改全局规则、命令或子系统名单时，两处一起改。

## 全局规则

- **ESM 导入**：TypeScript 相对导入一律带 `.js` 后缀。
- **契约先行**：前后端与 CLI 共享类型均从 `@folio/dto` 导入；修改 API 先改 `packages/dto` 并重新构建。
- **数据库迁移**：改表结构必须走 `apps/server/src/db/schema.ts` → `pnpm --filter @folio/server migrate:generate` → `pnpm --filter @folio/server migrate`，禁止手改数据库。
- **数据与存储边界**：书本 TXT 存在 `DATA_DIR/books/<userId>/<bookId>/book.txt`（原子写与路径安全校验），封面走 S3（`ATTACHMENT_S3_*`）。
- **测试隔离**：测试只加载 `apps/server/.env.test`（`folio_test` + `folio-test` + `aimo-plus-test`），绝不混用开发或生产环境凭证。
- **秘密边界**：禁止把真实密码、Token、`.env` 或入口源站 IP 提交进仓库；`.env.production.example` 只保留 `change-me` 占位符，Nginx 源站 IP 只写在入口机本地 `folio.aimo.plus.upstream`。

## 常用命令

- `./dev.sh`：构建 `@folio/dto` 与 `@folio/source-engine`、跑迁移并启动 server `:3026` + worker + web `:5197`（`./dev.sh stop` 停止残留进程）。
- `pnpm typecheck`：全仓库 TypeScript 类型检查。
- `pnpm build`：全仓库构建。
- `pnpm --filter @folio/source-engine test`、`pnpm --filter @folio/api-client test`、`pnpm --filter @folio/cli test`、`pnpm --filter @folio/web test`、`pnpm --filter @folio/mobile test`、`pnpm --filter @folio/server test`。
- `pnpm --filter @folio/mobile lint:tokens`：检查移动端 `src/`（除 `palette.ts`）与 `app/` 无硬编码颜色。
- `pnpm --filter @folio/mobile exec expo prebuild --platform android --clean`：生成 Android 原生工程。
- `pnpm --filter @folio/server migrate:generate` / `pnpm --filter @folio/server migrate`。

## 部署与运维约定

- **生产镜像**：`Dockerfile` 为多阶段 `node:22-slim` 构建，包含 `argon2` 原生模块、`packages/source-engine/sources/builtin.json`、`apps/server/drizzle` 与 `apps/web/dist`，由 `.github/workflows/release.yml` 推送至 `ghcr.io/ximing/folio-server:stable`。
- **生产编排**：`docker-compose.prod.yml` 在 `biz` 主机运行 `migrate`、`server`（`13019:3026`）与 `worker`（清空代理直连国内书源），持久化挂载 `/mnt/data/folio:/data/folio`。
- **入口反代**：`deploy/nginx/folio.aimo.plus.conf` 对齐 `home-server-deploy` 规范，启用 `client_max_body_size 110m;` 与 `proxy_buffering off;`。
