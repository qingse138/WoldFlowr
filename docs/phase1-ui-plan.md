# WordFlow 阶段 1B 实施方案（正式前端与业务接入）

本文档记录 WordFlow 阶段 1B 前端开发的整体视觉设计、页面路由、组件与 Hooks 架构、真实业务接口接入方式、开发顺序、测试与验收标准、关键决策及执行进度，确保任务中断后可随时恢复。

## 1. 背景与前提

- 基于 `main`（合并提交 `7093146`，含阶段 0 与阶段 1A 核心服务，38,243 条真实 ECDICT 词典分片，82 项自动化测试）。
- 遵循 `SPEC.md` 产品需求、`AGENTS.md` 目录职责与协作规范、`INTERFACES.md` 及 `src/services/` 实际接口。
- 界面层（`src/pages/`、`src/components/`、`src/hooks/`、`src/styles/`、`src/App.tsx`）只调用 `src/services/`，不直接导入 Dexie 或 `src/db/`；不修改 `src/services/`、`src/db/`、`src/lib/`、`src/types/`、`scripts/`、`.github/`、`SPEC.md`、`public/dict/`。
- 所有时间通过 `src/lib/clock.ts` 获取（如需）。设置仅通过 `getSettings`/`updateSettings` 读写 IndexedDB，不使用 `localStorage`。

## 2. 整体视觉设计

- **风格定位**：iPhone 优先（兼顾 iPad 与桌面），简洁、克制、现代的原生 iOS 风格（分组卡片 inset grouped + 大圆角卡片），面向每天长期使用的个人英语学习软件，避免后台管理系统样式与复杂动画。
- **色彩体系**（`src/styles/tokens.css`）：
  - 浅色模式：背景 `#f2f6f6`、卡片 `#ffffff`、次表面 `#f7faf9`、主文字 `#10201e`、次文字 `#5b6b69`、主青绿 `#0d9488`、按压 `#0f766e`、浅青点缀 `#e3f4f1`、主卡渐变 `linear-gradient(135deg, #14b8a6 0%, #0d9488 100%)`、警示 `#e5484d` / `#c2410c`。
  - 深色模式：通过 `@media (prefers-color-scheme: dark)` 与 `:root[data-theme='dark']` 双向生效，背景 `#0b1211`、卡片 `#141d1c`、次表面 `#1b2625`、主文字 `#e6efee`、主青绿 `#2dd4bf`，以 1px 柔和边框替代投影。
- **排版与触控**：系统原生字体栈，大标题 32/700、单词展示 34/700、正文 16、辅助 13/12；所有可点击目标高度 ≥ 44px；所有 `input`/`textarea`/`select` 字号 ≥ 16px 防止 iOS 聚焦缩放；长词条和版本号使用 `overflow-wrap: anywhere`。
- **安全区与响应式**：顶部 NavBar 适配 `safe-area-inset-top`，底部 TabBar、弹层与多选栏适配 `safe-area-inset-bottom`，左右留白 `max(16px, env(safe-area-inset-left/right))`。内容区最大宽 720px；`< 960px` 仅三个一级页显示底部 TabBar，二级页隐藏 TabBar 以避免键盘遮挡；`≥ 960px` 切换为左侧 220px 固定侧边栏。
- **图标**：`src/components/Icon.tsx` 内置自绘 24px 描边 SVG（不引入大型图标/UI 组件库）。

## 3. 页面与路由结构（HashRouter）

本阶段底部导航仅包含：首页（`/`）、单词本（`/books`）、设置（`/settings`）。未开发功能（背单词、每日计划、拼写、统计、备份恢复等）不展示入口或占位按钮。

