# Folio 开发者指南

[返回产品介绍与使用指南](README.md) · [本地开发](#本地开发) · [Android 开发与发布](#android-开发与发布) · [命令行工具](#命令行工具) · [自行配置书源](#自行配置书源) · [正文和目录存储](#正文和目录存储) · [生产部署与迁移](#生产部署与迁移)

## 架构概览

Folio 使用 pnpm 管理 TypeScript monorepo。服务端提供 REST API，生产环境同时托管 Web 静态资源。书源同步由独立 worker 执行。

| 目录 | 职责 |
| --- | --- |
| [apps/server](apps/server) | Fastify 5、Drizzle ORM、PostgreSQL，提供 API 和独立 [worker](apps/server/src/worker.ts) |
| [apps/web](apps/web) | Vite、React 19、React Router 7，提供桌面书架和阅读器 |
| [apps/mobile](apps/mobile) | Expo 54、React Native 0.81、Expo Router 6，提供 Android 阅读器和整本离线缓存 |
| [apps/harmony](apps/harmony/README.md) | ArkTS、ArkUI 原生鸿蒙阅读器，支持手机、平板和折叠屏 |
| [apps/cli](apps/cli) | 上传 TXT、管理书库、搜索书源和跟踪同步任务 |
| [packages/dto](packages/dto) | 各端共享的 Zod 校验规则和 TypeScript 类型 |
| [packages/api-client](packages/api-client) | HTTP 客户端、身份认证和令牌刷新 |
| [packages/source-engine](packages/source-engine) | 书源规则解析与抓取，仅读取部署者放在 `DATA_DIR/sources/` 的 JSON |

Web 和 Android 共用书封配色、山水插画与章内进度算法。开发界面时优先复用 [Web 控件](apps/web/src/components/controls.tsx) 和 [App 组件](apps/mobile/src/components)，移动端颜色统一在 [palette.ts](apps/mobile/src/theme/palette.ts) 中维护。

## 本地开发

### 安装与启动

准备 Node.js 22.19+（22 LTS）或 23.8+、pnpm 10.22.0 和一个独立的 PostgreSQL 开发库。正文压缩依赖 Node.js 内置的 Zstandard API。

在仓库根目录安装依赖。首次配置可复制[环境变量模板](.env.production.example)，已有本地配置时跳过复制。

```bash
pnpm install --frozen-lockfile
cp -n .env.production.example apps/server/.env
```

编辑 `apps/server/.env`，启动前检查以下设置。

- 设置 `NODE_ENV=development`、`WEB_ORIGIN=http://localhost:5197`，将 `DATA_DIR` 指向本机可写的独立目录。
- 将 `PG_*` 指向开发库。为 `JWT_SECRET` 和 `COOKIE_SECRET` 分别生成至少 32 个字符的随机值。
- 保持 `BOOK_STORAGE_DRIVER=local` 即可本地读写正文。调试封面上传时另配 `ATTACHMENT_S3_*`。不要提交环境文件、密钥或私有桶名。

运行 `./dev.sh` 构建共享包、执行数据库迁移并启动服务。打开 [Web 开发站点](http://localhost:5197)，或检查 [API 健康状态](http://localhost:3026/health)。使用 `./dev.sh stop` 停止服务。

需要分别调试时，可以手动启动。

```bash
pnpm --filter @folio/dto build
pnpm --filter @folio/source-engine build
pnpm --filter @folio/api-client build
pnpm --filter @folio/server migrate
pnpm dev          # server 和 web
pnpm dev:worker   # 另开终端启动书源同步 worker
```

### 修改与验证

- TypeScript 相对导入须带 `.js` 后缀。修改接口先更新 `@folio/dto`。共享包变更后，先按上面的顺序构建 DTO 和书源引擎，再测试应用。
- 修改 [schema.ts](apps/server/src/db/schema.ts) 后运行 `pnpm --filter @folio/server migrate:generate`，检查生成的 SQL，再运行 `pnpm --filter @folio/server migrate`。保留 Drizzle 自动生成的迁移日志。测试在单事务内切换 `search_path`，SQL 中避免使用 `public.` 表前缀和 `CREATE INDEX CONCURRENTLY`。
- 服务端测试只读取 `apps/server/.env.test` 作为环境文件。运行全量测试前单独准备测试数据库、测试桶和测试 OIDC 环境，避免使用开发或生产凭证。

```bash
pnpm build && pnpm typecheck && pnpm test
pnpm --filter @folio/mobile lint:tokens
```

可用 `pnpm --filter @folio/web test` 单独测试一个包。GitHub 上的 [CI](.github/workflows/ci.yml) 会执行类型检查、移动端配色检查、各客户端和书源引擎的单元测试及全仓构建。服务端集成测试需在配好测试环境后另行运行。

## 暂停注册

自托管实例默认允许注册。首次使用时先建立账号。若要通过统一账号登录，请先确认它已绑定到当前书库。将服务端环境变量 `REGISTRATION_ENABLED` 设为 `false` 并重建服务端容器，即可关闭邮箱注册及统一登录自动建号。恢复为 `true` 并重建容器可重新开放。

关闭后，统一登录只认已有的签发方和用户标识绑定，不会按同名邮箱自动关联。未授权的统一账号会收到无权限提示。原有本地密码、有效会话和个人访问令牌仍可使用。已登录的用户仍可在设置中主动绑定自己的统一账号。此开关保留全部已有账号，不会删除用户或修改统一登录平台的注册策略。

## Android 开发与发布

准备 JDK 17、Android SDK 和已连接的设备或模拟器。在仓库根目录执行以下命令。

```bash
pnpm --filter @folio/dto build
pnpm --filter @folio/api-client build
pnpm --filter @folio/mobile android
```

登录页可切换服务器地址。真机调试时填写设备能访问的服务地址。`pnpm build` 对移动端执行类型检查，生成 APK 使用 [Android 发布工作流](.github/workflows/android-release.yml)。

发布 Android 版本的 GitHub Release 会触发正式构建。鸿蒙专用的 `harmony-v` 标签跳过 APK 构建。工作流生成 `arm64-v8a` 安装包 `folio-release.apk` 和校验文件 `SHA256SUMS.txt`。正式签名材料仅通过受保护的环境配置提供。覆盖升级需要与已安装版本使用同一签名。

## 鸿蒙原生客户端

DevEco Studio 工程位于 [apps/harmony](apps/harmony/README.md)，独立于 pnpm 和 Android 构建。可在仓库根运行 `bash apps/harmony/scripts/build.sh` 构建未签名 HAP，用 `node --test apps/harmony/tests/*.test.mjs` 检查数据层、窗口布局、分页、翻译和离线词典。GitHub CI 运行鸿蒙主机测试。[鸿蒙发布工作流](.github/workflows/harmony-release.yml) 在发布常规 Release 时自动追加 HAP、含 APP 的 ZIP 和独立的 SHA-256 文件。单独发布鸿蒙版用 `harmony-v<版本号>`，选为预发布并保留 Android Latest 下载入口。当前鸿蒙产物未签名，只作构建验证。手动补传、版本规则和本地打包见[鸿蒙发布说明](apps/harmony/README.md#github-release)。

整本下载沿用鉴权接口 `GET /api/books/:id/download`。服务端支持单段 `Range: bytes=…`，以书籍内容摘要作为强 ETag。匹配的区间返回 206 和 `Content-Range`，超出文件范围返回 416。`If-Range` 失配或请求多个区间时返回完整的 200，旧客户端仍可整本下载。反代需透传 Range、If-Range 和响应头，避免改写正文字节。部署此变更无需新增配置或数据库迁移。鸿蒙客户端恢复时校验内容摘要，旧服务端忽略区间时可重新整本下载。

可在仓库根运行 `apps/server/node_modules/.bin/vitest run apps/server/src/books/download-*.test.ts` 单独检查范围解析及真实文件流。用例通过 Fastify 注入请求并模拟鉴权和书籍查询。完整服务端集成测试仍依赖专用测试环境。

## 命令行工具

在网页版「个人设置」的「APP Key」中创建访问令牌，创建时只展示一次。建议通过环境变量 `FOLIO_URL` 和 `FOLIO_API_KEY` 提供服务地址和令牌，避免在命令历史中留下密钥。

```bash
pnpm --filter @folio/dto build
pnpm --filter @folio/cli build
node apps/cli/dist/cli.js whoami

# 上传单本 TXT 或递归上传目录
node apps/cli/dist/cli.js upload ./novels/demo.txt --title "示例书名" --author "作者" --tags "玄幻,完本"
node apps/cli/dist/cli.js upload ./novels/ --continue-on-error

# 检索并下载。将 BOOK_ID 设为列表中返回的书籍 ID
node apps/cli/dist/cli.js list --q "关键字" --sort last_read_desc
node apps/cli/dist/cli.js download "$BOOK_ID" -o ./downloads/

# 搜索和同步书源，--watch 会轮询任务进度
node apps/cli/dist/cli.js source search "书名关键字"
node apps/cli/dist/cli.js source sync "https://example.com/book/123" --tags "连载" --watch
```

在仓库根目录运行 `node apps/cli/dist/cli.js --help` 查看所有子命令。将 CLI 安装到 PATH 后，可用 `folio` 代替 `node apps/cli/dist/cli.js`。若需持久化配置，`folio config set --url "$FOLIO_URL" --key "$FOLIO_API_KEY"` 会写入 `~/.config/folio/config.json`，用 `folio config show` 查看。全局参数支持 `--url`、`--key` 和 `--json`。

批量上传时加 `--on-duplicate replace` 会替换重复书籍。确认目标无误后，可用 `folio delete "$BOOK_ID" --yes` 删除指定书籍。

## 按账号配置阅读翻译

服务端通过 agent-foundation 的 `@soiljs/models` 调用模型。自建时用 `openssl rand -hex 32` 生成独立的 `TRANSLATION_ENCRYPTION_KEY`，只写入服务端私有环境配置。多实例需共用同一密钥，与数据库分开妥善备份。未配置时仍可阅读原文。密钥丢失后已有配置无法解密，需由读者重新填写。

- `GET /api/me/translation` 返回当前用户配置或 `null`，密钥只返回是否已设置。`PUT` 保存，`DELETE` 清除。`POST /api/me/translation/test` 试译固定示例句，不保存草稿。
- 配置包括 `providerId`、`model`、`apiKey`、`sourceLanguage`、`targetLanguage` 和可选的 `parameters`。自定义 OpenAI 兼容服务还需填写公网 HTTPS `baseUrl`。更换服务商或地址须重新提供密钥。可用参数见 [DTO](packages/dto/src/translation.ts)。
- 服务端用 AES-256-GCM 加密整份配置，绑定用户 ID 后存入 `user_translation_settings`。请求模型时由服务器解密。请勿记录请求正文、完整配置、模型返回原文或鉴权头。
- `POST /api/books/:id/chapters/:index/translate` 校验书籍归属、起始片段和原文。两端按 TXT 换行分段，跳过重复章名和空行，每批最多 24 个片段、1800 个 UTF-16 码元。超长段落分片翻译后拼回。服务端按原文片段的 SHA-256 复用已持久化的译文。每次只提交当前章缺失的译文，首批以可见范围为限，之后按阅读方向补齐到本章结尾。
- `GET /api/books/:id/translation` 和 `PUT` 读取、保存本书的模式及语言，未设置时使用原文。`POST /api/books/:id/chapters/:index/translations` 校验原文指纹后返回本章按段落对齐的译文，未完成的段落为 `null`。这个接口不会请求模型。
- `book_translation_preferences` 只保存每用户每书一条偏好和归档信息。译文与文件清单使用 Zstd 9 压缩，首次创建时沿用书籍的存储驱动，路径为 `books/<userId>/<bookId>/translations/<cacheVersion>/`。保留正文对象之外的这个目录及对应元数据，避免从备份恢复时丢失译文。旧版本只在内存中保存的译文无法回填。
- 译文按章节序号、翻译方向、模型服务、模型名、参数及提示词版本区分。单独更换 API 密钥不影响已有译文。修改模型提示词时同步更新 `profile()` 中的版本。`DELETE /api/books/:id/translations` 使整本书的旧译文失效，切回原文，并通过清理队列回收文件。模型密钥与译文分开管理。
- 阅读进度保留 `scrollRatio`，同时支持原文段落序号 `paragraphIndex` 和段内 UTF-16 偏移 `paragraphOffset`。老客户端只提交比例时会清除旧段落位置。
- 使用 `pnpm --filter @folio/server exec vitest run src/translation` 验证模拟模型和账号隔离。集成测试需要独立 PostgreSQL 测试库。

## 阅读统计与人物关系

统计只累计客户端上报的前台有效阅读，不从 `reading_progress` 回填历史。人物卡片和关系由读者自己划线记下，服务端不调用模型。查看时只返回不超过当前查看位置的划线和关系。

- `POST /api/reading/sessions` 接收 `{ sessions }`，最多 50 条。返回 `{ acceptedIds, rejectedIds, retryableIds }`。同一用户的 `dedupKey` 冲突视为已接受，不重复累加。别人的书、无法切分、墙钟超过 4 小时或早于 120 天的记录进入 `rejectedIds`。结束时间超前超过 5 分钟的进入 `retryableIds`，留在离线队列里稍后重试。
- `GET /api/reading/summary?timeZone=` 返回今天、本月、本年和累计的有效秒数、阅读天数、书籍数。没有记录时这些数是 0。
- `GET /api/reading/calendar?year=&month=&timeZone=` 只返回有阅读秒数的日期，不补造未上报的日子。
- `GET /api/reading/days/:date?timeZone=` 返回这一天各书的秒数。没有记录时 `books` 为空数组，不返回 404。
- `GET /api/reading/years/:year?timeZone=` 固定返回 12 个月。书籍按有效秒数排序，响应里最多 40 本；总秒数仍按全年全部书籍合计。
- `GET /api/books/:id/characters?chapterIndex=&paragraphIndex=` 读取已保存的人物卡片和关系，不调用模型。
- `POST /api/books/:id/characters` 新建卡片。正文是 `{ name, note?, aliases?, chapterIndex, paragraphIndex, excerpt }`。划线必须是该段原文的连续子串，1 到 200 字。
- `PATCH /api/books/:id/characters/:cardId` 修改名字、别名或笔记。`DELETE` 同一路径删除卡片。
- `POST /api/books/:id/characters/:cardId/excerpts` 把另一处划线追加到已有卡片。删掉最后一条划线时，卡片一起删除。
- `POST /api/books/:id/characters/relations` 在两张当前可见的卡片之间记下关系，位置取查询里的查看边界。`DELETE /api/books/:id/characters/relations/:linkId` 删除这条关系。关系路径注册在 `/:cardId` 之前。

`@folio/api-client` 的 `createFolioClient` 对应方法是 `submitReadingSessions`、`getReadingSummary`、`getReadingCalendar`、`getReadingDay`、`getReadingYear`、`getCharacterGraph`、`createCharacterCard`、`updateCharacterCard`、`deleteCharacterCard`、`addCharacterExcerpt`、`deleteCharacterExcerpt`、`createCharacterLink`、`deleteCharacterLink`。Android 已使用这个客户端。Web 的 cookie 客户端在 `apps/web/src/lib/api.ts`，按上面的路径自行对接。

`ReadingTracker` 和 `browserTimeZone` 从 `@folio/api-client` 导出。时钟提供 `now`、`timeZone` 和 `newId`。阅读器在滚动或翻页时调用 `note(bookId, chapterIndex, paragraphIndex)`，不要用定时器调用 `note`。定时器只调用 `tick`，用来切断超过 45 秒没有活动的片段。页面隐藏或进入后台时调用 `setForeground(false)`，再用 `take(true)` 取出已结束片段。换书、换章或换时区会切断当前片段；只移动段落不会。跨本地午夜，以及有效时间每满 60 秒，都会结束当前片段并用新的 `clientEventId` 继续。不足 1 秒的片段丢弃。

离线队列用 `mergeReadingQueue` 合并。上传成功后用 `acknowledgeReadingQueue` 去掉 `acceptedIds` 和 `rejectedIds`，保留可重试的条目，并沿用原来的 `clientEventId`。面板状态用 `panelStatus`。人物图缓存只有 `cachedGraphMatches` 为真，也就是 `cacheKey` 完全相同，才能显示。不要拿更晚位置的缓存展示更早的回看。Web 与 Android 用本机保存的阅读位置重新计算上界；进度往回移动后，整章缓存的 `cacheKey` 不再匹配，离线时整份隐藏。统计面板在账号切换时先清空上一账号的数字，再读取当前账号。

`localDate` 按该条记录上报时的 `timeZone` 写入，之后不按查询时区重分桶。查询参数里的 `timeZone` 只用来计算“今天”、当前月和当前年，并原样出现在响应里。因此一条按 `Asia/Shanghai` 落在 12 月 18 日的记录，即使用 `UTC` 打开日历，日期仍然是 `2026-12-18`。

打开人物图之前先保存阅读进度。没有进度时 `blocked` 为 `nothing_read`，`view` 为 `null`，`cacheKey` 为 `<bookId>:unread`，写入返回 400 `CHARACTER_NOTHING_READ`。查看更早章节时，该章视为整章已读，段落上界是 `2147483647`。查看当前章时，段落不超过已保存的 `paragraphIndex`（没有段落位置时按 0）。`atProgress` 只在查看的章节和段落都等于保存进度时为真。回看响应里的 `chapters` 只包含到查看章为止的标题，不包含后文的章名。`progress` 仍返回读者自己的进度序号，供界面回到当前位置，不能据此列出后文章名。

划线位置晚于已保存进度时返回 400 `CHARACTER_NOT_READ`。划线不是该段原文的连续子串，或超过 200 字，返回 400 `CHARACTER_EXCERPT_INVALID`。名字为空、只有标点或超过 40 字时返回 400 `CHARACTER_NAME_INVALID`。关系两端相同、标签不合法，或有一端在当前查看位置还不可见，返回 400 `CHARACTER_LINK_INVALID`。卡片不存在返回 404 `CHARACTER_CARD_NOT_FOUND`。别人的书返回 404。同一张卡片上相同位置的同一句划线再记一次，视为已记下。相同两端、标签和位置的关系也一样。

一张卡片只有至少一条不超过查看上界的划线时才出现。别名和笔记跟着卡片走，由读者自己写。关系只在它记下时的位置不超过上界，并且两端卡片都可见时出现。`同一人` 只是读者写下的关系标签，不会把两张卡片合并。迁移 `0011_character_cards` 会丢掉以前由模型整理的旧表。

Web 入口是侧栏 `/reading`，人物页是 `/books/:id/people`。阅读器里划选同一段原文后弹出卡片。Android 入口是 `app/reading/index.tsx` 与 `app/characters/[bookId].tsx`。不要新增 `app/book/[id]/characters.tsx`，因为 `app/book/[id].tsx` 已经是文件。Android 长按段落，在表单里把原文收成这一段里的连续子串。两端都把划线位置限制在已读进度内；划在更早的句子上时不把进度往回退。两端共用这里的接口和数据。布局、主题、空态、错误、加载和离线提示由各自客户端实现。Android 使用主题色，不要写死颜色。

使用 `pnpm --filter @folio/api-client test` 与 `pnpm --filter @folio/server exec vitest run src/reading src/characters src/translation/model.test.ts` 验证切分、隔离和防剧透。数据库集成测试只走独立的本地测试库。

## 英文点词与发音

[词库目录](packages/api-client/dictionary) 包含从 [ECDICT 固定版本](https://github.com/skywind3000/ECDICT/tree/39cfb9672c0906b63569e0453c2e6abfb9ab182a) 提取的英汉词条、词形和 [MIT 许可](packages/api-client/dictionary/LICENSE)。构建仅使用仓库中的压缩数据，不请求词典服务。Web 按首字母加载静态资源，Android 由 Metro 打包。两端都在本地检索，不向翻译接口提交查词请求。

如需重新生成精简词库，下载上述版本的 `ecdict.csv`，运行 `python3 packages/api-client/dictionary/extract.py /path/to/ecdict.csv`。脚本校验源文件的 SHA-256。运行 `pnpm --filter @folio/api-client build` 生成前端使用的分片与许可说明。更新数据时一起核对来源、哈希和许可。发音由浏览器 Web Speech API 与 Android 的 Expo Speech 提供。

## 自行配置书源

公开版不提供书源。默认书源列表为空，上传 TXT、阅读、检索和下载自己的书籍不依赖书源。搜书、网址导入、巡航、追更和补章依赖服务器上已启用的规则。书源配置对该实例的用户生效，请仅安装可信且获准使用的规则。

1. 在 `DATA_DIR` 对应的**持久化数据卷**里创建 `sources/` 目录。Compose 模板中 server 和 worker 都应能读到 `/data/folio/sources/`。请把私有文件放在仓库和 Web 静态目录之外，限制读取权限并单独备份。
2. 按[规则定义](packages/source-engine/src/rules.ts)准备 UTF-8 JSON，每个文件可以是一条规则或规则数组。下面仅演示结构，`.invalid` 是不可用的占位域名，示例默认禁用。

```json
{
  "id": "my-library",
  "name": "我的授权书库",
  "homepage": "https://library.invalid/",
  "enabled": false,
  "toc": { "list": ".chapters a" },
  "chapter": { "content": "article" }
}
```

3. 根据自己的来源填写地址和选择器，确认授权后启用。仅配置目录和正文可按匹配的网址导入。在线搜索还需要 `search`，巡航需要 `catalogs`。分类投票权重 `categoryWeight` 默认为 1。仅在目录标题按固定长度截短时设置 `toc.titlePrefixLength`，追更时仅接受唯一匹配的前缀。
4. 先写临时文件，完成后在同一目录改名为 `.json`。服务按文件名顺序读取顶层 JSON，后加载的同 ID 规则覆盖前一条。刷新「找书与导入」或登录后查看 `GET /api/sources`，确认启用状态。按需验证网址导入、在线搜索和同步任务。

**已有实例升级**　先将自己有权使用的规则放到上述私有目录，保留书源 ID、巡航通道 key 和限流分组。核对 server 和 worker 看到的配置一致后再更换镜像。升级后若列表为空，请优先检查数据卷挂载、文件权限和 JSON 格式。缺少规则的待同步任务会等待配置恢复。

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
- `CATALOG_MAX_STORAGE_GB` 留空表示关闭预算限制。设置正数后，统计全站当前 S3 版本的两个压缩对象之和，缺少有效大小时回退到正文原始字节数。该估算不含译文归档、旧版本、待清理对象、封面或流量费用。另有 `SYNC_DISK_MIN_FREE_GB`（默认 15）保护本地数据卷。任一条件触发时暂停自动入队，已排队和运行中的任务仍会继续，手动同步也可继续。条件解除后自动恢复。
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

如果实例存有旧版 gzip 归档，请先确保所有写入进程已切到下述过渡版本，统一写入 Zstd。迁移期间使用过渡镜像 `ghcr.io/ximing/folio-server:9a6455c`，保留数据库备份。独立转换脚本逐本回源，校验原文 SHA-256 和目录，写入全新版本并回读验证，再通过版本条件切换指针。转换不会改变正文、章节偏移和阅读进度。并发更新冲突可重跑，完成的书不会重复转换。

```bash
docker compose exec -T server node apps/server/dist/scripts/convert-gzip-to-zstd.js --dry-run --limit 10
docker compose exec -T server node apps/server/dist/scripts/convert-gzip-to-zstd.js --limit 10
docker compose exec -T server node apps/server/dist/scripts/convert-gzip-to-zstd.js --concurrency 4
docker compose exec -T server node apps/server/dist/scripts/convert-gzip-to-zstd.js --verify
```

只有全部 S3 书籍通过验证后才能部署仅支持 Zstd 的服务。旧版归档由清理队列延迟回收，验证及转换会产生 OSS 请求和回源流量。回滚应使用支持迁移期间两种编码的过渡镜像，避免旧镜像无法读取新对象。

## 生产部署与迁移

首次自建可复制 [Compose 模板](docker-compose.prod.yml) 为 `docker-compose.yml`，复制[环境变量模板](.env.production.example) 为 `.env`，配置外部 PostgreSQL、独立随机密钥、站点地址和持久化挂载。下文以现有部署为例，其他环境请替换工作目录、挂载路径和域名。已有 gzip 归档的实例请先完成[格式升级](#从旧版-gzip-归档升级)。

### 1. 先以 local 模式上线

在 `main` 的 [release.yml](.github/workflows/release.yml) 成功发布 `ghcr.io/ximing/folio-server:stable` 后操作。禁止在 `biz` 执行 `docker build`。升级前备份数据库和数据卷，并记录旧镜像 SHA。

在 `biz` 的 `/root/apps/folio` 中保留现有 Compose 文件、`.env` 和宿主机挂载路径。确保 server 与 worker 共享同一持久化目录并挂载到 `/data/folio`。以下命令按部署机已有的 `docker-compose.yml` 执行。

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
