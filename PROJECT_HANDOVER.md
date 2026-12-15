# WordFlow 技术交接

交接对象为 Antigravity。本文件记录 PR #15 合并后的产品基线、验证证据及接手边界。开工前先用 `git fetch origin` 核对当前 `origin/main`。本文件以应用发布提交为核实锚点，交接文档单独合并产生的后继 SHA 与发布结果在最终交付报告中提供。

## 产品与运行架构

WordFlow 是面向考研英语的本地优先 iPhone 背单词应用。可在浏览器使用或添加到主屏幕。应用覆盖 ECDICT 查词、词本及成员管理、文本与 CSV 导入、自定义词和笔记、每日计划、FSRS 背诵、今日巩固、独立拼写、统计及全量备份恢复。用户数据保存在本机 IndexedDB，备份文件用于设备间迁移。

- Node.js 24（项目要求至少 24.16）、React 19、TypeScript 7、Vite 8。React Router 使用 HashRouter，以适配 GitHub Pages 仓库子路径及深链接刷新。样式使用 CSS Modules、CSS 变量与深浅色模式。
- Dexie 4.4.x 管理 IndexedDB，应用迁移版本为 Dexie v3，对应原生数据库版本 30。背诵及拼写各自持有卡片和流水，FSRS-6 由 `ts-fsrs@6.0.1` 接入。英美音使用浏览器 Web Speech API，语音可用性依设备而异。
- `vite-plugin-pwa` 构建自定义 Service Worker。应用壳与更新资源走 PWA 缓存，词典分片按清单校验后写入 IndexedDB。Pages 构建将提交 SHA 写入构建标识，在 `/WoldFlowr/` 发布。更新保留旧壳及写入保护，数据迁移先协调旧构建退出。
- Vitest 使用 fake-indexeddb，并配合 jsdom 和 Testing Library 验证页面。普通 Playwright 覆盖 WebKit 和 Edge。PWA Playwright 从生产构建启动，使用真实 Service Worker 和 IndexedDB，验证离线、备份恢复、跨构建迁移、代次隔离和页面流程。

## 目录与模块

| 路径 | 职责 |
| --- | --- |
| `src/main.tsx`、`src/App.tsx` | 应用启动、路由及全局布局。现有散列路由与深链接需保留 |
| `src/pages/`、`src/components/`、`src/hooks/`、`src/styles/` | 页面、共享交互、界面状态和设计变量。页面经服务访问数据 |
| `src/db/`、`src/types/`、`src/lib/` | 逻辑表与迁移、公共类型、时钟、学习日、词标识和 FSRS 适配 |
| `src/services/dictionary*`、`word-import.ts`、`wordbooks.ts` | 词典导入与查询、自定义词、笔记、词本与成员操作 |
| `src/services/home-learning.ts`、`recall-*`、`daily-recall-plan.ts`、`learning-word-list.ts` | 首页、计划、背诵队列与评分、断点、重置、总结和词表 |
| `src/services/consolidation-*`、`spelling-*` | 今日巩固和独立拼写各自的候选、轮次、评分与统计 |
| `src/services/learning-statistics.ts`、`statistics-*`、`word-learning-history.ts` | 区间历史、进度、去重、未来预测、实时订阅与词条学习历史 |
| `src/services/backup*`、`data-generation.ts`、`app-updates.ts`、`src/pwa/` | 文件校验、保护快照、原子恢复、过期写入隔离、更新与迁移协调 |
| `public/dict/`、`public/`、`scripts/`、`config/` | 授权词典分片、静态资源、词典预处理、Vite 和 PWA 配置 |
| `e2e/`、`docs/`、`.github/workflows/` | 生产浏览器测试、设计与验收、CI 和部署 |

## 阶段和发布状态

| 里程碑 | 实际状态 |
| --- | --- |
| 0、1A、1B | 骨架、数据库迁移机制、词典、查词、词本、导入和前端已交付 |
| 2A–2D | FSRS、计划、背诵、词表、学习总结和断点恢复已交付 |
| 2F–2H | PWA 更新和离线、全量备份恢复、独立今日巩固核心已交付 |
| 3A → 2I → 3B | 独立拼写核心、今日巩固前端、拼写前端依序交付 |
| 4A、4B | 统计、公共接口与核心集成通过综合验收，PR #14 的 main 基线是 `b99b0280d27148a79142e3c611d28eb13466af18` |
| 首轮 UI | 三批界面替换及六项缺陷处置已完成。项目经理批准结案 |
| 5C 与最终主题 | 待授权。真机、性能、更新验收及完整使用说明仍有待办 |

