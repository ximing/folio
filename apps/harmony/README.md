# Folio · HarmonyOS

这是 Folio 的原生 ArkTS、ArkUI 客户端，采用 Stage 模型，适用于手机、平板和折叠屏。与 Web 和 Android 共用服务器、书库、段落进度和翻译偏好。默认连接 `https://folio.aimo.plus`，登录前可改为自建站点的 HTTPS 地址。

<p>
  <img src="preview/phone.jpg" width="29%" alt="手机书架与继续阅读">
  <img src="preview/tablet.jpg" width="68%" alt="平板书架左侧导航，书籍详情常驻右侧">
</p>
<p>
  <img src="preview/night.jpg" width="29%" alt="小屏夜间左右翻页">
  <img src="preview/reader.jpg" width="68%" alt="展开后目录和正文并排">
</p>

<p>
  <img src="preview/characters.jpg" width="29%" alt="人物关系图与首次划线位置">
  <img src="preview/translation.jpg" width="68%" alt="阅读器内修改翻译方向和模型">
</p>

以上均为 DevEco Previewer 截图，使用虚构书籍和示例进度。

## 阅读与管理书库

- **登录**　可用邮箱密码、个人访问令牌或浏览器统一登录。注册入口取决于服务器配置。令牌保存在系统安全资产中。统一登录只在应用发起授权后接收 `folio://auth/callback`，向发起授权时选定的站点换取凭据。
- **书架**　点封面阅读，点书名或长按封面查看详情。可搜索、按连载状态、分类、标签和缺章筛选，切换网格和列表，编辑书籍、追更、补章、管理人物关系。找书页支持书源搜索、网址导入、任务筛选、取消和重试。上传自己的 TXT 可使用 Web 或 CLI。
- **离线**　详情页选择「离线缓存整本」。下载后校验文件长度与内容摘要，断网可从「离线」打开目录、正文和书内搜索。服务器地址和账号共同决定缓存目录。退出登录会移除凭据，保留本机缓存。可在退出前通过「我的」清除缓存。
- **在线预读**　成功开章后预取前一章和后两章的原文。同一章的请求合并，内存保留最近使用的 24 章，本机最多保留 128 章，单章 JSON 超过 512 KiB 只显示、不缓存。按站点、账号、书和内容版本隔离。整本离线副本优先。
- **阅读器**　可选上下滚动或左右翻页、纸白、暖纸或夜读，调整字号、行距、段间距和页边距，按需常亮。点正文中部进入专注模式。在章末向左滑动或点右侧进入下一章，在章首页往回翻进入上一章末页。滚动模式在章末提供换章按钮。拖动底部进度条预览章节名和全书百分比，松手跳转。百分比按章节等权估算。
- **跨端续读**　打开时获取云端最新位置，和本机记录按更新时间合并，断网回退本机记录。恢复、窗口重排和直接退出不会把旧书架位置写回。主动翻章、滚动或摘录后按原文段落与段内位置保存，离线时留在本机，恢复联网后回前台或刷新书架会重试。阅读记录支持统计、月历和年度报告。
- **人物**　长按正文摘录，再通过阅读器的「人物」或详情页打开关系图。点人物查看相邻关系、首次划线和原文摘录，可切换「只看关联」。每个书籍版本最多缓存 40 个进度视图，离线只展示与当前位置匹配的记录。
- **双语**　从阅读器的「翻译」或「我的 → 翻译模型」配置服务商和模型。新书默认原文，语言方向沿用账号设置。选择双语或译文时，从当前可见段落译至本章末尾，回看时再补前文。确认「重新翻译本书」后会删除整本书所有语言的云端和本机译文，沿用当前模式和方向从当前屏译到章末。请求会通过所选 Folio 服务器发送给模型服务商，可能计费。关闭翻译或离开章节会尝试取消当前请求并停止后续批次，已发出的请求仍可能计费。点英文单词查离线 ECDICT 释义，普通和慢速发音依赖系统离线语音包。

## 窗口适配

按窗口实际可用宽度（vp）布局，分屏、旋转和折叠时复用同一个页面实例。窗口变窄时保留用户主动打开的详情、编辑内容和当前阅读位置。

| 可用空间 | 布局 |
| --- | --- |
| 书架宽度不足 680 vp | 单栏，底部导航，书架网格至少两列，详情单独打开 |
| 书架宽度至少 680 vp | 书架与书籍详情并排，网格按剩余宽度重排 |
| 阅读窗口至少 740 vp | 目录与正文并排，也可收起目录或切换到查找、翻译、排版 |
| 窗口至少 960 × 420 vp | 主导航移动到左侧，给书架和详情更多垂直空间 |

## 构建

从完整的 Folio 仓库用 DevEco Studio 打开 `apps/harmony`。目标 SDK 为 HarmonyOS 6.0.2（API 22），最低 API 20。无第三方 OHPM 依赖。macOS 也可在该目录执行以下命令，工具路径可用 `DEVECO_HOME` 指向 DevEco Studio 的 `Contents`。

```sh
bash scripts/build.sh
BUILD_MODE=release bash scripts/build.sh
```

默认产物为 `entry/build/default/outputs/default/entry-default-unsigned.hap`，后一次构建会更新同一路径。应用版本取自 `AppScope/app.json5`。调试安装前在 DevEco Studio 中为 `plus.aimo.folio` 配置匹配设备的签名。请勿提交包含本机证书和密码的签名配置。鸿蒙版独立签名，不使用 Android 的 APK 更新通道。

构建时 `hvigorfile.ts` 读取仓库里的 [ECDICT 数据与许可](../../packages/api-client/dictionary)，按首字母生成 26 个分片并打入 HAP。ArkTS 接口以 [DTO](../../packages/dto/src) 和 [HTTP 客户端](../../packages/api-client/src) 的约定为准。变更接口时请一并核对 `entry/src/main/ets/data`、`features` 和 `reader` 下的类型与请求。

## 验证

用 Node.js 22.19 或更高版本从本目录运行。主机测试使用本地文件和模拟的系统接口。预览脚本在新建的临时目录编译无签名副本，把登录与读书数据换成示例，打印截图和日志所在目录。预览不会修改当前工程的入口或构建产物。阅读示例的书架停在第 1 章，模拟云端进度为第 5 章。

```sh
node --test tests/*.test.mjs
node scripts/preview.mjs login 320x650 820x650
node scripts/preview.mjs shelf 360x780 820x780 1160x820
node scripts/preview.mjs paged 360x720 1160x820
node scripts/preview.mjs resize
node scripts/preview.mjs turns
node scripts/preview.mjs scrub 320x650
node scripts/preview.mjs characters 320x700 820x780
node scripts/preview.mjs translation 820x780
```

`resize` 在同一阅读页面内把有效宽度从 360 改为 820，再收窄至 320 vp。核对三张截图的首段都是「她把信翻过来」，第 5 章、章内 8%，中间一张显示常驻目录。`turns` 驱动原生翻页控件，依次检查第 5 章首页、第 4 章末页、第 5 章首页，再通过进度条回调跳至第 9 章。`scrub` 在拖动过程中显示第 9 章的预览，正文仍停在第 5 章。可另用 `reader`、`detail` 查看滚动模式和详情页。

发布前需在签名真机上验证系统浏览器回调、凭据恢复、完整下载、断网重启、跨端进度、收费翻译和系统发音。用实体折叠屏测试滑动后立即折叠和展开、分屏、软键盘避让和手势返回。模拟缩放不能覆盖铰链姿态和系统窗口重建。