| 路径 | 页面 | 主要职责 |
| --- | --- | --- |
| `/` | `HomePage` | 当前单词本切换、查词入口、当前单词本基础统计卡片（总数/已学/未学）与快捷入口、词典本地可用与导入状态卡片 |
| `/search` | `SearchPage` | 200ms 防抖与竞态保护；并行精确/前缀/模糊（3–48 码点）查询；大小写歧义选择；一键加入当前本；跳转创建自定义词条 |
| `/word/:wordId` | `WordDetailPage` | 词条详情（空字段隐藏、仅展示单一音标与本地发音）、自定义词条编辑与安全删除（处理 `WORD_IN_USE`）、我的笔记与个人例句、加入当前或指定单词本 |
| `/custom/new` | `CustomWordEditorPage` | 新建自定义词条（检查已有词典/自定义词条及大小写歧义，支持同步加入当前单词本） |
| `/custom/:wordId/edit` | `CustomWordEditorPage` | 编辑自定义词条（拼写只读，保护 `WordId` 稳定） |
| `/books` | `WordbooksPage` | 单词本列表、基础统计、当前本标识、创建单词本 |
| `/books/:bookId` | `WordbookDetailPage` | 单词本操作（设为当前/重命名/复制/导入/确认删除）、统计条、分页成员列表、前端防抖搜索、多选批量复制/移动/移出 |
| `/books/:bookId/import` | `ImportPage` | 五种导入（手动/批量粘贴/TXT/CSV/JSON）；CSV 预览（分隔符/表头/选列/GB18030 等编码）；结果统计、歧义二次选择、未匹配词编辑与安全删除 |
| `/settings` | `SettingsPage` | 主题（跟随系统/浅色/深色）、发音偏好（en-GB/en-US）与本地语音试听、词典状态与手动检查更新、ECDICT 来源与 MIT 授权说明 |
| `*` | 重定向 | 重定向至 `/` |

## 4. 公共组件与 Hooks

- **Hooks（`src/hooks/`）**：
  - `useSettings`（`SettingsProvider`）：通过 `getSettings`/`updateSettings` 读写设置，并同步 `data-theme`、`colorScheme`、`meta[name="theme-color"]`。
  - `useDictionaryStatus`（`DictionaryProvider`）：订阅 `subscribeDictionaryAvailability` 与 `subscribeDictionaryImport`，启动 `initializeDictionary`，导出 `deriveDictionaryView` 清晰分离本地可用性与后台更新状态。
  - `useWordbooks`（`WordbooksProvider`）：统一管理单词本列表、当前选中单词本及刷新/切换方法。
  - `speech.ts` / `useSpeech`：基于 `useSyncExternalStore` 监听 `speechSynthesis` 与 `voiceschanged`；仅选用 `localService === true` 且匹配 `en-GB`/`en-US` 的本地语音；点击处理中同步触发，无本地语音时明确提示。
  - `useDebouncedValue`：通用防抖 Hook。
- **公共组件（`src/components/`）**：`Icon`、`AppLayout`、`TabBar`、`NavBar`、`LargeTitle`、`Card`、`ListGroup`/`ListRow`、`Button`、`IconButton`、`SegmentedControl`、`TextField`/`TextArea`、`SearchField`、`Sheet`、`ConfirmDialog`、`ToastProvider`/`useToast`、`EmptyState`、`Spinner`、`ProgressBar`、`Tag`、`InlineMessage`、`WordbookPicker`、`PronounceButtons`、`DictionaryStatusCard`、`format.ts`（标签翻译、错误码中文映射、路由编码等）。

## 5. 业务接口接入要点

- **词典初始化**：区分 `availability.status`（本地可用性）与 `progress.phase`（下载/更新进度）。已有本地词典时，更新失败返回 `ready + updateError` 不阻断查词；首次导入中仅展示真实 `completedEntries/totalEntries` 和 `completedShards/totalShards`，不编造数据。
- **查词与详情**：前缀与精确查询不阻塞模糊查询；模糊查询遇 `VERSION_CHANGED` 自动重试一次；空字段（如 ECDICT 普遍为空的 `partOfSpeech` 以及不存在的例句/短语）直接隐藏。
- **单词本与导入**：删除单词本或移出成员均需确认，保留全局学习记录与笔记。多列 CSV 无法确定单词列时先让用户选列。导入结果中的歧义选择与未匹配词移出使用原始目标本。

## 6. 关键决策

