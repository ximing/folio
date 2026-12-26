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
  <img src="preview/import.jpg" width="29%" alt="核对 TXT 文件、作者和目标站点">
  <img src="preview/search.jpg" width="68%" alt="展开后搜索结果与高亮正文并排">
</p>
<p>
  <img src="preview/characters.jpg" width="29%" alt="人物关系图与首次划线位置">
  <img src="preview/translation.jpg" width="68%" alt="阅读器内修改翻译方向和模型">
</p>

<p>
  <img src="preview/card.jpg" width="29%" alt="两种尺寸的桌面继续阅读卡片">
  <img src="preview/spread.jpg" width="68%" alt="折叠屏展开后的左右双页阅读">
</p>
<p>
  <img src="preview/format.jpg" width="29%" alt="实时调节字号和间距">
  <img src="preview/hover.jpg" width="68%" alt="悬停时折痕上方阅读，下方控制">
</p>

以上均为 DevEco Previewer 截图，使用虚构书籍和示例进度。卡片和折痕位置由示例窗口模拟。

## 阅读与管理书库

- **登录**　可用邮箱密码、个人访问令牌或浏览器统一登录。服务器开放注册时可填写昵称并确认密码。自建站点可直接填写域名和端口，客户端会使用 HTTPS。地址只接受站点根地址，可一键恢复默认。令牌保存在系统安全资产中。统一登录只在应用发起授权后接收 `folio://auth/callback`，向发起授权时选定的站点换取凭据。
- **书架**　点封面阅读，点书名或长按封面查看详情。支持搜索、网格与列表切换、滚动加载。书架显示连载状态、缺章数及上次阅读章节和时间。可按连载状态、分类、标签和缺章筛选，标签可按名称查找。详情页能查看原文件、来源和缺章明细，编辑书籍、逐个增删标签、追更、补章、管理人物关系。从系统相册选择自定义封面，保存时缩放为长边不超过 1440 像素的 JPEG。
- **找书**　支持书源搜索、复制链接和网址导入。不同书源任务可并行提交、单独取消与重试，点已完成任务的「去阅读」直接开书。
- **本机文件**　在「找书 → 导入 TXT」通过系统文件选择器选一本书，或在文件管理器中将单个 TXT 分享给 Folio。未登录时先登录。核对文件、书名、作者和目标站点，点「导入书库」后才会复制到应用缓存并上传。上传结束清理临时文件。遇到重复内容，可取消、保留两本或再次确认后替换。确认期间文件有变动需重新选择。详情页的「保存 TXT 原文」会先下载或复用整本离线副本，校验后将书库里的 TXT 正文保存到所选位置。取消选择仍会保留离线副本。
- **离线**　在书籍详情或阅读器发起整本下载。多本书可同时下载，同一版本只下载一次。系统下载任务可在后台继续，在书架或「我的」查看各书进度、单独暂停、继续或取消。中断后可续传，旧服务器可能需要重新下载整本。发现离线版本落后时会提示更新，校验长度和内容摘要后才切换版本。断网可从「离线」打开目录、正文和书内搜索。服务器地址和账号共同决定缓存目录。退出登录会移除凭据，保留本机缓存。可在退出前通过「我的」清除缓存。
- **在线预读**　成功开章后预取前一章和后两章的原文。同一章的请求合并，内存保留最近使用的 24 章，本机最多保留 128 章，单章 JSON 超过 512 KiB 只显示、不缓存。按站点、账号、书和内容版本隔离。整本离线副本优先。
- **阅读器**　开书默认沉浸全屏，轻点正文呼出浮层顶栏与底栏而不重排正文。顶栏放置搜索、离线和人物，底栏保留目录、翻译、夜读切换与排版四个常用入口；手机上点开排版或翻译以底部半屏浮层呈现，直接透出真实正文实时预览，支持字号滑块、纸色切换、紧凑/适中/宽松预设与自定义精调、上下滚动或左右翻页及按需常亮。在章末向左滑动或点右侧进入下一章，在章首页往回翻进入上一章末页。滚动模式在章末提供换章按钮。拖动底部进度条弹出章节名与全书百分比预览，松手跳转。百分比按章节等权估算。
- **目录与搜索**　按标题筛选目录，可切换正序、倒序，点「回到本章」清空筛选并定位。全书原文搜索支持在线和整本离线，显示总命中数、各章次数和片段。在正文点「上一处」「下一处」可跨章逐个查看。结果截断时只在已返回的章节间跳转。搜索结果以临时查阅打开，翻页、换章和切后台都保留原来的续读位置。点「回到原处」恢复原章和段内位置，点「从这里继续」才保存当前位置。查阅时可查词，摘录前需先确认位置。查阅只显示已有译文，译文模式临时显示双语。确认位置也不会自动发起付费翻译。
- **桌面卡片**　添加 2×2 或 2×4 的「继续阅读」卡片，查看封面、最近章节和进度，点击回到书中。图片未就绪时显示文字封面。卡片会在桌面展示书名，退出登录或换账号后清除。本机只保存一份卡片摘要和缩略图，卡片内不含服务器凭据或封面链接。
- **跨端续读**　打开时获取云端最新位置，和本机记录按更新时间合并，断网回退本机记录。恢复、窗口重排和直接退出不会把旧书架位置写回。主动翻章、滚动或摘录后按原文段落与段内位置保存，离线时留在本机，恢复联网后回前台或刷新书架会重试。统计页提示本机待同步时长。可从月历的每日明细和年度书单直接打开书籍。
- **人物**　长按正文摘录，再通过阅读器的「人物」或详情页打开关系图。点人物查看相邻关系、首次划线和原文摘录，可切换「只看关联」。每个书籍版本最多缓存 40 个进度视图，离线只展示与当前位置匹配的记录。
- **双语**　从阅读器的「翻译」或「我的 → 翻译模型」配置服务商和模型。新书默认原文，语言方向沿用账号设置。滑动和翻页时暂缓重排译文，手势结束后按原文位置恢复。选择双语或译文时，从当前可见段落译至本章末尾，回看时再补前文。确认「重新翻译本书」后会删除整本书所有语言的云端和本机译文，沿用当前模式和方向从当前屏译到章末。请求会通过所选 Folio 服务器发送给模型服务商，可能计费。关闭翻译或离开章节会尝试取消当前请求并停止后续批次，已发出的请求仍可能计费。点英文单词查离线 ECDICT 释义，可一起复制单词和原形的释义。普通和慢速发音依赖系统离线语音包，超时后可重试。