- [PR #15](https://github.com/qingse138/WoldFlowr/pull/15) 正常合并。批准合并的 PR HEAD 为 `4eb3cbad316ceedaaf3d60e285f2f31785d140c1`，应用合并后的 main 为 `e936f1df73ddc18455b2c6b7cfe25de6c2324cdd`。
- PR [CI 49480422155](https://github.com/qingse138/WoldFlowr/actions/runs/49480422155) 在同一 SHA 重跑后通过。Vitest 345 项、构建通过，远端 Chromium PWA 95 通过、9 项历史产物用例跳过。首跑单元测试有一次查词回调 teardown 异常，原日志保留。
- main [CI 49481741343](https://github.com/qingse138/WoldFlowr/actions/runs/49481741343) 成功，[Pages 49481741295](https://github.com/qingse138/WoldFlowr/actions/runs/49481741295) 构建和部署成功（部署 ID `8559540991`）。线上 Chromium 打开设置深链接返回 HTTP 200，构建标识与应用合并提交一致。
- 最终嵌套模态修复因用户额度限制，经用户明确授权取消额外独立复验。项目经理核实了修复提交。开发端 Chromium、Windows WebKit 定向各 4 项通过，关联回归各 6 项通过，普通 Playwright 6 项通过。早期独立复验及最终修复的开发端验证分别见留存证据。

## 业务与数据不变量

- 统一由 `src/lib/clock.ts` 提供业务时钟。保留 FSRS-6、评分等级及语义、学习日边界。今日巩固独立持久化，巩固评分事务仅写自己的轮次与评分。拼写用独立卡片、流水及计划口径。
- 13 张用户逻辑表为 `customWords`、`wordNotes`、`wordbooks`、`wordbookMembers`、`recallCards`、`recallReviews`、`spellingCards`、`spellingReviews`、`dailyPlans`、`learningSessions`、`settings`、`consolidationSessions`、`consolidationRatings`。业务经逻辑表访问 `user3_*`。单独的 `runtimeState3` 保存数据代次。词典和导入状态有独立存储。
- 所有用户写入在取得业务状态或形成意图时捕获代次，通过 `runDataWrite` 在实际写事务中核对。恢复后旧意图必须由用户重新发起。坚持评分幂等、原 `operationId` 与 `requestId` 语义及断点身份。写成功后读失败应只重读。
- 备份格式 v4，按契约兼容 v1–v3。预览和验证为只读。完整恢复要求用户确认已保存保护备份，在同一事务原子替换并增加代次，失败回滚。下载或分享动作与用户确认保存分开记账。
- UI 经服务读写，公共接口与 schema 变更须经用户确认。具体签名和错误语义以 [INTERFACES.md](INTERFACES.md) 为准。统计保留去重口径、旧流水未知时长和统计快照隔离。

## 首轮 UI 与关键变更

- 手机为四个一级入口及底部导航，依次是学习、拼写、单词本、统计。查词和设置置顶。宽屏使用侧栏、词表与详情双栏、设置分类与详情双栏。以窗口宽度适配，并保留旧路由。学习轮次隐藏全局导航，背诵可打开本轮词表，拼写隐藏会泄露答案的内容。
- 首页提供计划、继续背词、独立巩固、词表及真实到期。拼写优先恢复原轮次，修改选项只影响新练习。词本管理、筛选、CSV 预览与目标本、自定义词条仍可达。统计保留区间、单指标趋势、日期明细、预测和旧数据表。设置分组并保留备份恢复和更新保护。
- `getHomeReviewForecast()` 以同一个只读事务读取代次、设置、有效词本、成员、背诵卡。固定一次 `readAt` 及其学习日和日界，返回词本、范围、代次、`dueNow` 和 `laterToday`。跨本按成员词标识去重，只计已学背诵卡。精确时点到期优先计入已到期，稍后只计同一学习日。预测失败与学习入口独立。持久代次失配可重新打开首页，原计划和评分仍持有原代次。
- `useModalLayer` 供 ResponsivePanel、Sheet 和 ConfirmDialog 共用。顶层模态接管焦点及双向 Tab，用 `inert` 隔离背景并只释放自己设置的隔离。Escape 只交给顶层，忙碌确认保留关闭限制。关闭后归还触发焦点，触发控件消失时回到存留面板。宽窄转换更新面板模式，现有题目和草稿继续保留。宽屏双栏在没有子模态时可正常交互。

## 缺陷关闭与技术债

| 编号 | 已验证处置 |
| --- | --- |
| UI-P1-1 | 窄屏词表背景评分、宽窄屏嵌套模态背景笔记保存均修复。逐值比较 13 表及代次，背景操作全等，主动保存仅一次笔记写入，主动评分仅一次 Easy |
| UI-P2-1 | 无广播恢复后预测给出重新打开路径，旧计划写入仍拒绝 |
| UI-P2-2 | 原跨页预测改用一致只读快照，评分、恢复、移出、切本、时间与日界竞态均验证 |
| UI-P2-3 | 详情绑定来源词本及当前成员，自主选择加入其他词本 |
| UI-P3-1 | 无法区分的重置及重复任务使用中性文案 |
| UI-P3-2 | 设置深链接返回应用内分类 |

继续登记统计详情同页跳转、长期预测扫描成本、WebKit 偶发离线初始化、查词测试偶发 teardown 回调、SPEC 的旧五入口与现有四入口差异，以及最终主题。尚未交付单独词本导出和学习记录导出，拼写状态重置与跨日背诵逐题时长需先确认契约。

真机待验项目包括 iPhone 与 iPad Safari 及主屏幕安装、前后台及飞行模式冷启动、虚拟键盘和旋转分屏、英美音可用性、系统文件分享与落盘、重装后完整恢复、存储持久化、更新提示及跨版本断点。性能记录带机型、系统版本、词典和用户数据规模。桌面 WebKit 与设备模拟的已跑结果见验收文档。

路线图在用户授权后依 SPEC 第十四节推进。先完成交互、性能、真机与更新验证及使用说明相关决策，再按批准范围组织 5C 及最终设计。词本和学习记录独立导出等候选工作先确认需求和接口。考试资源、真题例句、倒计时及正式发布需另行确认。

## 产物和原证据

以下为交接机器的 `%TEMP%` 相对目录。在不同机器上由留存归档或有权限的历史 Actions 工件恢复，按摘要核对后使用。

| 历史构建 | 产物目录与环境变量 |
| --- | --- |
| 8ef536f | `wordflow-review-bc8562aff0b84d0e8068a4e49a181566/dist`，`WORDFLOW_8EF536F_DIST` |
| c68e674 | `wordflow-pages-c68e674-48307739491/dist`，`WORDFLOW_C68E674_DIST` |
| 2fc2a99 | `wordflow-pages-2fc2a99-bed8b54f42e7441e8c985d9ac15f54ec`，`WORDFLOW_2FC2A99_DIST` |
| d790364 | `wordflow-pages-d790364-48725095810`，`WORDFLOW_D790364_DIST` |
| 3B | `wordflow-4b-pages-3b-48930016254`，`WORDFLOW_3B_DIST` |
| 4A | `wordflow-4b-pages-4a-48964253691`，`WORDFLOW_4A_DIST` |

- 对 8ef536f 按 `src/pwa/legacy-shell.ts` 的固定清单逐个比对 13 个文件的 SHA-256。其他五份先核对原归档 SHA-256，再按 `history-check.json` 验证解包文件，各 26 项。正式产物与旧版业务验证见 [4B 留存构建](docs/phase4-integration.md#留存构建)。
- 本机留存路径以 `C:/Users/Q2415/.codex/visualizations/2026` 为根。原报告和脚本在 `12/14/01a27214-25c2-7033-9f18-f2fa97ac2e03/`，第一轮定向修复与历史产物摘要在 `12/14/WordFlow-PR15-4b7a514/`，独立复验报告在 `12/14/WordFlow-PR15-4b7a514-independent/`。最终开发端报告、日志、逐表摘要与测试库原始快照在 `12/15/WordFlow-PR15-4eb3cba-nested/`。原证据保留原路径，复跑用独立目录。
- 词典来源与授权见 [SOURCE.md](public/dict/SOURCE.md) 和 [ECDICT 许可证](public/dict/ECDICT-LICENSE.txt)。个人备份、用户数据、原始私有需求附件及未授权词典应留在本机。

## Antigravity 开工前必读

1. [AGENTS.md](AGENTS.md)、[SPEC.md](SPEC.md)、[INTERFACES.md](INTERFACES.md)、[PROGRESS.md](PROGRESS.md) 和 [README.md](README.md)。
2. [4B 集成验收](docs/phase4-integration.md)、[阶段 5 UI 与定向复验说明](docs/phase5-ui.md)、[首轮截图](docs/screenshots/phase5-ui/)。
3. 维护数据相关代码前阅读 `src/db/database.ts`、`src/services/data-generation.ts`、`src/services/backup.ts`、`src/services/home-learning.ts`、`src/hooks/useModalLayer.ts` 及对应测试。
4. 拉取 main 时使用 `git pull --ff-only`。新任务从已核实的 main 创建独立分支，经 PR 合并，提交前运行 `npm test` 和 `npm run build`，改动浏览器行为时补跑相关生产 PWA 测试。