1. **设置单一数据源**：仅通过 `src/services/settings.ts` 访问 IndexedDB，绝不写入 `localStorage`。
2. **自定义词条入口边界**：仅对已有自定义内容或无词典释义的词条提供编辑入口，不提供覆盖内置词典释义的入口；编辑模式下拼写只读，避免生成新 `WordId`。
3. **未匹配词安全删除**：`removeUnmatchedImportWord` 在同一事务中移出原始目标本成员并检查占位。清理范围限于未经显式保存且无其他成员、笔记、学习记录或会话引用的导入占位。
4. **单词本内成员搜索**：现有服务无服务端成员搜索，本阶段在前端按 500 条分页拉取后按拼写与首行释义过滤并展示上限提示，同时在 `PROGRESS.md` 记录接口建议。
5. **发音策略**：严格限定设备本地语音（`localService === true`），不回退其他口音、不调用在线服务；点击朗读与口音偏好解耦（详情页点“英/美”只朗读不修改设置偏好）。
6. **共享配置最小化调整**：新增前端轻量测试依赖（`@testing-library/react`、`@testing-library/dom`、`@testing-library/user-event`、`jsdom`、`@playwright/test@1.65.2`），在 `vite.config.ts` 中排除 `e2e/**` 避免 Vitest 误收，`index.html` 补充 `color-scheme` 与 `theme-color` 元标签，`.gitignore` 忽略 Playwright 产物目录；原有 82 项测试保持在 Node 环境运行。

## 7. 测试方案与验收条件

- **保留原有 82 项核心测试**全部通过。
- **前端组件与集成测试**（Vitest + jsdom + Testing Library + fake-indexeddb，不访问网络）：覆盖导航、词典初始化/失败重试/离线查词/StrictMode 退订、查词异步竞态与大小写歧义、词条详情与 `WORD_IN_USE` 保护、单词本全生命周期与数据保护、五种导入方式（含 CSV 选列/无表头/GB18030 编码/未匹配编辑删除/歧义选择/防重复提交）、设置持久化与无 `localStorage` 写入、本地发音 Hook。
- **Playwright 浏览器端到端与多尺寸布局验证**：
  - WebKit（基于 iPhone 13 配置）拦截词典路由使用真实 ECDICT 60 词子集，验证断网重试、离线查词、多格式导入、CSV 选列、歧义选择、深色模式持久化、以及 `375px / 390px / 430px / 768px / 1440px` 布局（无横向溢出、触控高度 ≥ 44px、输入框字号 ≥ 16px、移动端二级页无固定底栏）。
  - 本机 Edge（可用时）验证真实全量 38,243 词导入与模糊查询。
  - 日常测试把截图保存到 Playwright 测试输出目录。正式截图通过 `UPDATE_SCREENSHOTS=1` 显式刷新。
- **验收**：`npm test`、`npm run build`、`npm run test:e2e` 通过，对照 `SPEC.md` 与截图复查缺陷并修复。

## 8. 重新规划触发条件

出现以下任意情况时停止当前实现并交回规划调整：
- 业务接口行为与 `INTERFACES.md` 或计划不符，需修改 `src/services/`、`src/types/` 或数据库结构；
- 发现可能导致用户数据丢失的操作路径；
- 同一测试或构建问题修复两轮仍失败，或测试环境无法运行文件导入测试；
- Playwright WebKit 无法启动且重装失败；
- 375px 宽度下布局需调整信息架构才能满足触控或可读性要求；
- 发现与 `SPEC.md` 或 `AGENTS.md` 冲突，或需修改计划外共享文件；
- Git 分支状态异常（分叉、冲突、远端推送受阻）。

## 9. 开发顺序与执行进度