## 窗口适配

按窗口实际可用宽度（vp）布局，分屏、旋转和折叠时复用同一个页面实例。窗口变窄时保留用户主动打开的详情、编辑内容和当前阅读位置。

| 可用空间 | 布局 |
| --- | --- |
| 书架宽度不足 680 vp | 单栏，底部导航，书架网格至少两列，详情单独打开 |
| 书架宽度至少 680 vp | 书架与书籍详情并排，网格按剩余宽度重排 |
| 左右翻页的正文净宽至少 640 vp，且每页能容纳 13 个全角字 | 自动双页，字号变大或打开侧栏后空间不足时恢复单页 |
| 横屏阅读 | 根据字号限制行宽，滚动模式正文居中 |
| 半折叠，横向折痕贯穿阅读窗口，上下空间充足 | 上方显示正文，下方放置翻页、目录与设置，避开折痕 |
| 阅读窗口至少 740 vp | 目录与正文并排，也可收起目录或切换到查找、翻译、排版 |
| 窗口至少 960 × 420 vp | 主导航移动到左侧，给书架和详情更多垂直空间 |

## 构建

从完整的 Folio 仓库用 DevEco Studio 打开 `apps/harmony`。目标 SDK 为 HarmonyOS 6.0.2（API 22），最低 API 20。无第三方 OHPM 依赖。macOS 也可在该目录执行以下命令，工具路径可用 `DEVECO_HOME` 指向 DevEco Studio 的 `Contents`。

```sh
bash scripts/build.sh
BUILD_MODE=release bash scripts/build.sh
```

默认产物为 `entry/build/default/outputs/default/entry-default-unsigned.hap`，后一次构建会更新同一路径。应用版本取自 `AppScope/app.json5`。调试安装前在 DevEco Studio 中为 `plus.aimo.folio` 配置匹配设备的签名。请勿提交包含本机证书和密码的签名配置。「我的 → 检查更新」通过华为应用市场查询当前应用版本并显示系统更新提示。鸿蒙版独立签名，该流程还需在真机上用匹配应用市场版本的签名包验证。

