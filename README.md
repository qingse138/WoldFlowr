# WordFlow

WordFlow 是面向考研英语的本地优先 iPhone 背单词应用（PWA）。现行版本（Dexie v4 / 原生 IndexedDB 版本 40 / Backup v5）提供内置 ECDICT 离线词典（38,243 词）、自定义单词本、多格式批量导入与未提交草稿离页保护、个人词条与乐观锁笔记、每日默认计划与今日计划分开管理、FSRS-6 间隔复习、独立今日巩固、独立拼写及状态重置、未完成轮次主动放弃与管理、多维学习统计、独立词本/学习记录导出及完整备份恢复。项目需求、公共接口与进度见 [SPEC.md](SPEC.md)、[INTERFACES.md](INTERFACES.md)、[PROGRESS.md](PROGRESS.md)。

## iPhone 安装与离线使用

1. 用 iPhone Safari 打开 [WordFlow 手机测试版](https://qingse138.github.io/WoldFlowr/)。
2. 打开 Safari「分享」，点「添加到主屏幕」。如果看到「作为 Web App 打开」开关，请打开它，再点「添加」。[Apple 添加到主屏幕说明](https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios)
3. 从主屏幕打开 WordFlow，保持联网，等「设置 → 软件与离线」显示「可完整离线使用」。应用页面、脚本与图标由 Service Worker 缓存，38,243 词的词典分片写入 IndexedDB。首次导入中断后，恢复联网并在「设置 → 离线词典」重试即可续传。
4. 打开飞行模式后，可从主屏幕重新启动，查词、管理词本、继续背诵和评分。离线朗读取决于设备已安装且可用的对应本地语音包。

学习数据保存在当前设备的站点存储中。请在日常使用的 Safari 或主屏幕入口中确认词本和离线状态。清除 Safari 网站数据、移除应用或系统回收站点存储均可能导致数据丢失。换设备、重新安装或清理网站数据前，请保存完整备份。

## 备份、独立导出与换设备恢复

以下流程适用于当前 Dexie v4（原生版本 40）与完整备份格式 v5（兼容恢复历史 v1–v4 备份）。

升级到 Dexie v2、v3 或 v4 时，新版会等待其他旧版标签页和主屏幕窗口退出或重载。请先在旧页面完成学习并保存，再关闭或重新载入。新版确认可以安全切换后会继续，迁移会保留旧数据库已提交的进度并封闭旧物理表写入口。若仍无法确认，请联网重新打开新版。迁移后，因浏览器缓存恢复的旧构建无法保存学习，请重新载入。

1. 打开「设置 → 数据 → 备份与恢复」，点「完整备份」，然后点「保存备份文件」。浏览器支持文件分享时，可在 iPhone 选择「存储到文件」。其他环境会发起下载。
2. 在文件 App 或下载目录中找到 JSON 文件，保存到可在重新安装或换设备后访问的位置。确认后回到 WordFlow 点「我已保存完整备份」。设置会显示快照时间。可在这里调整首页的提醒间隔，默认 7 天。
3. 在目标设备里点「选择备份文件恢复」。核对预览的时间、版本、词本数及学习记录数。点「生成恢复前保护备份」，保存目标设备当前数据的 JSON。
4. 点「我已保存保护备份」，再点「确认替换并恢复」。所选文件会替换此设备的全部 13 张用户逻辑表并递增持久数据代次。如果期间有其他标签页保存了新数据，请保存新生成的保护备份并重新确认。若其他标签页已完成恢复，请重新打开页面，核对当前数据后重新发起操作。

完整备份（格式 v5，数据库版本 4）包含词本、个人词条、笔记、背诵与拼写数据、每日计划、会话断点（含已放弃拼写与巩固轮次终态）、今日巩固与设置共 13 张用户逻辑表，继续兼容恢复 v1–v4 历史备份文件。恢复旧文件会按源文件全量替换，原设备的巩固、拼写和放弃终态保存在恢复前生成的保护备份中。目标设备可单独联网下载内置词典。JSON 文件含个人学习数据，请存放在自己控制的位置。设置中还可查看和申请浏览器持久存储，并支持在词本页单独导出词本（CSV / TXT / JSON）及在「设置 → 导出学习记录」导出学习记录（独立导出不含错误拼写原文本，不更新完整备份时间，也不能作为完整备份导入）。

## 每日默认计划与导入离页保护

- **每日默认计划与今日计划分开管理**：在「设置 → 学习」中分别提供「每日计划（仅今天）」与「每日默认计划」。「每日默认计划」用于配置新学习日自动沿用的新词、复习上限和拼写目标（系统初始默认 `20 / 100 / 0`），支持「恢复系统默认值」与默认不勾选的「同时应用到今天」选项；未勾选时保存默认计划不会改变今天原有的有效计划。首页、拼写页与设置页中的「调整计划」仅修改当前学习日目标，不改变今后的默认目标。
- **导入草稿离页确认**：在单词本导入页存在有效未提交文本、已选待导入文件（含解析中与 CSV 配置）或未处理大小写歧义时，点击返回、导航或浏览器前进/后退会弹出危险确认（默认聚焦「继续编辑」，Escape 等同继续编辑；确认「放弃并离开」仅执行一次原离页意图且不额外写入数据库）。同一导入页内部切换目标词本继续保留草稿不误拦截。草稿仅保存在页面内存，绝不写入 `localStorage`、`sessionStorage` 或新增数据库草稿表。

## 今日巩固与独立拼写

- **今日巩固**：从首页打开「今日巩固」，在当前单词本选择今日新学、今日复习或今日全部单词，再选按词本顺序或随机顺序。复习范围包含当天主动提前复习的词。一个词当天既新学又复习时会出现在两类中，在全部列表里只计一次。巩固评分独立保存，不影响正常 FSRS 复习计划。练习中退出保留断点，也可通过「管理未完成练习」或练习内确认主动放弃（保留已提交评分与用时）。
- **独立拼写**：底部「拼写」入口提供中文释义拼写与英文听写，支持每日训练、随机已学、未拼写、最近错词与手动选词五种范围；支持「管理未完成练习」主动放弃及词条/词本拼写状态重置（保留历史评分流水）。

## 软件更新

- 「设置 → 软件与离线」显示软件版本及构建标识。发布构建使用 Git 提交 SHA。本地开发显示 `dev`，本地生产构建默认生成本地标识。
- 应用启动、联网恢复及回到前台时检查软件更新，前台自动检查间隔至少五分钟。也可点「检查软件更新」。词典更新可在「离线词典」单独检查。
- 点「稍后更新」可在当前页面继续使用旧版。完成背诵、导入、编辑与保存后，到设置点「立即更新」，并确认「已保存，更新」。确认只刷新当前页。其他标签页可继续手头操作，再各自确认更新。关闭所有 WordFlow 页面后，浏览器可在下次打开时直接启用已准备好的新版。
- 如果更新失败，请保持当前页面，恢复联网后点「检查软件更新」重试。新版资源尚未发布齐全时，等部署成功后重试。若应用无法启动，先联网打开同一地址；如服务器构建损坏，依照下方发布恢复流程修复网站，保留设备的站点数据。
- 如果软件检查等待超过 20 秒，浏览器仍会继续安装。资源下载和校验完成后，设置会自动显示更新。首次安装失败也可以直接在设置中联网重试。
- 如果新版缓存丢失，离线启动可回退到最近一套通过完整性校验且与本地数据兼容的构建。没有可用的兼容构建时，恢复联网并重开应用以修复缓存。
- 只要浏览器仍有 WordFlow 页面在使用，应用就会保留相应的构建资源，包括后台或休眠页面。缓存回收在确认本站已无客户端时进行，保留最近两套完整的已启用构建。词本和学习数据由 IndexedDB 独立保存。

## GitHub Pages 发布与恢复

1. 仓库管理员打开「Settings → Pages → Build and deployment」，将 Source 设为「GitHub Actions」。Pages 环境 `github-pages` 的部署分支使用 `main`。[GitHub Pages 配置说明](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
2. 发布工作流必须进入 `main` 才能部署。此后每次 `main` 更新，`Deploy WordFlow to Pages` 运行测试、以 `/WoldFlowr/` 为 base 构建并上传正式产物。部署排队执行，开始发布前核对已测试的提交是否仍为远端 `main`。原有 CI 继续运行。
3. 手动发布时，在仓库「Actions → Deploy WordFlow to Pages → Run workflow」选择 `main`。工作流成功后打开固定地址，检查设置中的构建 SHA，再用 iPhone 完成安装、离线和更新验收。
4. 发布失败时，在 Actions 查看测试、构建或部署日志，并核对 Pages Source 与环境权限。修复临时配置或网络错误后对当前 `main` 手动重跑。若发现生产版本回归，通过修复或回退 PR 生成新的 `main` 提交并重新发布。发布修复构建须支持设备上已经迁移到的数据库版本。

## Windows 本地运行

安装 Node.js 24 LTS（24.16.0 或更新的 24.x 版本），使用它自带的 npm。CI 同样使用 Node.js 24 LTS。

在仓库根目录打开 PowerShell，执行以下命令。

```powershell
npm ci
npm run dev
```

打开终端显示的本地地址即可使用 WordFlow（首次启动会自动下载并导入本地离线词典）。运行下面的命令执行全部单元测试、前端集成测试并生成生产构建。构建会先检查 TypeScript 类型，范围包括测试文件。

```powershell
npm test
npm run build
```

如需运行 Playwright 端到端测试与多宽度布局验证，先安装项目锁定的 Chromium 和 WebKit。原有全量词典用例使用本机 Microsoft Edge。PWA 专项在独立临时目录生成三套生产构建，以 Pages 子路径提供断网重启、跨版本数据、多代缓存回退、更新故障注入和 375/390px 布局测试。

```powershell
npx playwright install chromium webkit
npm run test:e2e
npm run test:e2e:pwa
```

3A 的离线拼写和备份回归使用独立的 Playwright 入口。正式 2H 兼容用例通过 `WORDFLOW_D790364_DIST` 指向 [2H Pages 工作流](https://github.com/qingse138/WoldFlowr/actions/runs/48725095810) 的解包产物根目录。常规 CI 未提供历史产物时跳过对应旧版用例。

常规 E2E 截图保存在 `test-results/`。需要更新 `docs/screenshots/phase1-ui/` 下的正式截图时，可在运行前设置 `$env:UPDATE_SCREENSHOTS = '1'`，完成后执行 `Remove-Item Env:UPDATE_SCREENSHOTS`。

如需核对 GitHub Pages 仓库子路径，在 PowerShell 设置 `VITE_BASE_PATH` 后构建并预览。

```powershell
$env:VITE_BASE_PATH = '/WoldFlowr/'
npm run build
npm run preview
```

在浏览器打开预览服务地址下的 `/WoldFlowr/#/settings` 并刷新，确认脚本、样式、图标和词典都从 `/WoldFlowr/` 加载。关闭预览服务后，执行 `Remove-Item Env:VITE_BASE_PATH` 可恢复本地默认路径。桌面 WebKit 的移动端测试覆盖浏览器逻辑和布局。主屏幕安装、状态栏、系统存储行为和语音包需在真实 iPhone 上验收。

## 内置词典

仓库附带 ECDICT 分片，可直接用于开发和构建。默认分片收录 **38,243** 个独立拼写，共 **8** 片，分片和 manifest 合计 **13,487,853 字节（12.86 MiB）**。来源、修订号、授权范围和数据校验值见 [来源说明](public/dict/SOURCE.md)、[MIT 许可证](public/dict/ECDICT-LICENSE.txt)和[处理报告](public/dict/processing-report.json)。

在 PowerShell 中运行以下命令可复现分片。下载受阻时，可从来源说明下载同一修订的 CSV，手动保存为 `data/raw/ecdict.csv`。原始文件只保存在本机。

```powershell
New-Item -ItemType Directory -Force data/raw | Out-Null
Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/skywind3000/ECDICT/bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b/ecdict.csv' -OutFile data/raw/ecdict.csv
Get-FileHash -Algorithm SHA256 data/raw/ecdict.csv
npm run build:dict
```

筛选采用「考试标签非空、有一个有效词频排名在阈值内、达到 Collins 星数、属于 Oxford」四类条件取并集。默认两套词频阈值均为 30,000，最低 Collins 为 1，每片最多 5,000 条。可使用 `npm run build:dict -- --frq-limit 25000 --bnc-limit 25000 --min-collins 1 --shard-size 5000` 调整阈值和分片大小。脚本还接受 `--input`、`--output`，构建前检查授权及来源。变更正式词典时一并提交生成的 manifest、分片、处理报告和相应许可说明。

词典初始化支持正常的 HTTPS 和本地开发环境，使用 Web Crypto 核验分片。接入前端时应订阅进度，失败后可继续调用初始化。上一有效版本可在更新期间继续查询。

## 直接依赖及授权

| 依赖 | 授权 |
| --- | --- |
| React、React DOM、React Router | MIT |
| `ts-fsrs` | MIT |
| Vite、`@vitejs/plugin-react`、Vitest、`vite-plugin-pwa` | MIT |
| `@types/node`、`@types/react`、`@types/react-dom` | MIT |
| `@testing-library/react`、`@testing-library/dom`、`@testing-library/user-event`、`jsdom` | MIT |
| TypeScript、Dexie.js、fake-indexeddb、`@playwright/test` | Apache-2.0 |

构建依赖审计目前标记 `vite-plugin-pwa → workbox-build → glob → minimatch` 链上的 4 项中危，生产依赖审计为 0。后续在 Vite 兼容的上游补丁可用时，单独更新锁文件并重跑生产构建、完整 PWA 浏览器专项和 npm 审计。