- [x] 1. 开工检查、建分支 `ag/phase1-ui`、更新 `PROGRESS.md` 与本文档
- [x] 2. 安装前端测试依赖与配置、样式系统、公共组件、Provider/Hooks、路由骨架、首页与词典状态卡片（含测试 1、2）
- [x] 3. 查词页、词条详情页、自定义词条编辑页、笔记与发音功能（含测试 3、4、8）
- [x] 4. 单词本列表页与单词本详情/成员管理页（含测试 5）
- [x] 5. 多格式单词导入页（含 CSV 预览与结果处理、测试 6）
- [x] 6. 设置页与词典说明（含测试 7）
- [x] 7. Playwright E2E 验证、多宽度截图与布局复查修复
- [x] 8. 规划审查、文档更新（`README.md`、`PROGRESS.md`）、最终验证、推送分支并创建草稿 PR

## 10. 修复前的实施结果（`a5f98ed`）

- **分支与提交**：在 `ag/phase1-ui` 上按步完成全部界面开发、测试、截图审查与文档更新，未修改 `src/services/`、`src/db/`、`src/lib/`、`src/types/`、`scripts/`、`.github/`、`SPEC.md`、`public/dict/`。
- **单元测试与集成测试**：`npm test` 22 个文件 110 项测试全部通过（含原有 82 项核心测试 + 28 项新增前端与语音 Hook 测试）。
- **构建与类型检查**：`npm run build` 三套 TypeScript 严格检查与 Vite 生产构建通过。
- **Playwright 端到端与多宽度截图**：`npm run test:e2e` 2/2 通过（WebKit 覆盖完整交互、断网重试、离线查词、多格式/CSV 选列导入、深色模式持久化及 `375 / 390 / 430 / 768 / 1440px` 布局断言；Edge 覆盖 38,243 词全量导入与模糊查询）。27 张无残留 Toast 截图保存在 `docs/screenshots/phase1-ui/`。
- **审查中发现并修复的界面问题**：隐藏 WebKit 搜索框原生重复清除按钮及内层聚焦框；查词前缀列表去重；空单词本详情页去除重复的顶部导入按钮；移除进度条宽度过渡确保即时反映真实进度；新增深色模式分段控件激活态颜色并移除主题切换时的背景色过渡残影；单词本删除跳转增加组件存活校验。

## 11. 接管后最终审查

| 问题 | 验收结果 |
| --- | --- |
| P1-1 导入结果跨本 | 歧义选择、移出成员和查看单词本绑定原目标，路由切换后旧请求不再更新当前页面。WebKit 核验两个单词本的实际成员。 |
| P1-2 空白笔记 | 新建留空退出，已有内容清空后删除，旧空白记录可从详情清理。条件删除保留其他页新写入的内容。WebKit 核验 IndexedDB 记录。 |
| P2-1 未匹配词安全 | 行内编辑、保存与删除互斥。成员移出和占位清理一起提交或回滚。跨连接保存的个人内容及所有引用受保护，修改冲突时保留草稿。 |
| P2-2 词典版本切换 | 查词、词条详情、单词本成员和导入候选摘要使用有效版本。词条详情刷新时保留编辑中的笔记和例句。 |
| P2-3 分页串本 | 成员列表按路由所指单词本挂载，过期分页响应不追加到新本。加载更多与词典刷新协调。 |
| P2-4 编码文字裁切 | 调整选择框的文字和箭头空间，WebKit 在 375px 验证自动与 GB18030 标签宽度。 |
| P3-1 重复提交 | 创建和复制在调用业务层前同步加锁，并覆盖同一帧重复触发。 |
| P3-2 自定义释义 | 摘要优先显示非空个人释义，详情也保留内置释义。导入时已有的个人释义显示在未匹配行。 |
| P3-3 对比度和交互 | 调整浅色及深色文字对比度、搜索清除触控区，明确显示语音 API 或本地语音不可用状态。 |
| P3-4 E2E 工程 | 默认截图保存到 `test-results/`，关键操作使用精确定位器，Playwright 配置及用例纳入 TypeScript 检查。 |

本轮按授权补充导入占位清理和条件编辑接口，见 [INTERFACES.md](../INTERFACES.md)。Dexie 表、索引和 `WordId` 规则继续沿用阶段 1A。阶段修复共通过 142 项单元及集成测试和 4 项浏览器 E2E。iPhone 本地语音、冷启动与查词性能、安全区和软键盘体验等待真机验收。