构建时 `hvigorfile.ts` 读取仓库里的 [ECDICT 数据与许可](../../packages/api-client/dictionary)，按首字母生成 26 个分片并打入 HAP。ArkTS 接口以 [DTO](../../packages/dto/src) 和 [HTTP 客户端](../../packages/api-client/src) 的约定为准。变更接口时请一并核对 `entry/src/main/ets/data`、`features` 和 `reader` 下的类型与请求。

## GitHub Release

发布 GitHub Release 或预发布版时，[Build HarmonyOS Release](../../.github/workflows/harmony-release.yml) 会在 GitHub 托管的 Ubuntu x64 环境中测试、构建和上传附件。仅推送标签或保存草稿不会发布附件。

| 入口 | 结果 |
| --- | --- |
| 发布 `vX.Y.Z`、`mobile-vX.Y.Z` 或 `X.Y.Z` | 鸿蒙和 Android 分别构建，附件放到同一个 Release |
| 发布 `harmony-vX.Y.Z` | 只构建鸿蒙版。建议标记为预发布版，并取消设为 Latest，保留 Android 自动更新入口 |
| Actions → Build HarmonyOS Release → Run workflow | 默认只生成 Actions 构件。选择已有 Release 的标签并勾选 `attach` 可补传同一标签的鸿蒙附件 |

带标签的构建以标签中的版本号为准。分支构建使用 `AppScope/app.json5`。`versionCode = X × 10000 + Y × 100 + Z`，Y 和 Z 各限 0–99。发布前确认版本号递增。Android 更新器读取的 Release 正文和 `SHA256SUMS.txt` 由 Android 流程维护，鸿蒙流程只上传以下附件。

- `Folio-HarmonyOS-X.Y.Z-unsigned.hap` 是从 APP 中提取的原始应用模块。
- `Folio-HarmonyOS-X.Y.Z-unsigned.zip` 包含 APP、同一份 HAP 及二者的 `SHA256SUMS.txt`。
- `SHA256SUMS-HarmonyOS.txt` 用于校验独立 HAP 和 ZIP。将三个附件下载到同一目录后运行 `shasum -a 256 -c SHA256SUMS-HarmonyOS.txt`。

