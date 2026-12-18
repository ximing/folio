# `@folio/mobile` — Android 阅读器指令

## 目录职责

- 承载 Folio 的 Android 移动端阅读器（Expo 54 + React Native 0.81 + Expo Router 6 + `@rabjs/react`，包名 `plus.aimo.folio`）。
- 通过 `@folio/api-client`（Bearer 模式）对接后端，支持邮箱密码、Keycloak OIDC 浏览器授权回调（`folio://auth/callback` + 一次性交换码）与 PAT (`flo_...`) 登录，内置双模式阅读器（上下滚动 / 左右分页）、整本 `byteOffset` 离线缓存与 `apk-updater` 应用内自更新。

## 目录规范

- `app/`：仅放置 Expo Router 路由入口与布局壳，不写业务逻辑与复杂样式。
- `src/features/<domain>/`：领域视图（`auth`、`shelf`、`detail`、`reader`、`discover`、`settings`、`reading`、`characters`）。
- 阅读统计从阅读器采集前台有效时长，经 `@folio/api-client` 的 `ReadingTracker` 写入 `/api/reading/*`。离线队列按 `clientEventId` 去重。人物关系从阅读器和书籍详情进入。查询带当前章节与段落；缓存只在 `cacheKey` 与该边界一致时显示。长按段落把原文记成卡片，关系在人物页手动连接。打开页面不会请求模型。
- 安装包运行时走这两个共享包的 `dist`。`dist` 尚未导出新增的阅读与人物接口时，真机包要等共享包重新构建后才能联调。单测用 Vitest 别名直接引用它们的源码，类型检查仍走包的 `types` 入口。
- `src/services/`：基于 `@rabjs/react` 的状态服务（`auth`、`shelf`、`book-detail`、`discover`、`offline`、`app-update`）。
- `src/theme/`：语义色与主题切换。所有原始色值只允许定义在 `src/theme/palette.ts`。
- `modules/apk-updater/`：本地 Expo 原生 APK 自更新模块（DownloadManager + SHA-256 + PackageInstaller）。

## 强制约定

1. **严禁硬编码颜色**：`pnpm --filter @folio/mobile lint:tokens` 会扫描 `app/` 与 `src/`（除 `src/theme/palette.ts`），不允许出现 `#hex` 或 `rgba(`。
2. **原生目录不提交**：`apps/mobile/android/` 与 `apps/mobile/ios/` 由 `expo prebuild --platform android --clean` 动态生成，已在 `.gitignore` 忽略。
3. **发布签名**：通过 `app.config.ts` 的 `withEnvReleaseSigning` 从 `RELEASE_STORE_FILE` 等环境变量注入；本地无签名环境变量时自动回退 debug keystore。
