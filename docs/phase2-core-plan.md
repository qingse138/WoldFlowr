# WordFlow 阶段 2 核心开发交接

2026 年 12 月 8 日。核心服务 2A 和 2B 随 `codex/phase2-core` 的草稿 [PR #4](https://github.com/qingse138/WoldFlowr/pull/4) 交付。需求依据 [SPEC 第四至六、八至十、十三节](../SPEC.md) 和 [公共接口约定](../INTERFACES.md)。

## 2B 学习服务交接

| 接入位置 | 服务入口 | 界面处理 |
| --- | --- | --- |
| 首页 | `getHomeLearningData`、`updateDailyRecallPlan` | 显示当前本进度及全局计划。用 `available` 显示实际可学数量，用 `action` 和 `continuation` 控制学习入口。剩余额度为零时可能仍有到期巩固或已计数的重置词可学。编辑时传入页面显示的 `studyDate`，跨日时重新读取。 |
| 普通学习 | `startRecallSession(bookId)`、`getRecallSession`、`resumeRecallSession`、`rateRecall` | 优先恢复当前本与范围的普通会话。最后一个词待巩固时提供明确的继续操作。页面可见期间累计本次展示用时，在评分时提交。 |
| 指定学习与提前复习 | `startSelectedRecallSession(bookId, ids)`、`startRecallSession(bookId, earlyWords)` | 指定词根据卡片自动归类；提前入口接受已学习且未到期的选择。两者在评分历史中带来源，普通预算保持独立。按会话 ID 恢复。 |
| 词表与详情 | `listLearningWords`、`getWordDetails`、`getWordLearningHistory` | 将关键词、排序、筛选、分页一起传给词表服务。详情按精确标识同时获取 `recallCard`、`spellingCard` 和两类分页流水。重置后背诵卡为 `null`，历史独立展示。已熟练用 FSRS `review`，待复习用精确到期时间。 |
| 批量操作 | `copyWordbookWords`、`moveWordbookWords`、`removeWordbookWords`、`previewRecallReset`、`resetWordRecall` | 删除词表成员时只移出当前本。重置确认框说明会清除受影响各本共享的背诵排程和未评分项，使用原预览提交明确确认。历史、个人内容和拼写数据保留。 |
| 总结 | `getRecallSessionSummary` | 新学与复习按词去重、评分分布按提交次数；提前复习是实际复习的子集。会话时长以实际已提交前台时间累计，每次展示上限 60 秒。跨日会话显示整段会话时长和当前学习日计划。 |
| 学习设置 | `getSettings`、`updateSettings` | 使用已有的保持率、日界线与跨本复习字段。已保存的学习日沿用原归属，保持率参与下次调度。 |

应用数据仍用 Dexie v1 和既有持久化类型。会话来源通过服务返回的 `source` 使用，界面将会话 ID 当作不透明字符串。正常首页替换原有学习卡片和重复的导入入口，词本详情继续提供导入，尚无词本时继续引导创建。下一阶段由用户确认后开始界面实现。批量加入拼写练习和拼写状态重置随拼写阶段评审。

### 2B 验证

- 保留 2A 的 175 项测试，补充 18 项业务回归，全套 193 项通过。覆盖并发更新部分目标、跨日编辑、额度为零时选词、状态读取、跨页筛选排序、历史分页、重置预览失效与事务回滚。生产构建通过，主 JS 约 501 kB，沿用既有体积提示。
- WebKit 27.2 上的 3 项原有生产构建界面测试通过，覆盖含离线恢复的阶段 1 流程。既有双标签页与 IndexedDB 冒烟通过。2B 服务另用生产格式模块验证跨标签页首页、词表、零日额度的指定词评分及确认式重置，重置后的历史与原日计划完成量均可读取。真机验证、前端实际前台计时交互和 PWA 离线启动随各自阶段完成。

### PR #4 审查后的接入约定

- 普通日计划按学习日、词标识和任务去重。到期的新词巩固继续显示为 `new`，当天已经完成的复习再次到期仍显示为 `review`。使用服务返回的 `task` 渲染。跨日恢复可能重分类计划待办，提交旧展示若返回 `stale-operation`，按会话 ID 重新读取。Again 的会话内间隔巩固继续使用显式暂停与恢复流程。
- 确认重置后刷新首页、受影响词本、当前卡片和历史。当天普通新词已计数时可以再次学习，日计划完成量保持原值。按会话总结的去重数量和按日计划的去重数量各自使用服务返回值。
- 使用生产格式服务模块在桌面 WebKit 27.2 运行 4 项真实 IndexedDB 专项验证，覆盖同日分钟级巩固、零日额度重学、重开断点、跨标签页共享词重置及指定词／提前复习／跨日归属。双标签页重复提交冒烟继续验证只写一次流水。

## 2A 实施与验收

学习算法、队列、会话及原子评分已实现。下方依赖调查、待确认事项及顺序保留准备阶段记录。接入以 2B 交接和 [背诵服务契约](../INTERFACES.md) 为准。

| 模块 | 已实现的行为 |
| --- | --- |
| 调度器 | `src/lib/fsrs.ts` 显式创建 FSRS-6、Date、无 fuzz 实例。沿用库默认权重和学习步长。四种库状态使用 v1 字段往返；`elapsedDays` 保存前后两次评分的库日差，首次为零，负差按零计。新卡可提取性返回 `null`。后续拼写可复用同一适配层。 |
| 学习日和配额 | 每次操作从 Clock 取一次时间。默认本地 04:00 切换，夏令时重叠取首次边界，缺失边界按跳时长度顺延。FSRS 到期判定为 `dueAt <= 当前时刻`。暂定目标及计数策略集中在 `src/lib/recall-policy.ts`。按日索引读取背诵流水，以任务类型和 WordId 去重，目标调整后保留实际完成量。 |
| 队列 | 当前本新词按导入位置排列，再取正常到期词。按可提取性、到期时间、WordId 排序。跨本仅扩大正常复习的有效成员集合。主动提前复习限所选当前本成员，独立标记和计数。 |
| 会话恢复 | 持久化队列前缀是已评分位置，后缀是待办。Again 再插入，巩固到 Good/Easy 为止。单词独剩且会造成连显时暂停。成员变化后按有效成员、到期状态及剩余额度修剪未作答项，并优先维持三个不同词的间隔。调小目标保留已开始的巩固任务。跨日续原队列，新到期候选在新建会话时选择。 |
| 原子评分 | 先在事务外等待调度器，再在同一 Dexie 写事务内读取设置、起始本、范围、成员、会话和卡片，核对展示标识。背诵卡、评分流水、时长及位置一起提交。现有流水主键保存操作标识；同一请求重试返回原流水。事务读写表不含拼写卡及其流水。 |

- 卡片 `firstLearnedAt` 取首次有效评分时刻。`learningCount` 记录 new 类实际评分次数，`reviewCount` 合计普通和提前复习评分次数。流水保留每次评分和原任务类型。会话 `studyDate` 取开始日，每条流水取实际评分时的学习日。调整日界线或设备时区后，旧流水仍保留原归属。
- 恢复按起始本和范围隔离。切本或切换跨本开关时暂停原普通会话，切回可继续。删除起始本后按 ID 读取可见 `book-deleted`，已提交的历史仍可统计。单纯移出成员只影响剩余候选，在其他现存本仍有成员的跨本复习词可继续。
- 数据库沿用 Dexie v1 原表、索引及 `src/types/index.ts` 持久化类型。完整每日计划管理、词表与总结、页面接入及拼写留待相应阶段。
- 本地 `npm test` 通过 26 个文件、175 项，原有 142 项覆盖完整保留。新增 11 项 FSRS 与日界线、5 项队列、17 项会话与事务测试。`npm run build` 通过，主 JS 仍有约 501 kB 的体积提示。
- `node scripts/smoke-fsrs.mjs` 独立构建生产格式的算法和服务模块。Windows 上的 WebKit 27.2 禁用全局 Temporal 后完成四档预览、评分、状态还原和可提取性计算。同一浏览器上下文中两个标签同时评分，刷新后真实 IndexedDB 中为 1 条流水、1 次卡片更新，会话位置 1 且已完成。此次浏览器验证环境为桌面 WebKit。

## 依赖与兼容性

- npm `latest` 为 `ts-fsrs@6.0.1`，已按精确版本写入 `package.json`，锁文件同时固定其唯一运行时依赖 `@open-spaced-repetition/srs-kit@1.0.1`。两者分别为 MIT、BSD-3-Clause，已核对安装包的 `LICENSE`。直接依赖授权已登记到 README。[npm 元数据](https://www.npmjs.com/package/ts-fsrs/v/6.0.1) · [官方 6.0.1 发布说明](https://open-spaced-repetition.github.io/ts-fsrs/updates/fsrs/6.0.1)
- 库要求 Node.js ≥ 24.0.0，本机 Node.js 24.16.0 满足项目和库的要求。包随 ESM 提供 `dist/index.d.mts`，另有 CJS 和配套声明。TypeScript 7.0.2 的原应用配置直接导入时出现 `TS2503: Cannot find namespace 'Temporal'`，因为根声明还导出了 Temporal chrono。应用及测试的 `lib` 已加入 `ESNext.Temporal`，编译目标仍为 ES2022。该调整只加载类型声明。[官方安装说明](https://open-spaced-repetition.github.io/ts-fsrs/guide/quick-start#installation) · [TypeScript Temporal 声明](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html#temporal-types)
- 临时探针使用应用和测试的严格配置成功编译了实际库导入。Node.js 24.16.0 下禁用全局 Temporal 后，仍成功执行 `DefaultScheduler` 的 `Date` 路径，验证新卡、四档预览、评分、转入重学及数值可提取性。探针未入库。本分支的生产应用尚未导入该库，实际浏览器集成和打包由阶段 2A 验证。

## 已安装的 v6 接口

声明以 `node_modules/ts-fsrs/dist/index.d.mts` 中的 `DefaultSchedulerOptions`、`DefaultSchedulerCard`、`DefaultSchedulerCardInput`、`DefaultSchedulerRevlog` 和 srs-kit 的 `SchedulerCore`、`ModelCore` 为准。下列调用使用基于 `Date` 的默认调度器。

| 用途 | 调用及返回 |
| --- | --- |
| 创建与配置 | `await DefaultScheduler({ version: 'FSRS-6', desiredRetention })` 返回独立实例。省略 `version` 会默认使用 FSRS-7。 |
| 初始化 | `scheduler.newCard({ cardId, now })` 返回 `New` 卡，`lastReviewAt` 为 `null`，`dueAt` 取初始化时刻。传入稳定的卡片标识。 |
| 评分预览 | `scheduler.preview({ card, now })` 返回四档 `{ grade, card, revlog }` 的惰性可迭代结果。 |
| 确定评分 | `scheduler.review({ card, grade, now })` 同步返回 `{ card, revlog }`。`card` 是评分后生成的新卡片对象。流水中的 `dueAt` 和 `lastReviewAt` 属于评分前，`reviewTime` 是这次的评分时刻。 |
| 可提取性 | 对已学习卡，用 `scheduler.chrono.difference(lastReviewAt, now)` 取得经过天数，再用同一模型的 `scheduler.model.forgettingCurve(memoryState, elapsedDays)` 得到 0–1 的数值。沿用库的时间单位，处理负时间差及缺失上次评分。未评分卡走新词分支。 |
| 间隔与回滚 | `scheduler.nextInterval(memoryState, retention, { card, grade, elapsedDays })` 读取评分后记忆状态的间隔策略，完整调度用 `review`。精确 `scheduler.rollback({ card, revlog })` 需要保留原始库快照。 |

旧版根导出 `createEmptyCard` 和 `fsrs()` 已弃用，旧调度器仍有 `repeat`、`next` 和 `retrievability`。v6 已移除 `get_retrievability`，`DefaultScheduler` 实例通过 `model.forgettingCurve` 计算。上游资料见 [Scheduler 接口](https://open-spaced-repetition.github.io/ts-fsrs/api/ts-fsrs/scheduler)、[状态转换](https://open-spaced-repetition.github.io/ts-fsrs/guide/state-transitions)和[忘却曲线](https://open-spaced-repetition.github.io/ts-fsrs/guide/migration#migrate-retrievability-calls)。

- 评分映射为不认识 `Rating.Again = 1`、模糊 `Hard = 2`、认识 `Good = 3`、熟练 `Easy = 4`。`Grade` 只接受这四档。卡片状态为 `State.New = 0`、`Learning = 1`、`Review = 2`、`Relearning = 3`。默认调度下后两种学习中的状态 `Learning` 与 `Relearning` 均对应 `scheduleStatus: 'learning'`，`New` 和 `Review` 分别对应 `'new'` 和 `'review'`。
- 短期步骤及最终间隔共同决定状态。探针中 FSRS-6 新卡评 Good 进入 Learning，Easy 进入 Review，Review 卡在到期时评 Again 进入 Relearning。应用会话的完成条件和重复插入独立处理。
- 期望保持率读取 `AppSettings.desiredRetention`（默认 0.9，可调 0.80–0.95）。`DefaultScheduler` 还接受模型专属 `weights`、`enableShortTerm`、`learningSteps`、`relearningSteps`、`graduatingInterval`、`allowModelOverride`、`enableFuzz`、`maximumInterval`、`clearStatsOnForget`。建议先用 FSRS-6 内置权重、默认学习步长 1 分钟和 10 分钟、重学 10 分钟、关闭 fuzz。保持率变化时为后续调度取该设置对应实例，批量重排已保存到期时间另行定义。[默认参数](https://open-spaced-repetition.github.io/ts-fsrs/guide/scheduler/default-scheduler)

## 现有数据结构与缺口

| 模块 | 现有能力 | 阶段 2 需要补齐或确认 |
| --- | --- | --- |
| `RecallCard` | 全局 `wordId` 主键，跨单词本共享。保存 `firstLearnedAt`、`learningCount`、`reviewCount`，按 `fsrs.dueAt` 查询到期，与拼写卡存储隔离。 | 明确首次学习和已熟练口径，以及重复评分对产品计数的影响。阶段 1 的基础统计依赖 `firstLearnedAt !== null`。 |
| `RecallReview` | 记录词、会话、学习日、评分时刻、任务类型和评分。已有按词、会话及学习日的索引，可汇总计划完成量和会话评分分布。 | 流水没有原始 FSRS 快照、单词本归属或逐卡时长。当前可用会话的起始本、范围和累计时长。若需要精确撤销或更细的归属与时长统计，先验证现有字段能否支撑。 |
| `FsrsCardState` | 保存稳定性、难度、到期、上次评分、状态、步数、天数与计数，可承载 FSRS-6 记忆数据。 | 用 `wordId` 还原 `cardId`，Unix 毫秒和 `Date` 双向转换，字符串状态映射为 `State`，默认 `scheduleStatus` 可由状态还原，`learningSteps` 对应 v6 的单个 `learningStep` 索引。v6 新卡和评分后的卡片输出均无 `elapsedDays`，保留旧字段时需明确用同一 chrono 计算的口径。 |
| `LearningSession` | 保存起始本、范围、模式、状态、学习日、带任务类型的背诵队列、位置、各时点和累计前台时长。已有按模式、范围、起始本与更新时间恢复会话的索引。 | 确定队列中重复词、计划修改、成员变更、跨日和书本切换的恢复行为。原子评分可先用会话位置、状态和现有流水主键防止重复推进。 |
| `DailyPlan` | 以学习日为主键，保存新词、复习、拼写目标。完成量可由流水单独汇总，因此改小目标可保留实际完成记录。 | `defaultDailyTargets` 当前为 `null`。待确认默认值、完成数量的去重和跨词本归属。 |
| `Clock` 与设置 | `clock.now(): Date` 提供可测试时间。设置已有 04:00 默认日界线、跨本复习开关和保持率校验。 | 补设备本地学习日策略，覆盖边界点、夏令时和时区变化。写入时保存最终 `studyDate`。库的 FSRS-6 `dateChrono` 经过天数使用 UTC 日历日差，与产品学习日独立。 |

源码见 [学习类型](../src/types/index.ts)、[Dexie v1 索引](../src/db/database.ts)、[时钟](../src/lib/clock.ts)和[设置服务](../src/services/settings.ts)。学习日与库时间单位见 [dateChrono](https://open-spaced-repetition.github.io/ts-fsrs/guide/chrono/date)。

建议用 **ts-fsrs 6.0.1 + FSRS-6 模型**。选择 FSRS-7 需额外持久化 `stabilityFast` 并定义模型版本及权重归属，已有学习数据的切换需要从完整流水重建记忆。若阶段 2A 发现必须修改公共类型或数据库结构，先按协作规则取得用户确认；数据库结构变更使用 Dexie 版本迁移和旧版数据测试。[上游模型迁移说明](https://open-spaced-repetition.github.io/ts-fsrs/guide/migration)

## 算法边界与待确认事项

- 库负责调度和记忆状态。应用每次操作从 Clock 获取一次时间，显式传入库。设备本地学习日决定计划和流水归属；保留库返回的精确到期时间。确认当天列表的到期截止是查询时刻还是学习日末，以及时区或日界线调整后已保存学习日和跨日会话如何处理。
- 新词来自当前本。跨本开关只扩展到期复习范围，候选按 `WordId` 去重。到期候选超过额度时可提取性低者优先，相同时按到期时间先后。到期不足展示实际数量，剩余到期词保留。提前复习由用户明确发起。待确认孤立历史卡是否进入跨本范围，以及提前复习、手选学习和切换词本时如何计入日计划。
- 会话内 Again 的重现遵循 SPEC 第五节。完整队列应能隔开至少 3 个其他词，末尾不足时可缩短但同词不能连续。待确认只有一个词可展示时的处理，以及 Again 后 Hard 的继续排队和去重口径。会话进度、首次学习、熟练状态以及总结的新学和复习数应采用确认过的口径。
- 评分时持久化更新后的卡、流水和会话推进，按实际提交结果统计。需覆盖事务回滚、重复点击、跨标签页提交、删除起始本或移出成员后恢复。FSRS 异步实例初始化应在 Dexie 写事务外完成，事务内读取最新卡片和会话。
- 确认新词、复习、拼写的默认目标。阶段 2 提供背诵核心能力，拼写训练和独立计划按阶段 3 交付。

## 建议实现顺序

1. 确认上述产品口径，先验证 Clock、本地学习日和 FSRS-6 持久化往返。用固定时钟覆盖日界线附近、短期步骤、四档评分及可提取性排序输入。
2. 实现每日计划、完成量查询和候选选择。验证目标调低、到期不足、跨本去重、逾期保留与主动提前复习。
3. 接通会话创建、检查点恢复、Again 重现和评分事务。验证更新原子性、并发防重、跨日恢复，以及背诵与拼写互不影响。
4. 提供总结、首页数据和完整词表服务。现有 `listWordbookWords` 可读成员与两类卡片，词表的全量筛选与排序需先于分页。按协作规则与界面实现方对齐服务契约。
5. 阶段 2 前端接入时，正常首页移除重复的「导入单词」入口，替换为正式学习卡片，包含进度、词表、今日新词与复习的可编辑计划以及「开始学习」。单词本详情继续提供导入，无单词本时继续引导新建。[首页入口](../src/pages/HomePage.tsx) · [单词本详情](../src/pages/WordbookDetailPage.tsx)

## 基线验证

- `npm test` 通过 22 个文件中的 142 项测试，测试文件和 PR #3 合并基线一致。覆盖词典构建和校验、导入续传与离线回退、词条身份及个人内容保护、单词本与导入服务、设置及阶段 1 界面。学习相关覆盖为双卡隔离和到期索引、已保存会话检查点的恢复查询、评分流水时间序及注入时钟。学习日边界、真实背诵流程恢复和评分事务由阶段 2A 补测。
- `npm run build` 通过三套 TypeScript 检查及 Vite 构建。主 JS 500.86 kB（gzip 154.86 kB），有与 PR #3 一致的体积提示。这轮验证范围为 Vitest 和生产构建，Playwright E2E 沿用阶段 1 的验证记录。