**上述流水线产物未签名，供验证构建，无法直接安装。** 工作流只在上传附件的独立作业中授予仓库写权限。构建作业使用 JDK 17 和华为 Command Line Tools 6.0.2.670（API 22），通过[固定版本的公开目录](https://github.com/hhtczengjing/ohos_command_line_tools/blob/3e7426d2b9dc3e66dc4c2165bd46ce43e8db95cf/versions/6.0.2.670.json) 获取华为 CDN 地址，解压前校验固定的 SHA-256，命中缓存也重新校验。更新工具链时一并核对下载源、摘要、缓存键和 SDK 版本。

在无签名配置的干净工程里可复现打包。macOS 默认使用 DevEco Studio，Linux 需设置 `JAVA_HOME` 和指向解压后 `command-line-tools` 目录的 `HARMONY_CLI_HOME`。

```sh
python3 -B scripts/release.py
python3 -B -m unittest discover -s tests -p 'test_release.py'
```

产物位于 `build/releases/<版本号>/`。脚本调用一次 `assembleApp`，核对 APP 和 HAP 的包名、版本、设备类型、发布模式与离线词典。可用 `--tag vX.Y.Z` 测试指定版本，构建结束后恢复原来的应用配置。

### 在本机签名

macOS 上可用 `scripts/sign.py` 为已核对来源的构建签名。GitHub 托管的 runner 只生成未签名附件。共享证书时每个应用仍需自己的 Profile，私钥、口令和调试包保留在签名机。

在 `~/.config/folio/harmony-release/` 存放 `folio-release.p7b` 和 `signing.json`。调试使用独立的 `~/.config/folio/harmony-debug/`，放入 `folio-debug.p7b` 和调试证书对应的 `signing.json`。目录权限设为 `700`，文件权限设为 `600`。配置示例如下，口令文件仅包含一行密钥库与私钥共用的口令。

```json
{
  "appId": "<华为开发者后台的 APP ID>",
  "alias": "<密钥别名>",
  "keystore": "~/.config/folio/harmony-release/release.p12",
  "passwordFile": "~/.config/folio/harmony-release/.p12-pass",
  "certificateChain": "~/.config/folio/harmony-release/release-chain.cer"
}
```

发布签名前核对标签、提交和 GitHub Actions 构建记录，将构建日志中未签名 ZIP 的 SHA-256 赋给 `ZIP_SHA256`。使用与构建相同版本的词典。

```sh
python3 -B scripts/sign.py ~/Downloads/Folio-HarmonyOS-0.2.0-unsigned.zip --sha256 "$ZIP_SHA256"
# 调试时只需要下面两步
BUILD_MODE=debug bash scripts/build.sh
python3 -B scripts/sign.py entry/build/default/outputs/default/entry-default-unsigned.hap
```

脚本检查应用 ID、包名、证书、Profile 类型和有效期，分别签名并验签，核对包内原有文件。发布产物在 `build/releases/<版本号>/release/`。向已有 Release 追加 `*-signed.hap`、`*-signed.zip` 和 `SHA256SUMS-HarmonyOS-signed.txt` 时，保留原未签名附件。ZIP 包含独立签名的 APP、HAP 和内部校验清单。应用市场发布签名用于[上架分发](https://developer.huawei.com/consumer/cn/doc/harmonyos-faqs/appgallery-kit-faq-0032)，无法直接在普通设备上调试。调试包在同级 `debug/`，只供 Profile 授权的设备使用，包含设备标识，禁止公开上传。

## 验证

用 Node.js 22.19 或更高版本从本目录运行。主机测试使用本地文件和模拟的系统接口。预览脚本在新建的临时目录编译无签名副本，把登录与读书数据换成示例，打印截图和日志所在目录。预览不会修改当前工程的入口或构建产物。阅读示例的书架停在第 1 章，模拟云端进度为第 5 章。

```sh
node --test tests/*.test.mjs
node scripts/preview.mjs login 320x650 820x650
node scripts/preview.mjs shelf 360x780 820x780 1160x820
node scripts/preview.mjs paged 360x720 1160x820
node scripts/preview.mjs spread 820x780 1160x820
node scripts/preview.mjs hover 360x780 820x780
node scripts/preview.mjs card 360x470
node scripts/preview.mjs format 320x650
node scripts/preview.mjs list 360x780
node scripts/preview.mjs share 320x650
node scripts/preview.mjs duplicate 320x650
node scripts/preview.mjs resize
node scripts/preview.mjs turns
node scripts/preview.mjs scrub 320x650
node scripts/preview.mjs characters 320x700 820x780
node scripts/preview.mjs translation 820x780
node scripts/preview.mjs search 320x650 820x780
node scripts/preview.mjs upload 320x650 820x780
node scripts/preview.mjs word 320x650
```

`resize` 在同一阅读页面内把有效宽度从 360 改为 820，再收窄至 320 vp。核对三张截图的首段都是「她把信翻过来」，第 5 章、章内 8%，中间一张显示常驻目录。`turns` 驱动原生翻页控件，依次检查第 5 章首页、第 4 章末页、第 5 章首页，再通过进度条回调跳至第 9 章。`scrub` 在拖动过程中显示第 9 章的预览，正文仍停在第 5 章。可另用 `reader`、`detail`、`filters`、`downloads`、`register`、`tasks`、`statistics` 查看滚动模式、详情、标签筛选、下载、注册、导入任务和年度书单。

`search` 检查正文与摘要高亮、本章 1/16、两章共 32 处。预览器不提供完整的文件和解码能力，`word` 在临时副本中嵌入同一份 ECDICT 的少量词条，`upload` 只显示示例文件的确认界面。

`card` 使用卡片组件和示例数据，不调用系统桌面。`hover` 模拟横向折痕。`share`、`duplicate` 只演示分享确认和重复导入选项。

发布前需在签名真机上验证系统浏览器回调、凭据恢复、并发下载与单独取消、断网重启、跨端进度、收费翻译、词典分片读取和系统发音。通过系统文件选择器导入测试 TXT，取消、重复导入、导出后核对书库正文，确认原文件未改动。从文件管理器冷启动和热启动分享，检查登录、文件授权和取消。用相册更换封面。添加两种尺寸的桌面卡片，核对封面、续读和退出账号后的清空。下载过程中暂停、切后台、断网重启并恢复，更新失败时仍能打开旧版。用实体折叠屏测试滑动后立即折叠和展开、半展开悬停、分屏、软键盘避让和手势返回。模拟缩放不能覆盖铰链姿态和系统窗口重建。
