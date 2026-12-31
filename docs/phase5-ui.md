# WordFlow 第一轮界面与信息架构

基于 `b99b0280d27148a79142e3c611d28eb13466af18` 的体验版。以用户确认的 Astra 七页方案、补充说明和随附 HTML 为参考，取其信息顺序、字号层级和布局。沿用绿色和现有浅色、深色、跟随系统选项。所有数量和日期均由当前设备上的学习记录计算。

## 如何使用

- 底部依次为学习、拼写、单词本、统计。查词和设置移到页首。宽度从 960 CSS 像素起，四个入口移到左侧。窄分屏恢复单栏。原有散列路由继续可用。
- 首页从当前词本开始。点击「调整计划」、新词数、可复习数，或从拼写和设置进入同一个计划编辑器。三个字段各自显示已完成量和目标。一次只保存所选项目，仍按学习日、跨词本共享。跨日保留草稿并要求再次确认。独立巩固、指定词和提前复习断点仍有各自入口。
- 首页以可用任务数为准。未学成员都能进入队列时，超出的当日重复任务单列为到期巩固。重置保留当日额度记录，无法准确拆分时只显示「新词任务可学」。这些任务属于普通背诵，与「今日巩固」的独立轮次分开。
- 「当前可复习」来自实际背诵队列，受计划和已完成记录约束。「已到期」和「今天稍后」是卡片排程。两项排程都由一次只读事务计算。当前本只计本内成员，跨本按现存词本成员去重，均仅计已学背诵卡，使用同一时刻与学习日边界。预测单独异步读取，失败不阻塞开始背词。
- 拼写先展示当前词本的未完成轮次。继续按钮只恢复选中的原断点。新练习可展开两种题型、五种范围、数量和手动选词，支持显式沿用最近可读的未完成轮次配置。总结页再练沿用原配置。旧轮次缺少选词范围时直接说明，避免把当前选项误当成旧配置。未新增历史偏好存储。
- 单词本显示当前词表，按书名进入其他词本仅浏览。导入页显示目标，切换浏览目标时先撤下原词本的操作区。保留编码、选列、预览、重复项、成员批量操作、选词训练、重置及自定义词。保留原筛选、排序和搜索。一级词表打开词条时同时记录 `book` 和 `word` 参数，二级词表沿用路径中的词本 ID，词表保持挂载，窄屏覆盖、宽屏并排。独立词条链接仍可打开。
- 设置按学习、数据、软件分组。详情使用 `panel` 参数，宽屏可边看分类边改设置。「展开全部设置」保留同时查看更新保护和备份进度的途径。关于、备份及离线词典页支持复制显示的信息。应用更新、保护文件、确认保存和最终替换继续使用原流程。
- 正式背诵、巩固及拼写隐藏全局导航。背诵词表只列当前和已答过的词，避免提前展示后续题目。窄屏使用抽屉，宽屏使用可收起的右栏。翻面后长释义独立滚动，保留英美音、笔记和详情。评分失败可在当前题重试，已保存后的读失败只重读。发音组件继续按展示操作隔离。
- 拼写保留提示、反馈后显式继续、发音错误和 15 秒超时恢复。输入时依据可视视口调整滚动，优先保留输入框和提交按钮，旋转和分屏不会重建题目。巩固沿用专注布局，使用独立断点、评分、重现和总结。

## 统计口径

首屏显示选定区间、新学、复习、拼写、有效时长、连续学习和趋势。支持 7 天、30 天、90 天、全部。区间词数直接取服务的区间去重结果。趋势图用可聚焦的日期按钮和 CSS 柱形，每次显示一个指标。点击日期可读同一天的四项数据。长区间保留原来的 14 天分页，与下方数据表使用同一组日期。小屏可横向查看完整表格。

详细统计保留每日数量与时长、巩固次数和评分、累计历史、当前成员、区间历史、各词本进度。部分时长缺失时标注已知部分，无法按日归属的历史用时不摊到各天。未来预测可在前 7 天、完整 30 天间切换。订阅、失败重读、范围往返和恢复期间的过期结果隔离均沿用原机制。

## 范围与暂缓事项

经用户批准新增一个只读服务 `getHomeReviewForecast`，未改动既有服务签名、公共类型、数据库、调度器、备份格式、Service Worker 或项目依赖。保留 FSRS-6、ts-fsrs 6.0.1、Dexie v3、原生版本 30、备份 v4、13 张用户逻辑表和代次检查。评分和轮次沿用原 operationId 和 requestId。没有增加考试资源、真题、倒计时或演示数据。最终主题、图标、全局性能重构和正式发布留待后续确认。

## 生产构建截图

执行 `npm run build` 后运行 `node e2e/phase5-screenshots.mjs`。在全新 Chromium 上下文中经真实界面创建临时词本，从随应用分发的 ECDICT 匹配 12 词，实际评分、退出、续练并保存 PNG。只提交截图和脚本。表中尺寸为 CSS 像素。

| 页面 | 手机 390 × 844 | 平板竖屏 820 × 1180 | 平板横屏 1180 × 820 | 电脑 1440 × 900 |
| --- | --- | --- | --- | --- |
| 学习 | [390x844](screenshots/phase5-ui/390x844-home.png) | [820x1180](screenshots/phase5-ui/820x1180-home.png) | [1180x820](screenshots/phase5-ui/1180x820-home.png) | [1440x900](screenshots/phase5-ui/1440x900-home.png) |
| 调整计划 | [390x844](screenshots/phase5-ui/390x844-plan.png) | — | — | — |
| 背诵 | [390x844](screenshots/phase5-ui/390x844-recall.png) | [820x1180](screenshots/phase5-ui/820x1180-recall.png) | [1180x820](screenshots/phase5-ui/1180x820-recall.png) | [1440x900](screenshots/phase5-ui/1440x900-recall.png) |
| 翻面评分 | [390x844](screenshots/phase5-ui/390x844-meaning.png) | [820x1180](screenshots/phase5-ui/820x1180-meaning.png) | [1180x820](screenshots/phase5-ui/1180x820-meaning.png) | [1440x900](screenshots/phase5-ui/1440x900-meaning.png) |
| 本轮词表 | [390x844](screenshots/phase5-ui/390x844-round-list.png) | [820x1180](screenshots/phase5-ui/820x1180-round-list.png) | [1180x820](screenshots/phase5-ui/1180x820-round-list.png) | [1440x900](screenshots/phase5-ui/1440x900-round-list.png) |
| 今日巩固 | [390x844](screenshots/phase5-ui/390x844-consolidation.png) | [820x1180](screenshots/phase5-ui/820x1180-consolidation.png) | [1180x820](screenshots/phase5-ui/1180x820-consolidation.png) | [1440x900](screenshots/phase5-ui/1440x900-consolidation.png) |
| 拼写入口 | [390x844](screenshots/phase5-ui/390x844-spelling.png) | [820x1180](screenshots/phase5-ui/820x1180-spelling.png) | [1180x820](screenshots/phase5-ui/1180x820-spelling.png) | [1440x900](screenshots/phase5-ui/1440x900-spelling.png) |
| 拼写答题 | [390x844](screenshots/phase5-ui/390x844-question.png) | [820x1180](screenshots/phase5-ui/820x1180-question.png) | [1180x820](screenshots/phase5-ui/1180x820-question.png) | [1440x900](screenshots/phase5-ui/1440x900-question.png) |
| 单词本 | [390x844](screenshots/phase5-ui/390x844-books.png) | [820x1180](screenshots/phase5-ui/820x1180-books.png) | [1180x820](screenshots/phase5-ui/1180x820-books.png) | [1440x900](screenshots/phase5-ui/1440x900-books.png) |
| 词条双栏 | — | — | [1180x820](screenshots/phase5-ui/1180x820-word.png) | [1440x900](screenshots/phase5-ui/1440x900-word.png) |
| 统计 | [390x844](screenshots/phase5-ui/390x844-statistics.png) | [820x1180](screenshots/phase5-ui/820x1180-statistics.png) | [1180x820](screenshots/phase5-ui/1180x820-statistics.png) | [1440x900](screenshots/phase5-ui/1440x900-statistics.png) |
| 设置 | [390x844](screenshots/phase5-ui/390x844-settings.png) | [820x1180](screenshots/phase5-ui/820x1180-settings.png) | [1180x820](screenshots/phase5-ui/1180x820-settings.png) | [1440x900](screenshots/phase5-ui/1440x900-settings.png) |
| 规则双栏 | — | — | [1180x820](screenshots/phase5-ui/1180x820-rules.png) | [1440x900](screenshots/phase5-ui/1440x900-rules.png) |
| 深色首页 | [390x844](screenshots/phase5-ui/390x844-dark-home.png) | — | — | [1440x900](screenshots/phase5-ui/1440x900-dark-home.png) |
| 深色背诵 | [390x844](screenshots/phase5-ui/390x844-dark-recall.png) | — | — | [1440x900](screenshots/phase5-ui/1440x900-dark-recall.png) |

脚本检查根页面横向溢出、翻面前隐藏释义、长释义滚动时评分位置、抽屉关闭后焦点、练习选项复用与原轮次续练、日期预测表和深色模式。拼写额外在 844 × 390 与 375 × 390 间调整视口，检查输入、提交按钮和键盘 Enter。截图环境没有本地英美音语音包，页面保留实际提示。模拟视口和桌面 WebKit 无法代替 iPhone 真机键盘、语音、分享、文件落盘及重装恢复验收。

## 测试记录

以下均为本地执行。保留原业务断言，按新导航、计划入口、词条详情和历史构建区分定位。普通 Playwright 覆盖 WebKit 与 Edge 全量词典。双端 PWA 使用 `playwright.pwa.config.ts`，提供 [4B 所列的六份历史产物](phase4-integration.md#留存构建)，其中 8ef536f 的 13 份文件摘要均已核对。

| 执行 | 实际结果和处理 |
| --- | --- |
| 第一批 | Vitest 首次 340 通过、2 失败，构建首次导入语法错误。修正后 342 通过，Chromium 拼写 3 通过。提交前复跑 341 通过、1 失败，等待保存后关闭弹窗再进入下一项，最终 342 通过且构建通过。 |
| 第二批 | Vitest 首次 341 通过、1 失败，错误的测试导入路径也导致类型检查失败。修正后 343 通过且构建通过。Chromium 统计 8 通过、2 项并行构建冲突，单独复跑 2 通过。 |
| 普通 Playwright | 首跑 5 通过、1 失败。修正快速切换浏览词本时旧导入按钮仍可点击的问题，新增目标核对。原失败用例 1 通过，之后两次全套各 6 通过。 |
| 第三批 | 新增跨本预测去重与到期切换验证，Vitest 344 通过，构建通过。生产截图脚本通过。 |
| Chromium PWA | 首轮 93 通过、1 失败，c68e674 仍使用「继续学习」。第二轮 93 通过、1 失败，8ef536f 缓存回退场景仍使用「开始学习」。按构建区分按钮定位，保留原迁移、回滚和缓存校验。第三轮全量 94 通过，0 失败，0 跳过。 |
| 生产构建额外检查 | 断网后使用 320 × 568 窗口和长词本名检查首页、词本、拼写、统计、设置及三个设置详情，8 页均未发生整页横向溢出。词条返回保留搜索和未学习筛选，滚动位置前后均为 1152 像素。翻面后依次切换到 320 × 568、844 × 390、960 × 540、1366 × 768，评分按钮始终可见，评分后进入下一词。 |
| WebKit PWA | 全量首轮 90 通过、4 失败、0 跳过。c68e674 旧版按钮定位更正后单独 1 通过。巩固退出再进入时发生 1 次超时，将初读的忙碌状态从首帧设为真。另 2 项在设置页等待离线资源准备超过 15 秒，原因未确定。全量结束后 3 项巩固按原断言及超时复跑，3 通过。 |

原 342 项 Vitest 保留，新增词条返回和跨本预测 2 项。上表所有执行均无跳过。WebKit 全量耗时约 36 分 27 秒，执行过程中有界面微调和旧版定位修订。首跑和定向复验合计覆盖全部 94 个用例，未再跑第二次 WebKit 全量。桌面 Chromium 全量末轮和截图验证使用修订后的界面。

## PR #15 独立审查定向修复

以下记录从 `f60da4e9bb6a81af7e642bb0466d72c37faee5b9` 出发，与上面的三批开发结果分开。原审查报告和复现脚本只读，复现使用临时副本。

| 编号 | 处理与复验 |
| --- | --- |
| UI-P1-1 | 窄屏词表和词条详情使用带名称的模态对话框。对各层背景兄弟元素设置 inert，保留抽屉遮罩的关闭操作，Tab 双向循环，Escape 或显式关闭后回到触发控件。宽屏解除隔离，保留同一个内容实例。巩固没有本轮抽屉，无全局评分快捷键。 |
| UI-P2-1 | 预测快照携带持久代次，交付前再核对当前持久代次。代次失配时保留旧页面和草稿，提示在新页面打开首页。未刷新任何写意图的代次。正常与隔离广播各经过三轮 30 秒模拟时钟和前台刷新，旧计划真实保存被拒绝，恢复后的 13 表及代次不变。 |
| UI-P2-2 | 经批准新增 [getHomeReviewForecast](../INTERFACES.md)，两种范围共用同一算法。只读事务内固定时刻、词本、学习日、成员和卡片。小集合直接按键取卡，超过 64 个成员按唯一主键分批扫描卡片，不按到期时刻翻页。不读词典、拼写或历史评分。 |
| UI-P2-3 | 词表详情按来源词本及单词的组合键核对成员。只读取既有只读预览的 missing 字段，不保留重置凭据。切本不改变浏览来源，删除、移出和无来源的旧链接明确提示。加入其他词本须主动选择，独立查询仍可直接加入当前本。 |
| UI-P3-1 | 当日重置后目标为零仍保留入口，真实题目为新词。普通当日重复仍可识别并进入。 |
| UI-P3-2 | 设置仅在分类首页主动进入时标记返回来源，切换分类保留该标记。直接深链和无来源的缩窄窗口返回应用内分类首页。 |

### 证据与验证范围

- 两端在基线 390 × 844 的抽屉内按 Shift+Tab、空格均新增 1 次 Easy，改写背诵卡、评分和会话。WebKit 基线两次词典初始化超时、一次分片校验不匹配，改用真实分片子集与匹配清单后复现，生产脚本不变。修复后的测试读取真实 IndexedDB，核对键盘序列、焦点尝试、鼠标或触屏遮罩、宽窄切换前后的全部 13 表和持久代次。关闭后主动评分只允许上述三表变化、同一会话推进一题且只有 1 次 Easy。
- Chromium 基线副本实测 1001 个稍后到期成员触发 3 次分页事务，分别 67、62、58 毫秒，包含页面启动共 408 毫秒。每页都读取 1006 张背诵卡和 1006 张拼写卡。两页间评分时短暂显示到期 1、稍后 1000，刷新为 0、1001。隔离广播恢复时短暂显示 0、502，刷新为 1、501。移除成员和跨过到期时刻也复现。上述数字仅代表这次基线测量。
- 提交前原 344 项 Vitest 两轮均通过，生产构建通过。普通 Playwright 首跑 6 通过。定向分组首跑 P1 双端各 2 通过，恢复、重置和设置双端各 3 通过。来源词本首跑 Chromium 1 失败，选择器将 option 当成 button，改正定位后双端各 1 通过。收紧持久代次检查、成员核对和轮询断言后，两端各 6 项定向回归再次全部通过。以上无跳过。生产截图脚本写至独立临时目录通过。
- 接入只读服务后原 344 项通过。增加一次时钟采样、日界、去重、无当前本及代次的契约测试后 345 项通过，构建通过。生产浏览器测试按真实逻辑表独立复算预期。延迟原生事务完成后的交付，允许另页真实写入，核对整个结果属于变更前或变更后，并验证刷新后收敛。中止预测事务时主入口可用。恢复后不展示旧快照。两端分别以 501 和 65 张稍后到期卡执行交付竞态，均进入批量读取分支。
- Chromium 旧实现稳定数据首跑 1 通过。接入服务后密集数据和并发两项共运行四轮，每轮 1 通过、1 失败。依次修正未完成的旧学习轮次、日界变化已经触发新快照时误要求旧值、恢复后仍在设置页、暂停模拟时钟阻断页面初始化。使用相同数据口径，改为两次进入首页之间增量准备数据。最终定向 8 通过，0 失败，0 跳过。
- WebKit 旧实现 499 条等待 45 秒超时。新实现首轮推进到下一批造数时超过 240 秒总预算。保留各批 45 秒展示断言，改为增量造数，整套密集测试预算 480 秒。增量准备后密集用例复跑 1 通过，包含全部六个边界、越过到期时刻、空词本和跨本去重。独立并发用例首轮 1 通过。各轮无跳过。
- 生产构建从真实 IndexedDB 取数，按 499、500、501、999、1000、1001 个同一时刻稍后到期的成员依次观测。单次预测只读事务从创建到原生完成，Chromium 分别用时 16、14、15、28、35、30 毫秒，Windows WebKit 分别为 93、94、94、111、111、109 毫秒。每个点记录一次，不含前置首页队列读取和渲染，不能直接当作整页延迟。密集分支扫描现存背诵卡的长期成本仍需跟踪。
- `playwright.pwa.config.ts` 仅注册 `phase5-ui.spec.ts`，保留原每端 94 项。固定提交的完整运行及 CI 按 SHA 单独报告，不与提交前运行累计。六份历史构建已再次校验，8ef536f 的 13 个固定摘要、另外五份归档与各自 26 个文件均匹配。
- 继续登记统计详情同页跳转、长期预测查询成本、WebKit 离线资源初始化偶发异常、iPhone 真机验收和最终主题设计。本次不进入 5C，不合并或部署。

## P1-1 嵌套模态定向验收

2026-12-15，针对 `4b7a514aa41bb06c63ed3d624923ff849f368977` 的独立复验。仅处理嵌套弹窗的键盘和指针隔离，不重开已关闭的五项，不调整布局、持久化、预测、调度或其他公共接口。

- **反例**　在 1180 × 820 的词条双栏保留笔记草稿，用 Enter 打开目标词本选择器。原脚本副本在 Chromium、桌面 WebKit 各复现一次。两次 Shift+Tab 后焦点落到背景的「保存笔记」，空格只改写 wordNotes，选择器仍开着。独立复验目录中的报告和证据共 27 份，逐个比对 SHA-256 均未变。
- **隔离**　ResponsivePanel、Sheet 和 ConfirmDialog 共用 `useModalLayer`。最上层决定焦点范围和背景隔离。按祖先路径更新 inert，保留上下层共同需要的隔离，只移除自身设置的属性。宽窄切换只更新面板模式，不重新排列层次。最后一层关闭后释放监听和隔离。
- **交互**　选择器打开时聚焦首个选项，确认框优先聚焦取消。Tab 双向循环，Escape 仅交给顶层，忙碌状态保留原关闭限制。词条页在指针操作时也明确聚焦触发按钮，关闭后归还焦点。若确认删除使按钮消失，焦点回到存留面板。宽屏无子层时继续允许两栏交互。
- **持久证据**　用原脚本的临时副本固定原始两次 Shift+Tab 和空格。两端每一步焦点均在选择器内。再次打开并点击保存按钮实际坐标，命中遮罩。键盘与坐标点击前后逐值核对 13 张用户逻辑表，均无变化，原生版本 30、代次 0。生产构建自动化另用两个词本，监测提交完成的笔记 put 次数。关闭后主动保存一次只改 wordNotes，主动加入只新增指定目标的一条成员。原背诵反例仍无背景评分，主动评分仅一次 Easy，推进原会话一题。
- **测试范围**　`e2e/phase5-ui.spec.ts` 的四项 P1 覆盖 390 × 844 和 1180 × 820、子层打开时双向调整尺寸、外层焦点尝试、草稿及题目保留、遮罩、取消与 Escape、关闭后的焦点和 inert 清理。用原生测试库写锁保持删除笔记确认框忙碌，确认 Escape 和遮罩均不能绕过保护。词条删除在确认框取消，验证未写入。锁工具仅在测试侧扩充可锁定的表名。
- **提交前运行**　新增两项双端首跑 1 通过、3 失败，均为关闭时焦点未归还，分别涉及 Chromium 遮罩及 WebKit 指针打开。修正后含原抽屉的双端四项各通过，补强焦点断言后再跑两端各 4 通过。Vitest 345 通过，生产构建成功。上述执行均无跳过。
- **关联回归**　Chromium 先行验证 6 项通过。补强后共享组件用例在 Chromium 和 WebKit 各 6 通过，覆盖每日计划、选择目标本、旧删除确认、恢复期间更新保护、写入期间更新保护和更新确认。普通 Playwright 6 项通过，涵盖笔记清理、移动确认和学习闭环。上述均为提交前单独运行，0 失败、0 跳过。本轮不复跑五项已关闭缺陷的全套历史反例，Windows WebKit 也不代表 iOS 真机。

## 阶段五：学习统计模块信息架构与交互完善验收

2026-12-15，基于最新 `main`（`dbeb4f55cbd0e1cdb07b2429cb57813c4418c8b2`，PR #17 已合并）在独立分支 `ag/statistics-ui-refinement` 完成统计模块重构。完全复用既有 `getLearningStatistics` 与 `subscribeLearningStatistics`，未修改统计计算口径、学习日归属、FSRS-6、Dexie v3、备份格式 v4、公共类型、`INTERFACES.md` 或 `runDataWrite` 代次机制，未引入图表库或 UI 组件库。

### 核心交互与信息架构

- **统计总览（`/statistics?range=7d|30d|90d|all`）**：顶部大标题搭配轻量刷新图标与常用工具；时间范围改用 7天 / 30天 / 90天 / 全部 分段选择控件；展示所选区间按词去重四项摘要（新学、复习、拼写、有效时长）与连续学习徽标；保留单指标趋势柱状图，优化时长紧凑顶标、未知时长虚线柱区分及选中态；最近 7 天（及不足 14 天范围）不显示禁用分页，长区间保留 14 天分段导航与左右滑动提示；点击日期实时展示当天背诵、拼写、今日巩固及有效时长明细；移除首屏重复后台式表格，下方呈现四个独立子视图入口行。
- **详细记录（`?view=records&tab=recall|spelling|consolidation`）**：背诵、拼写、今日巩固分标签展示，保留区间去重词数、评分次数、提前复习、评分分布条形图、有效时长及逐日查询能力（含原每日数量与每日有效时长明细及长区间翻页）；拼写正确率统一附实际样本量（如 `80%（8/10 次）`），无评分时显示「暂无数据」；今日巩固改用移动端按日展开卡片，默认突出有记录日期，提供「显示无记录日期」切换查询零记录日期。
- **各词本进度（`?view=books`）**：顶部明确展示全局去重学习进度（区分跨本共享去重），下方逐本展示背诵与拼写进度并提供「查看词表」链接（跳转 `/books/:bookId` 仅浏览，不改变当前学习词本）。
- **复习预测（`?view=forecast`）**：注明预测基准时间戳，对比背诵与拼写的已到期、其中逾期、今天稍后数量；提供未来 7 天 / 30 天与合计 / 背诵 / 拼写切换的柱状分布图（支持点击日期查看具体预测数量），并保留可展开的精确逐日预测表。
- **累计学习历史（`?view=history`）**：明确区分累计历史、当前词本成员与所选时间范围三类口径；集中展示连续学习、最长连续学习、累计有效学习日、累计背诵与拼写历史（含样本量正确率）及历史未归属会话时长，缺失或无法按日归属时长不伪造、不估算。
- **响应式与导航状态保持**：`<960px` 手机及平板竖屏使用独立二级视图（顶部 `NavBar` 返回统计总览），`>=960px` 平板横屏及桌面使用左侧总览 + 右侧详情双栏；支持深链接与浏览器前进后退；进入子视图及返回总览保留原范围、选中指标、选中日期、翻页偏移及总览滚动位置；宽窄屏动态切换不丢状态；全过程只读，零用户数据写入。

### 只读快照边界登记（未修改公共接口）

1. `LearningStatisticsSnapshot.lifetime` 当前包含累计逐题拼写时长（`lifetime.spelling.activeDurationMs`）与全库未按日归属会话时长（`unallocatedRecallMs`、`unallocatedSpellingMs`），在非 `all` 范围下不单独携带全库可按日归属背诵时长。界面在 `累计学习历史` 中如实展示累计逐题拼写时长和全库未归属会话时长，当顶部为非 `all` 范围时提供一键切换至「全部」以查看全库可按日归属背诵时长与缺失次数，绝不将区间时长冒充为累计时长或做任何估算。
2. `LearningStatisticsSnapshot.history` 提供逐日巩固记录，但未提供跨多日去重的巩固区间总词数与跨日去重轮次。界面在「今日巩固区间概览」仅汇总严格可加项（有记录天数、评分次数、有效时长、四档评分分布），每日去重词数与轮次在逐日卡片中分别展示，严禁通过相加每日去重数生成区间去重数。

### 生产构建截图（27 张）

执行 `npm run build` 后运行 `node e2e/statistics-screenshots.mjs`，在真实生产预览下检查根页面零横向溢出与零页面异常，截图保存在 `docs/screenshots/statistics-refinement/`：

| 场景 | 320 × 568 | 390 × 844 | 820 × 1180 | 1180 × 820 | 1440 × 900 |
| --- | --- | --- | --- | --- | --- |
| 空数据总览 | — | [390x844](screenshots/statistics-refinement/390x844-empty-overview.png) | — | — | [1440x900](screenshots/statistics-refinement/1440x900-empty-overview.png) |
| 统计总览 | [320x568](screenshots/statistics-refinement/320x568-overview.png) | [390x844](screenshots/statistics-refinement/390x844-overview.png) | [820x1180](screenshots/statistics-refinement/820x1180-overview.png) | [1180x820](screenshots/statistics-refinement/1180x820-overview.png) | [1440x900](screenshots/statistics-refinement/1440x900-overview.png) |
| 详细记录 · 背诵 | — | [390x844](screenshots/statistics-refinement/390x844-records-recall.png) | — | — | — |
| 详细记录 · 拼写（样本量） | — | [390x844](screenshots/statistics-refinement/390x844-records-spelling.png) | — | [1180x820](screenshots/statistics-refinement/1180x820-records-spelling.png) | — |
| 详细记录 · 今日巩固 | — | [390x844](screenshots/statistics-refinement/390x844-records-consolidation.png) | [820x1180](screenshots/statistics-refinement/820x1180-records-consolidation.png) | — | [1440x900](screenshots/statistics-refinement/1440x900-records-consolidation.png) |
| 各词本进度 | — | [390x844](screenshots/statistics-refinement/390x844-books.png) | [820x1180](screenshots/statistics-refinement/820x1180-books.png) | — | [1440x900](screenshots/statistics-refinement/1440x900-books.png) |
| 复习预测 | — | [390x844](screenshots/statistics-refinement/390x844-forecast.png) | [820x1180](screenshots/statistics-refinement/820x1180-forecast.png) | [1180x820](screenshots/statistics-refinement/1180x820-forecast.png) | [1440x900](screenshots/statistics-refinement/1440x900-forecast.png) |
| 累计学习历史 | — | [390x844](screenshots/statistics-refinement/390x844-history.png) | — | — | [1440x900](screenshots/statistics-refinement/1440x900-history.png) |
| 深色 · 总览 | — | [390x844](screenshots/statistics-refinement/390x844-dark-overview.png) | — | — | [1440x900](screenshots/statistics-refinement/1440x900-dark-overview.png) |
| 深色 · 今日巩固 | — | [390x844](screenshots/statistics-refinement/390x844-dark-records-consolidation.png) | — | — | — |
| 深色 · 复习预测 | — | [390x844](screenshots/statistics-refinement/390x844-dark-forecast.png) | — | — | [1440x900](screenshots/statistics-refinement/1440x900-dark-forecast.png) |

### 自动化验证结果

- **Vitest 单元与集成测试**：`npm test` 全部通过（46 个测试文件 **351/351 通过**，保留原有 345 项业务测试，新增 6 项统计页面深度测试覆盖四子视图、深链接、日期/指标/滚动状态保持、样本量正确率、零数据、未知时长、巩固展开与零记录切换、各词本浏览不切当前本、读取失败重读、快速往返快照隔离、宽窄屏切换、真实 IndexedDB 恢复联动及 13 表零写入）。
- **TypeScript 严格检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite 生产包 + Service Worker 预缓存 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e`（WebKit + Edge 全量词典）**6/6 通过**。
- **生产 PWA 统计回归（Chromium）**：`e2e/statistics.spec.ts` **11/11 通过**，`e2e/phase4-integration.spec.ts` **2 通过、1 跳过**（缺历史归档环境变量），覆盖 320×568、390×844、820×1180、1180×820、1440×900 五种视口零横向溢出与全表零写入。
- **生产 PWA 统计回归（WebKit）**：`e2e/statistics.spec.ts` **11/11 通过**（0 失败、0 跳过），覆盖真实 Service Worker、离线重开、读取失败重试、快速往返、全量恢复、大词本/混合流水与五视口溢出验证。

## 阶段五：单词本与词表信息架构及交互完善验收

2026-12-15，基于最新已核实 `main`（`d4ea4651546e9c3e5db134d13c89810f701bd218`，PR #18 已合并，CI `49568594726` 与 Pages `49568594549` 均成功）在独立分支 `ag/wordbook-ui-refinement` 完成第二批任务。全程仅通过既有前端服务接口实现，未修改 FSRS-6、Dexie v3、备份格式 v4、13 张用户逻辑表、持久代次机制、公共接口、统计模块或项目依赖。

### 核心交互与信息架构

- **紧凑浏览词本选择器（`WordbooksPage` + `WordbookBrowserSheet`）**：移除 `/books` 顶部平铺词本列表，改为单行紧凑「浏览词本选择器 + 新建词本」栏；默认浏览当前学习词本，切换浏览词本通过 `/books?book=<id>` 原地切换，减少重复进入同一词表的层级，并完整保留 `/books/:bookId` 深链接及统计页「查看词表」跳转兼容；浏览非当前本绝不自动修改 `activeWordbookId`，顶部清晰区分「当前学习词本」与「仅浏览（附当前学习本名称）」并提供显式「设为当前学习本」按钮；词本数量 `>= 5` 时选择器与复制/移动目标本选择器自动启用名称搜索与独立滚动；保留重命名、复制、删除管理入口（位于「单词本更多操作」菜单），删除浏览本、当前学习本或最后一本均安全回退；修复新建词本在异步提交完成前离开 `/books` 时卸载后误导航的竞态。
- **紧凑进度概览与词表优先**：顶部卡片紧凑展示词本状态、总词数、背诵进度条与拼写进度条，使词表在 320px–1440px 下居于页面主体位置；保留导入单词（涵盖手动单条添加、批量粘贴、TXT/CSV/JSON）、新建自定义词条、查词（页首 `PageTools` 与二级页 `NavBar`）及批量选择入口。
- **分层筛选系统与计数口径**：保留全部八种筛选与五种排序（升降序）；主栏优先展示高频的「全部 / 已学习 / 未学习」并直接复用 `WordbookStats` 的准确计数；其余五项收拢至可展开的「更多筛选」次级面板（按「背诵：待复习 / 已熟练」与「拼写：未拼写 / 已拼写 / 拼写错误」分组，深链接 `?filter=` 自动展开），其中「未拼写 / 已拼写」复用 `WordbookStats` 准确计数，「待复习 / 已熟练 / 拼写错误」不通过分页条数伪造计数；搜索时清晰标注「共匹配 X 条 · 当前搜索结果（上方分类数字为全本统计）」。
- **批量操作完善与选择隔离**：选择模式新增「全选当前已加载」「清空选择」及「已选 / 已加载 / 共匹配」计数，存在未加载项时显式声明全选仅作用于已加载项；底部工具栏明确标注来源词本并保留学习所选、提前复习、拼写所选、复制到…、移动到…、重置背诵、移出七项既有能力（本轮不实现拼写状态重置）；搜索、筛选、排序、切本、删除成员及读取失败均严格隔离选择状态，所有写操作保持来源/目标本绑定、危险操作确认及持久数据代次校验。
- **多端响应式与状态保持**：覆盖 `320×568`、`390×844`、`820×1180`、`1180×820`、`1440×900` 五种视口与深色模式，全视口零横向溢出、交互控件满足 44px 触控要求；手机端从词条详情返回保留搜索、筛选、排序、已加载分页与滚动位置；平板横屏及桌面保留词表+详情双栏，宽窄屏转换复用既有 `useModalLayer` 隔离保护。

### 只读统计边界登记（未修改公共接口）

- `WordbookStats` 当前仅提供 `total`、`learned`、`unlearned`、`practiced`、`unpracticed` 五项准确计数，不包含「待复习（`due`）」「已熟练（`mastered`）」「拼写错误（`spellingIncorrect`）」的全词本计数。按本轮边界要求，前端不修改服务接口，也不以当前已加载分页条数伪造上述三类全本计数；选中该三类筛选后通过 `listLearningWords` 返回的精确 `page.total` 在列表上方展示「共匹配 X 条」。

### 生产构建截图（22 张）

执行 `npm run build` 后运行 `node e2e/wordbook-screenshots.mjs`（使用随应用分发的真实 ECDICT 词典与真实生产预览，检查每张截图零横向溢出及零页面异常），截图保存于 `docs/screenshots/wordbook-refinement/`：

| 场景 | 320 × 568 | 390 × 844 | 820 × 1180 | 1180 × 820 | 1440 × 900 |
| --- | --- | --- | --- | --- | --- |
| 少量词本（默认当前本） | [320x568](screenshots/wordbook-refinement/320x568-few-books.png) | [390x844](screenshots/wordbook-refinement/390x844-few-books.png) | [820x1180](screenshots/wordbook-refinement/820x1180-few-books.png) | [1180x820](screenshots/wordbook-refinement/1180x820-few-books.png) | [1440x900](screenshots/wordbook-refinement/1440x900-few-books.png) |
| 仅浏览非当前学习本 | — | [390x844](screenshots/wordbook-refinement/390x844-browsing-non-active.png) | — | — | [1440x900](screenshots/wordbook-refinement/1440x900-browsing-non-active.png) |
| 大量词本（12 本首屏词表） | — | [390x844](screenshots/wordbook-refinement/390x844-many-books-list.png) | — | — | — |
| 大量词本选择器（搜索+滚动） | — | [390x844](screenshots/wordbook-refinement/390x844-many-books-selector.png) | — | — | [1440x900](screenshots/wordbook-refinement/1440x900-many-books-selector.png) |
| 展开次级筛选（八种筛选） | — | [390x844](screenshots/wordbook-refinement/390x844-filters-expanded.png) | [820x1180](screenshots/wordbook-refinement/820x1180-filters-expanded.png) | — | — |
| 搜索结果与全本计数区分 | — | [390x844](screenshots/wordbook-refinement/390x844-search-distinct.png) | — | — | — |
| 批量全选当前已加载与操作栏 | [320x568](screenshots/wordbook-refinement/320x568-batch-select.png) | [390x844](screenshots/wordbook-refinement/390x844-batch-select.png) | — | — | [1440x900](screenshots/wordbook-refinement/1440x900-batch-select.png) |
| 词条详情（覆盖/双栏） | — | [390x844](screenshots/wordbook-refinement/390x844-word-detail.png) | — | [1180x820](screenshots/wordbook-refinement/1180x820-word-detail-split.png) | [1440x900](screenshots/wordbook-refinement/1440x900-word-detail-split.png) |
| 深色 · 单词本（12 本） | — | [390x844](screenshots/wordbook-refinement/390x844-dark-books.png) | — | — | — |
| 深色 · 批量选择 | — | [390x844](screenshots/wordbook-refinement/390x844-dark-batch.png) | — | — | — |
| 深色 · 词条双栏 | — | — | — | — | [1440x900](screenshots/wordbook-refinement/1440x900-dark-detail-split.png) |

### 自动化验证结果

- **Vitest 单元与集成测试**：`npm test` 全部通过（47 个测试文件 **361/361 通过**，保留原有 354 项业务测试，新增 7 项单词本专题测试覆盖多本紧凑浏览、多本搜索、显式设为当前学习本、统计跳转不切本、删除回退、八种筛选与计数口径、全选当前已加载与清空选择、切本/筛选隔离、深链接与前进后退、恢复后旧代次拒绝及 13 表零写入）。
- **TypeScript 严格检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite 生产包 + Service Worker 预缓存 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e`（WebKit + Edge 全量 38,243 词典）**6/6 通过**。
- **生产 PWA 单词本专项回归（Chromium + WebKit）**：`e2e/wordbook-refinement.spec.ts` **双端 10/10 通过**（Chromium 5/5、WebKit 5/5，0 失败、0 跳过），覆盖真实 Service Worker 与 IndexedDB 下的多本浏览与搜索、统计进非当前本、13 表及持久代次零写入、显式切换仅改 `settings`、八种筛选、手机详情返回滚动恢复、删除回退、全选 50/55 范围约束、批量隔离、无广播恢复旧代次拒绝及五视口 44px 触控与深色模式。
- **生产 PWA 关联回归**：`e2e/phase5-ui.spec.ts` **双端 20/20 通过**（Chromium 10/10、WebKit 10/10）；Chromium 跨模块涉词本回归 `e2e/phase4-integration.spec.ts`（非历史归档 2/2）、`e2e/custom-word-save.spec.ts`（14/14）、`e2e/spelling-ui.spec.ts`（涉切本/删本/续练 4/4）全部通过，均 0 失败、0 跳过。



## 阶段五第三批：学习首页与每日计划交互完善验收

2026-12-16，基于最新已核实 `main`（`2ae84dba6969e4b4565855836e7c7fdcd3b081a8`，PR #19 已合并，CI `49660305368` 成功）在独立分支 `ag/home-plan-refinement` 完成第三批任务。全程仅复用既有前端服务接口，未修改 FSRS-6、Dexie v3、备份格式 v4、13 张用户逻辑表、持久代次机制、公共业务接口、已验收统计与单词本模块或项目依赖。

### 核心交互与数据安全实现

- **每日计划三项目标同屏编辑器（`DailyPlanEditor.tsx`）**：
  - 同一弹窗同时展示「今日新词目标」「今日复习上限」「每日拼写目标」，每项清晰呈现「已完成 X · 当前目标/上限 Y」、可编辑数字输入框及各自业务语义说明（调低目标不删除已完成记录、复习目标仅为上限非实际到期数、主动选词拼写不受每日目标限制、各词本共用）。
  - 首页新词、首页复习、拼写页、设置页四个入口共用同一编辑器，并自动聚焦对应字段；使用 `Sheet` 的 `busy` 保护在保存中阻断 Escape、遮罩点击与关闭按钮。
  - **严格写入边界与精确重试**：未修改字段不纳入草稿且不提交；无实际修改时零数据库写入；同时修改新词与复习目标合并为单个 `updateDailyRecallPlan` patch；仅修改拼写目标时不调用背诵写服务；同时修改背诵与拼写目标时按固定顺序（先背诵、后拼写）执行两个独立事务。第一步成功第二步失败时明确展示已保存与未保存项（绝不伪装回滚），清除已保存草稿、保留未成功草稿并重读持久化结果，重试仅提交未成功字段，不重复覆盖已保存字段或他页更新。
  - **跨学习日与完整恢复保护**：后台刷新或保存期间跨学习日（含修改学习日边界）绝不自动将旧学习日草稿写入新学习日，先展示新学习日实际计划并要求用户二次确认或放弃草稿；完整恢复（含无广播代次递增）后锁定编辑器并拒绝旧代次写入，绝不借用新代次继续提交旧草稿。
- **首页今日巩固实时状态（`HomePage.tsx`）**：
  - 独立异步复用 `getConsolidationCandidates()` 与 `listResumableConsolidationSessions()`，与主背诵任务解耦，绝不阻塞主学习入口。
  - 准确区分「今天还没有可巩固的单词」「可巩固 N 词」「有未完成的巩固轮次」「有往日未完成的巩固断点」，不将今日候选词数与历史未完成轮次相加，不自行计算候选资格，不自动创建会话或续练断点。
  - 读取失败时保留可用入口并在右侧展示「状态读取失败」与独立「重试」按钮，不伪造 0 词、不永久加载；按请求序号、词本标识、学习日与持久代次隔离快速切本、A→B→A、迟到读取、跨学习日及有无广播恢复场景。
- **学习首页体验完善（`HomePage.tsx` & `HomePage.module.css`）**：
  - 保留既有信息架构与 `getHomeReviewForecast()` 只读快照，增加紧凑计划进度行明确区分今日目标/已完成/剩余计划量与大号真实可学习任务；宽屏（`>=960px`）存在未完成自选学习时自动采用主次双栏布局，无自选任务时维持聚焦单栏。

### 既有接口限制与非阻塞技术债登记

- **跨事务一致性限制（记录不扩接口）**：现有公共接口 `updateDailyRecallPlan` 与 `updateDailySpellingPlan` 分别在两个独立 IndexedDB 事务中提交，前端不宣称跨事务原子性，改以确定执行顺序、明确部分保存反馈、实时重读持久化状态与精确重试未成功字段保障数据一致性。
- **既有技术债 `IMPORT-P3-1`（来自 PR #19 最终复验，仅登记，本轮未修改导入模块）**：`ImportPage` 在创建目标词本期间离页，迟到 `onSelect` 回调可能重新导航至导入页。

### 生产构建截图（17 张）

执行 `npm run build` 后运行 `node e2e/home-plan-screenshots.mjs`（真实 ECDICT 词典与生产构建预览，逐张校验零横向溢出与零页面异常），截图保存于 `docs/screenshots/home-plan-refinement/`：

| 场景 | 320 × 568 | 390 × 844 | 820 × 1180 | 1180 × 820 | 1440 × 900 |
| --- | --- | --- | --- | --- | --- |
| 首页正常状态 | [320x568](screenshots/home-plan-refinement/320x568-home-normal.png) | [390x844](screenshots/home-plan-refinement/390x844-home-normal.png) | [820x1180](screenshots/home-plan-refinement/820x1180-home-normal.png) | [1180x820](screenshots/home-plan-refinement/1180x820-home-normal.png) | [1440x900](screenshots/home-plan-refinement/1440x900-home-normal.png) |
| 首页无任务状态 | — | [390x844](screenshots/home-plan-refinement/390x844-home-no-task.png) | — | — | — |
| 首页可巩固状态 | — | [390x844](screenshots/home-plan-refinement/390x844-home-consolidatable.png) | — | — | — |
| 首页未完成巩固状态 | — | [390x844](screenshots/home-plan-refinement/390x844-home-consolidation-unfinished.png) | — | — | — |
| 三项目标编辑器 | [320x568](screenshots/home-plan-refinement/320x568-plan-editor.png) | [390x844](screenshots/home-plan-refinement/390x844-plan-editor.png) | — | [1180x820](screenshots/home-plan-refinement/1180x820-plan-editor.png) | — |
| 部分保存失败状态 | — | [390x844](screenshots/home-plan-refinement/390x844-plan-editor-partial-failure.png) | — | — | — |
| 宽屏带未完成自选双栏 | — | — | — | [1180x820](screenshots/home-plan-refinement/1180x820-home-wide-resume.png) | [1440x900](screenshots/home-plan-refinement/1440x900-home-wide-resume.png) |
| 深色模式（首页 / 宽屏 / 编辑器） | — | [首页](screenshots/home-plan-refinement/390x844-home-dark.png) / [编辑器](screenshots/home-plan-refinement/390x844-plan-editor-dark.png) | — | — | [宽屏](screenshots/home-plan-refinement/1440x900-home-dark-wide.png) |

### 自动化验证结果

- **Vitest 单元与集成测试**：`npm test` 全部通过（49 个测试文件 **383/383 通过**，保留原 371 项业务测试，新增 12 项确定性回归覆盖三项同屏编辑、单项/无修改保存、0 值与非法输入、调低目标保留已完成记录、跨标签页未修改字段隔离、部分保存成功与精确重试、第一步失败中止、改边界跨日重新确认、恢复后旧代次拒绝、防重复点击与 `Sheet` busy 保护、三入口聚焦、巩固四态区分、巩固失败不阻塞主入口与重试恢复、A→B→A 切本与迟到读取隔离）。
- **TypeScript 严格检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + Service Worker precache 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e`（WebKit + Edge 全量 38,243 词典）**6/6 通过**。
- **生产 PWA 双端回归（Chromium + WebKit）**：
  - `e2e/home-plan-refinement.spec.ts` **双端 8/8 通过**（Chromium 4/4、WebKit 4/4，0 失败、0 跳过），真实 IndexedDB 逐值核对 13 张用户逻辑表与持久代次。
  - `e2e/phase5-ui.spec.ts` **双端 20/20 通过**（Chromium 10/10、WebKit 10/10，0 失败、0 跳过）。
- **生产 PWA Chromium 跨模块回归**：`e2e/consolidation-ui.spec.ts` **7/7**、`e2e/spelling-ui.spec.ts` **20/20**、`e2e/phase4-integration.spec.ts` **2/2**（1 项历史构建归档用例按无环境变量规则跳过），均 0 失败。


---

## 阶段五第四批：背诵、拼写与今日巩固体验完善验收

- **分支与基线**：`ag/study-experience-refinement`，基线 `main` `e3173719705af658cd75b50edffef25d31129a60`（PR #20 已合并，main CI `49726643855` 与 Pages `49726643761` 均成功）。
- **边界遵守**：全程未修改 FSRS-6、Dexie v3（原生版本 30）、备份格式 v4、13 张用户逻辑表、持久代次机制、公共业务接口、核心服务、已验收统计/单词本/首页计划模块或项目依赖。

### 关键实现与交互边界

1. **背诵模块（`RecallSummaryPage`、`RecallWorkspace`、`QuickNoteSheet`、`StudyCard`、`RecallStudyPage`）**：
   - 总结页保留「继续学习」「返回首页」，新增纯导航零写入的「今日巩固」「拼写练习」入口；针对异本、已删除起始词本（含已完成会话通过只读 `getWordbook` 核实）及历史学习日展示清晰上下文提示。
   - 本轮词表严格区分当前词、真实已答词与尚未作答词，展开后按每批 20 词按需加载已答词简短释义，重复当前词未翻面前严格隔离释义与详情入口；词条查看通过 `Sheet` + `WordDetail` 弹层实现，关闭后保持当前题目、翻面状态、学习断点与原 `operationId`；词条读取失败仅在列表项局部报错与重试，不阻塞正常背诵。
   - 翻面后提供 `QuickNoteSheet` 轻量笔记编辑，保留原笔记文本及自定义例句、不推进队列、无修改零写入、失败保留草稿重试、绑定原 `WordId` 与代次、切词/离页自动卸载防错写；保存前与删除冲突重读后均顺序复核 `getDataGeneration()`（优先于普通笔记冲突，防止无广播恢复将新代次笔记刷入旧卡片），删除冲突重读失败保留原快照与父卡片并提供只读重试，不伪造空笔记。写前快照比对仅降低非并发陈旧写入，并非完整的并发覆盖保护（见下方 `NOTE-P1-1`）。
   - 桌面键盘快捷键支持空格翻面与 `1`–`4` 评分（直接调用既有 `handleRate`），在输入框/文本域/可编辑区、笔记编辑、任意顶层模态（`hasOpenModalLayer()` + `[aria-modal="true"]`）、窄屏词表抽屉、提交中、保存后重读失败、代次失效、未翻面、组合输入、按键重复及按钮原生焦点下全部安全屏蔽。
2. **拼写模块（`SpellingPage`、`SpellingRoundPage`、`SpellingPresentation`、`spelling-ui.ts`）**：
   - 首页目标为 0 时顶部清晰展示「未设每日目标」，明确区分未设目标、每日目标已完成、所选范围无候选词与存在未完成轮次；统一词本下拉切换样式并复用 `WordbookPicker` 与安全切本流程。
   - 答题页顶栏退出调整至左上角（`‹ 退出`，`aria-label="退出练习"`），继续沿用 `leaveSpellingSession` 与断点保护；桌面细指针环境按新题 `operationId` 仅首次安全聚焦输入框，移动端粗指针不自动聚焦，重渲染/迟到读取/弹窗关闭不抢焦点。
   - 总结页复用与统计页一致的一位小数精度及样本量口径（如 `66.7%（答对 2 / 共 3 题）`），无评分时显示「无评分记录」。
3. **今日巩固模块（`ConsolidationPage`、`ConsolidationRoundPage`、`ConsolidationSummary`、`useConsolidationLaunch`）**：
   - 选择页新增统一词本切换入口，切本立即失效旧候选、旧断点与未提交启动意图，不自动恢复异本轮次。
   - 练习页统一专注顶栏（左上角 `‹ 退出`、中间真实进度、右侧可选辅助词表 `ResponsivePanel`），词表基于现有服务契约安全展示「当前待答 / 待继续练习 / 已退出待办说明」，绝不以 `snapshot - pending` 宣称全部已评分，绝不调用 `rateRecall`。
   - 总结页统一「开始新一轮」「返回今日巩固」「返回首页」按钮样式，禁止自动开启新轮次。

### 非阻塞技术债与第八批接口缺口登记

- **PR #21 独立审查实证技术债（列入第八批优先处理，本轮未修改 `saveWordNote` 公共接口或核心服务）**：
  - `NOTE-P1-1`：笔记保存缺少事务内乐观锁，存在同代次并发覆盖风险（独立反例 CE-6 实证 `getWordDetails` 与 `saveWordNote` 之间存在竞争窗口，可能整条覆盖另一标签页刚修改的笔记或例句；写前快照校验不能替代事务内并发控制，建议第八批评估 `expected?: WordNote | null` 事务内比较）。
- **PR #20 复验非阻塞技术债（仅登记，本轮未修改每日计划模块）**：
  - `PLAN-P3-1`：计划保存后代次复核失败，随后跨日或他页修改，重新读取成功后的固定提示文案不够精确；实际数据正确且无额外写入。
  - 同时继续保留既有 `IMPORT-P3-1` 等已登记技术债。
- **因现有核心接口边界延期至第八批的功能（未修改核心服务、未伪造数据）**：
  1. `NOTE-P1-1`：`saveWordNote` 事务内 `expected?: WordNote | null` 乐观锁比较（第八批优先处理）。
  2. 本轮拼错词 `WordId` 集合只读接口（拼写总结一键重练本轮错词延期）。
  3. 拼写轮次真实已答集合只读接口（`SpellingSession.queue.slice(0, position)` 含跳过/失效项，暂不新增不可靠的拼写回顾栏）。
  4. 今日巩固轮次真实已评分 `WordId` 集合只读接口（巩固词表当前采用契约安全的待办与退出说明展示）。
  5. 放弃或删除未完成拼写/巩固轮次写接口、拼写状态重置接口。

### 生产构建截图索引（20 张，5 视口 + 深色模式，0 报错、0 横向溢出）

目录：`docs/screenshots/study-experience-refinement/`（由 `node e2e/study-experience-screenshots.mjs` 生成）

| 场景 | 截图文件 |
| --- | --- |
| 背诵正面（320 / 390） | `320x568-recall-front.png`、`390x844-recall-front.png` |
| 背诵翻面与轻量笔记 | `390x844-recall-revealed.png`、`390x844-recall-quick-note.png` |
| 背诵本轮词表（窄屏抽屉 / 宽屏双栏 / 深色） | `390x844-recall-round-list-drawer.png`、`1180x820-recall-wide-round-list.png`、`1440x900-recall-wide-round-list.png`、`1180x820-recall-wide-dark.png` |
| 背诵总结（390 / 820） | `390x844-recall-summary.png`、`820x1180-recall-summary.png` |
| 今日巩固（选择页 / 宽屏练习+词表 / 总结） | `390x844-consolidation-home.png`、`1180x820-consolidation-wide-round.png`、`390x844-consolidation-summary.png` |
| 拼写（目标为0首页 / 多端答题 / 反馈 / 总结浅深色） | `390x844-spelling-home-zero-target.png`、`390x844-spelling-question.png`、`820x1180-spelling-question.png`、`1440x900-spelling-question.png`、`390x844-spelling-feedback.png`、`390x844-spelling-summary.png`、`390x844-spelling-summary-dark.png` |

### 自动化验证结果（含 PR #21 七项定向修复复验）

- **Vitest 单元与集成测试**：`npm test` 连续运行三次全部通过（每次均 **52 文件 410/410 通过**，保留全部原 404 项 + 新增 6 组 CE-1 至 CE-5、P3-2、P3-3 确定性回归）。
- **TypeScript 严格检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + Service Worker precache 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e`（WebKit + Edge 全量 38,243 词典）**6/6 通过**。
- **生产 PWA 双端回归（Chromium + WebKit）**：
  - `e2e/study-experience-refinement.spec.ts` **双端 8/8 通过**（Chromium 4/4、WebKit 4/4，0 失败、0 跳过），真实 IndexedDB 逐表核对 13 张用户逻辑表与持久代次（纯导航/词表展开/无效快捷键零写入、合法笔记仅写 `wordNotes`、三模块评分与统计完全隔离、巩固总结次级按钮计算样式全等、背诵总结异本主按钮「学习当前任务」零写入）。
  - `e2e/phase5-ui.spec.ts` `UI-P1-1` 模态与抽屉隔离 **双端 8/8 通过**（Chromium 4/4、WebKit 4/4，原全量 20/20 通过）。
- **生产 PWA Chromium 跨模块回归**：`e2e/spelling-ui.spec.ts` **20/20**、`e2e/consolidation-ui.spec.ts` **7/7** 均通过（0 失败、0 跳过）。

---

## 阶段五第五批：查词与词条详情体验完善验收

- **分支与基线**：`ag/search-word-detail-refinement`，基线 `main` `20e6b8b4b37645c6f48837c8e1bf96f395aa217e`（PR #21 已合并，main CI `50472038811` 与 Pages `50472038735` 均成功）。
- **边界遵守**：全程未修改 FSRS-6、Dexie v3（原生版本 30）、备份格式 v4、13 张用户逻辑表、`runDataWrite` 持久代次机制、`src/services/`、`src/db/`、`src/types/` 核心契约、公共业务接口、项目依赖或无关已验收模块；前端无任何 Dexie 直接导入。

### 核心交互与安全实现

1. **全局查词（`SearchPage.tsx`、`SearchPage.module.css`）**：
   - 突出搜索输入框与 44px 清除操作，简洁覆盖全部 9 类状态：空查询、正在查找、精确匹配、大小写歧义、前缀结果（上限 20）、模糊匹配（3–48 码点、上限 10）、无匹配结果、词典不可用（自定义词条仍可查）与主/模糊查询失败及独立重试。
   - 精确匹配优先，前缀与模糊按组展示数量并按 `WordId` 严格去重，绝不合并仅大小写不同且持有独立 `WordId` 的词条。
   - 通过 URL `?q=` 与按 `location.key` + 持久代次隔离的纯内存快照保留查词关键词与滚动/条目位置（零用户表写入、不新增持久化历史、不恢复旧代次业务快照，返回后始终按当前有效词典与数据重新读取，且恢复时不抢焦点）。
   - 修复异步搜索竞态：组件卸载与新查询立即递增序号、修复 URL 同步回环及清空后 200ms 内重输复活旧词的问题、模糊查询失败不阻断精确/前缀且支持局部重试。
   - 快捷加入词本补齐前台词本同步与提交前顺序核对 `getActiveWordbook()` 和 `getDataGeneration()`，明确区分加入成功、已存在、他页切本拒绝误写、目标本被删、存储异常与恢复代次失效；无当前词本时提供克制「前往单词本」入口，绝不自动创建词本。
2. **词条详情与多入口兼容（`WordDetailPage.tsx`、`WordDetailPage.module.css`、`RecallStudyPage.tsx`）**：
   - 重整为 6 层阅读架构：单词/音标/英美音发音 → 合并去冗余的核心释义卡（自定义释义优先于内置释义） → 词形变化与词典标签补充区 → 我的笔记与个人例句 → 背诵与拼写学习状态（宽屏并列、窄屏紧凑纵向） → 默认折叠的 FSRS 参数与详细学习记录。
   - **完整补齐拼写卡片详情**：直接消费 `getWordLearningHistory` 返回的 `spellingCard` 与既有常量 `spellingMasteryStreak`（3），完整处理从未拼写、拼写错误、提示后拼对、未熟练进度（如 `1 / 3`）、已熟练、已到期、无有效下次复习时间与缺卡有历史全部 7 类场景；新增默认折叠的拼写 FSRS 详细参数，严格区分拼写正确率与连续无提示拼对次数、区分背诵与拼写熟练标准。
   - 学习历史支持 `全部 / 背诵 / 拼写` 分段切换，保留独立数据源、独立 20 条分页与真实记录数，补充初始读取失败重试与各侧翻页失败局部重试（保留已加载数据，不影响另一侧）。
   - 个人笔记实现无修改零写入、写前快照校验与冲突保留草稿、取消恢复阅读态，并保持既有代次校验与删除确认语义（不改动 `saveWordNote` 公共契约，不扩大 `NOTE-P1-1`）。
   - 背诵页翻面后「查看完整词条与历史」接入既有 `Sheet` + `WordDetail`（隐藏嵌套 `NavBar`），关闭后保留当前题目、翻面状态、断点与 `operationId`，屏蔽背景评分快捷键且保持 `useModalLayer` 嵌套模态隔离。
3. **自定义词条（`CustomWordEditorPage.tsx`、`CustomWordEditorPage.module.css`）**：
   - 新建词条支持「暂不加入单词本」「加入当前单词本」「复用 `WordbookPicker` 选择其他已有单词本（`allowCreate={false}`，不改变当前学习词本）」三种明确目标，绑定并锁定提交目标 `WordbookId` 防止异步过程中飘移。
   - 部分成功（词条已保存但加入目标词本失败）清晰说明已保存范围，提供仅执行 `addWordbookWords` 的安全重试及「选择其他单词本加入…」入口（绝不重复创建词条、不覆盖他页词条修改、不重复添加成员、不回滚已成功词条；目标本被删时隐藏无效重试；完整恢复后拒绝旧代次重试）。

### 接口缺口与词本归属可行性结论

- **按 `WordId` 反查全部所属词本（评估结论）**：核对既有已批准只读服务，Dexie `wordbookMembers` 虽具备 `wordId` 索引，但现有公开只读服务中 `previewRecallReset(wordbookId, [wordId])` 仅校验单个词本且仅对已有背诵卡的词展开共享词本，`listWordbookWords`/`listLearningWords` 则需逐本扫描全部成员（违背边界）。因此本批不实现词条详情「已所属词本列表」，登记为后续只读接口缺口（如新增 `listWordbooksForWord(wordId)` 单只读事务接口）。
- **继续保留技术债**：`SPELLING-P3-1`（本批补登记，未改动第四批代码）、`NOTE-P1-1`（第八批优先处理）、`PLAN-P3-1`、`IMPORT-P3-1`。

### 生产构建截图索引（19 张，5 视口 + 深色模式，0 报错、0 横向溢出）

目录：`docs/screenshots/search-word-detail-refinement/`（由 `node e2e/search-word-detail-screenshots.mjs` 生成）

| 场景 | 截图文件 |
| --- | --- |
| 全局查词结果（320 / 390 / 820 / 1440 / 深色） | `320x568-search-results.png`、`390x844-search-results.png`、`820x1180-search-results.png`、`1440x900-search-results.png`、`390x844-search-results-dark.png` |
| 词条详情首屏与核心释义（320 / 390 / 1440 / 深色） | `320x568-word-detail-top.png`、`390x844-word-detail-top.png`、`1440x900-word-detail-top.png`、`390x844-word-detail-dark.png` |
| 词条详情背诵与拼写状态、展开拼写 FSRS 与历史（390 / 820 / 1180 / 1440 / 深色） | `390x844-word-detail-spelling-history.png`、`820x1180-word-detail-spelling-history.png`、`1180x820-word-detail-spelling-history.png`、`1440x900-word-detail-spelling-history.png`、`1180x820-word-detail-spelling-dark.png` |
| 单词本宽屏词条详情双栏（1180） | `1180x820-wordbook-split-detail.png` |
| 自定义词条目标词本选择器与选择他本（390 / 1440 / 深色） | `390x844-custom-word-target-picker.png`、`390x844-custom-word-other-target.png`、`1440x900-custom-word-other-target.png`、`390x844-custom-word-other-target-dark.png` |

### 自动化验证结果

- **Vitest 单元与集成测试**：`npm test` 连续运行三次全部通过（均 **53 文件 424/424 通过**，保留原有 414 项 + 新增 10 项第五批确定性回归）。
- **TypeScript 严格检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + SW precache 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e`（WebKit + Edge 全量 38,243 词典）**6/6 通过**。
- **生产 PWA 双端回归（Chromium + WebKit）**：
  - `e2e/search-word-detail-refinement.spec.ts` **双端 8/8 通过**（Chromium 4/4、WebKit 4/4，0 失败、0 跳过），逐值核对真实 IndexedDB 13 张用户逻辑表与持久代次（纯查词/详情浏览/弹层关闭零写入、合法快捷加入仅变更 `wordbookMembers`、他页切本旧快捷加入零写入、自定义词条选他本不改 `activeWordbookId`、部分成功精确重试仅写 `wordbookMembers` 且保留他页修改、无广播恢复旧重试零越代次写入）。
  - Chromium 定向跨模块回归 **40/40 通过**（`custom-word-save.spec.ts` 14/14、`phase5-ui.spec.ts` 10/10、`search-word-detail-refinement.spec.ts` 4/4、`study-experience-refinement.spec.ts` 4/4、`wordbook-refinement.spec.ts` 8/8）。
  - WebKit 定向跨模块回归：`phase5-ui.spec.ts` `UI-P1-1|UI-P2-3` **5/5 通过**、`custom-word-save.spec.ts` 关键边界 **4/4 通过**（0 失败、0 跳过）。

### PR #22 独立审查定向修复验收（审查基线 `0bd3560d6177dbf4728c595e97bac29614a41ca3`）

针对 PR #22 独立审查指出的 1 项 P2 与 3 项 P3 缺陷完成定向修复，全程未改动核心服务、公共接口、Dexie v3、FSRS-6、备份格式 v4 或无关已验收模块：

1. **P2-1（CE-9，`WordDetailPage.tsx`）**：删除 `getDataGeneration().catch(() => null)`，普通保存冲突与删除冲突统一复用 `readVerifiedLatestNote`（先读 `getWordDetails`，再顺序复核 `getDataGeneration()`）。代次读取失败时保留原笔记展示与草稿、不泄露未经核实的新笔记、不展示「加载最新笔记」、禁止继续写入，仅提供严格只读「重新读取最新笔记」；重试核实同代次后方允许主动加载最新笔记，确认代次变化立即锁定旧草稿，并按 `noteSessionSeqRef` / `currentWordIdRef` / `aliveRef` 隔离卸载、关闭详情与切词时的迟到回调。
2. **P3-1（CE-4，`SearchPage.tsx`）**：拆分外部 URL 变更（`POP` / 同路由 `?q=` 变更）与用户主动输入/清空，仅由用户主动清空或 200ms 防抖结算以 `replace: true` 更新 URL（保留无关参数），浏览器后退/前进与外部 `?q=` 更新同步取消在途防抖且零多余旧值 `REPLACE`，完整保留 `location.key` 滚动位置恢复。
3. **P3-2（CE-14，`CustomWordEditorPage.tsx`）**：统一首次加入与部分成功重试的错误分类。持久化代次校验优先于普通删词提示；确认 `WordbookError('word-not-found')` 后关闭选择器并进入明确 `word-missing` 终态，提示词条可能已在其他页面删除、不再宣称词条已保存、隐藏「重试加入」「选择其他单词本加入…」「查看已保存词条」，仅保留「返回查词」「返回单词本」安全出口，零重建词条、零孤立成员；`wordbook-not-found` 但词条仍在时继续允许选择其他有效词本。
4. **P3-3（`WordDetailPage.tsx`）**：`handleAddToBook` 保持在 `trackAppWrite` 下完成已发起的 `addWordbookWords` 写事务（结算前 `hasAppWrites()` 保持 `true`），并在结算后校验 `aliveRef.current && currentWordIdRef.current === targetDetails.wordId`，卸载、关闭弹层或切词时禁止发送过期 Toast（覆盖加入成功、重复加入与失败回调）。

**定向修复验证结果**：
- **Vitest 单元与集成测试**：新增 `src/pages/__tests__/search-word-detail-review-fixes.test.tsx`（11 项，覆盖 CE-9a–e、CE-4 导航日志、CE-14 全路径与 P3-3 离页/关弹层），连续三次全量 `npm test` 全部通过（均 **54 文件 435/435 通过**，耗时 10.79s / 10.85s / 10.90s）。
- **TypeScript 检查与生产构建**：`npm run build` 通过（4 套 `tsconfig` + Vite + SW precache 13 项）。
- **双端生产 PWA 回归（Chromium + WebKit，串行执行，合计 68/68 通过、0 失败、0 跳过）**：
  - `e2e/search-word-detail-refinement.spec.ts` **10/10**（Chromium 5/5、WebKit 5/5，新增 PR #22 真实 PWA 用例校验 `history.replaceState` 零覆写、他页删词重试终止与 13 表零异常写入）。
  - `e2e/pwa-audit.spec.ts` 查词离页保护 **2/2**（Chromium 1/1、WebKit 1/1）。
  - `e2e/custom-word-save.spec.ts` **28/28**（Chromium 14/14、WebKit 14/14）。
  - `e2e/phase5-ui.spec.ts` **20/20**（Chromium 10/10、WebKit 10/10）。
  - `e2e/study-experience-refinement.spec.ts` **8/8**（Chromium 4/4、WebKit 4/4）。
  - `e2e/pwa.spec.ts`（Chromium **6/6**）与 `e2e/phase4-integration.spec.ts`（Chromium **2/2**，历史产物归档 1 跳过；同步补齐 `handleSaveNote` 核验无冲突后的离页写保护，并修正两处旧 E2E `getByText` 命中 `<textarea>` 的等待竞态）。


---

## 阶段五第六批：设置与数据管理体验完善验收

- **分支与基线**：`ag/settings-data-management-refinement`，基线 `main` `98c65acb62017095b468eded7bef45f71964c1bc`（PR #22 已合并，main CI `50994750010` 与 Pages `50994749769` 均成功）。
- **边界遵守**：全程仅调整界面层与轻量 UI Hook（`AppLayout`、`SettingsPage`、`DataBackupSettings`、`BackupFileActions`、`StoragePersistence`、`AppUpdateCard`、`diagnostics.ts`、`useStoragePersistence.ts`），未修改 FSRS-6、Dexie v3（原生版本 30）、备份格式 v4、13 张用户逻辑表、`runDataWrite` 持久代次机制、核心业务服务、公共业务接口、Service Worker、项目依赖或无关已验收模块；前端无任何 Dexie 直接导入。

### 核心功能与安全实现

1. **设置页导航与响应式布局（`AppLayout.tsx`、`SettingsPage.tsx`）**：
   - **手机端（`<960px`）**：`/settings` 及所有 `?panel=` 子面板隐藏手机底部导航栏，保留明确顶部返回入口并适配底部安全区与软键盘滚动；首页、单词本、拼写、统计四个一级入口底栏不受影响。
   - **宽屏端（`>=960px`）**：保留应用左侧全局导航；打开 `/settings` 且无 `panel` 参数时默认以双栏展示左侧分类列表与右侧「学习规则」（当前分类具备清晰激活视觉状态），消除右侧大面积留白，且不产生无限 `replace` 或冗余历史记录。
   - **路由与返回闭环**：完整保留 `/settings`、`?panel=rules|sound|appearance|backup|dictionary|about|all`；二级深链接返回安全回到应用内设置首页，再次返回安全回到首页（绝不跳出应用或死循环）；兼容首页/拼写进入返回、浏览器前进后退、窄宽屏动态切换与未知 `panel` 兜底；每日计划继续复用既有 `DailyPlanEditor` 不改保存语义。
2. **设置首页信息层级与学习设置**：
   - 沿用「学习（每日计划、学习规则、发音、外观）/ 数据（备份与恢复、离线词典）/ 软件（关于 WordFlow）」三分组；明确区分读取中、读取失败、未设置、有效值与不可用，加载失败绝不伪装成默认值已生效。
   - 统一「学习规则」入口与详情标题，补充保持率与日界线范围校验、无修改零写入与单字段局部 patch 提交，防止覆盖他页并发修改。
   - 发音面板抽离独立生命周期（`SoundSettingsPanel`），保留英音/美音选择与试听，处理无本地语音、浏览器不支持、连点、切换面板及卸载清理；外观面板实时同步系统深浅色生效说明且不覆盖用户明确选择。
3. **完整备份与恢复及存储管理（`DataBackupSettings.tsx`、`BackupFileActions.tsx`、`StoragePersistence.tsx`）**：
   - 设置首页与详情准确基于 `settings.lastBackupAt` 与 `isBackupReminderDue()` 展示未备份、上次确认日期与提醒状态；严格区分快照生成时间、下载/分享与用户手动确认保存，分享取消或传输异常绝不记录备份时间。
   - 明确分区展示「导出完整备份」与「从备份文件恢复」，为恢复流程提供五步轻量引导（选择文件 → 校验预览 → 保存保护备份 → 确认替换 → 恢复结果），并在预览中展示版本信息、旧版缺失巩固警告与全部 13 张逻辑表逐表数量。
   - 完整保留全部既有安全确认与异常隔离：错误文件与读取失败清旧预览且零写入；`confirmation-expired` 递增保护快照序号强制保存并重新确认新保护备份；`generation-changed` 立即进入旧代次锁定态禁用旧页写操作并引导重载；`restored + syncWarning` 明确提示数据已提交且无需重复恢复；备份提醒支持整数校验、无修改零写入、取消草稿与跨页变化提示；存储管理整合在备份面板内，准确区分五态并仅在用户主动点击时调用 `navigator.storage.persist()`，明确提示仍需定期保存完整备份。
4. **离线词典、关于 WordFlow、更新横幅与结构化诊断（`AppUpdateCard.tsx`、`diagnostics.ts`）**：
   - 离线词典准确分离本地可用性与后台更新/失败/他页已更新状态，仅在 `progress.version === activeVersion && progress.totalEntries > 0` 时显示真实词条数，绝不硬编码 38,243 或将远端新版本数量套用到旧本地版本。
   - 统一「关于 WordFlow」标题，区分 WordFlow 应用 MIT 许可（`Copyright (c) 2026 qingse138`）与 ECDICT 词典 MIT 许可（`Copyright (c) 2025 Linwei`），提供可展开复制的完整构建 SHA；保留全部软件更新与在途写入保护。
   - 非专注学习页的新版本更新横幅新增纯导航「前往更新设置」链接（不自动安装/刷新、不跳过确认），背诵/拼写/巩固专注学习页隐藏该跳转以保护退出与断点。
   - 移除 `innerText` 复制，改用 `buildDiagnosticsText` 生成结构化纯文本诊断，严守隐私（不含笔记、词本、词条、学习记录、备份、URL 参数或按钮文案），支持用户主动点击复制及剪贴板失败时的可手动选择复制文本域降级。

### 生产构建截图索引（24 张，5 视口 + 深色模式，0 报错、0 横向溢出）

目录：`docs/screenshots/settings-data-management-refinement/`（由 `node e2e/settings-data-management-screenshots.mjs` 生成，全部使用合成测试数据）

| 场景 | 截图文件 |
| --- | --- |
| 手机/平板竖屏设置首页（隐藏手机底栏） | `320x568-settings-home.png`、`390x844-settings-home.png`、`820x1180-settings-home.png`、`390x844-settings-home-dark.png` |
| 宽屏设置双栏（默认展示学习规则） | `1180x820-settings-wide-split.png`、`1440x900-settings-wide-split.png`、`1440x900-settings-wide-split-dark.png` |
| 学习规则 / 发音 / 外观 | `390x844-settings-rules.png`、`390x844-settings-sound.png`、`390x844-settings-appearance.png` |
| 备份摘要与完整备份导出 | `390x844-backup-summary.png`、`1440x900-backup-summary.png`、`390x844-backup-export.png` |
| 恢复文件预览（含 13 表数量）、保护备份与最终危险确认 | `390x844-restore-preview.png`、`1180x820-restore-preview.png`、`390x844-restore-protection.png`、`390x844-restore-final-confirm.png`、`390x844-restore-final-confirm-dark.png` |
| 离线词典 | `390x844-settings-dictionary.png`、`1440x900-settings-dictionary.png` |
| 关于 WordFlow、软件更新与结构化诊断信息 | `390x844-settings-about-update.png`、`1440x900-settings-about-update.png`、`390x844-settings-diagnostics.png`、`390x844-settings-diagnostics-dark.png` |

### 自动化验证与接口/真机边界

- **Vitest 单元与集成测试**：`npm test` **55 文件 445/445 通过**（保留原 435 项 + 新增 10 项第六批回归 `src/pages/__tests__/settings-data-management-refinement.test.tsx`）。
- **TypeScript 严格检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + SW precache 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e`（WebKit + Edge 全量词典）**6/6 通过**。
- **生产 PWA 双端回归（Chromium + WebKit，串行执行）**：
  - `e2e/settings-data-management-refinement.spec.ts`：**8/8 通过**（Chromium 4/4、WebKit 4/4，0 失败、0 跳过）。
  - `e2e/backup.spec.ts`：**22/22 通过**（Chromium 11 通过 / 6 跳过，WebKit 11 通过 / 6 跳过；跳过项均为缺历史构建归档环境变量）。
  - `e2e/pwa.spec.ts`：**12/12 通过**（Chromium 6/6、WebKit 6/6，0 失败、0 跳过）。
  - `e2e/pwa-audit.spec.ts`：**18/18 通过**（Chromium 9/9、WebKit 9/9，0 失败、0 跳过）。
  - `e2e/home-plan-refinement.spec.ts`：**10/10 通过**（Chromium 5/5；WebKit 首轮 4/5，1 项命中已登记的桌面 WebKit 偶发冷离线初始化超时，单跑复验通过后 5/5）。
  - `e2e/phase5-ui.spec.ts`：**20/20 通过**（Chromium 10/10、WebKit 10/10，0 失败、0 跳过）。
  - `e2e/statistics.spec.ts`（Chromium 确认 CI 基线）：**12/12 通过**（0 失败、0 跳过）。
- **13 张用户逻辑表与持久代次核验**：纯设置浏览、复制诊断、错误文件校验、合法文件预览、完整备份生成与保护备份生成均逐表核实零写入；设置保存仅改 `settings`；确认备份保存仅记录 `settings.lastBackupAt`；`confirmation-expired` 拒绝沿用旧确认并要求新保护备份；合法恢复全量替换 13 表并推进代次；无广播恢复后旧页写操作被 `generation-changed` 拒绝且零越代次写入。
- **第八批只读接口缺口与第十二批真机边界**：离线冷启动未拉取 manifest 时的本地词典词条总数登记为第八批只读接口缺口；系统分享保存到「文件 App」、主屏幕 PWA 离线冷启动、卸载重装完整恢复及 iOS 存储持久化实际表现保留至第十二批真机验收，桌面 WebKit 自动化不替代真机验证。


### PR #23 首次独立审查定向修复验收（审查基线 `cf89195c18f22661080ecabea99298d9499b5de6`）

针对 PR #23 首次独立审查指出的 3 项已复现实证缺陷（P2-1、P3-1、P3-2）与 1 项防御性加固（P3-3）完成小范围定向修复，全程未改动核心服务、公共业务接口、Dexie v3、FSRS-6、备份格式 v4、13 张用户逻辑表、Service Worker 或无关已验收模块：

1. **P2-1（CE-1，实证缺陷，`DataBackupSettings.tsx`）**：新增 `parsePositiveReminderDays` 按数值语义判定合法正整数，输入恢复为当前持久化原值（含前导零等形式，且无未解决跨页冲突）或匹配最新跨页持久化值时立即退出脏草稿，后续他页更新自动跟随且零写入；保留真实草稿、空值与非法输入不被后台静默覆写，保留跨页冲突提示与持久代次保护。
2. **P3-1（CE-7，实证缺陷，`ConfirmDialog.tsx`、`AppUpdateCard.tsx`）**：向后兼容扩展 `ConfirmDialog` 可选 `confirmDisabled` 与 `notice` 属性（不改变 `busy` 与其他调用方默认行为）；更新确认框实时响应 `writesPending` 与 `updates.applying`，在途写操作期间禁用「已保存，更新」并显示等待提示，同时允许安全取消/Escape/遮罩关闭，`onConfirm` 增加同步 `hasAppWrites()` 与 `applyingRef` 守卫防止同事件循环竞态与重复安装。
3. **P3-2（CE-6b，实证缺陷，`DataBackupSettings.tsx`）**：按 `DataGenerationError.code` 精确区分 `generation-changed`（终态锁定，提示旧代次已失效需重新加载核对）与 `generation-unavailable`（锁定写入，提示无法确认本地数据代次、关闭旧页更新后重试，绝不出现「旧数据代次已失效」等矛盾文案），普通存储故障不误报代次变化；两类代次异常均不放宽写保护，保留 `restored + syncWarning` 语义。
4. **P3-3（CE-2，防御性加固，`DataBackupSettings.tsx`、`BackupFileActions.tsx`）**：为每次普通备份导出与保护备份生成赋予独立单调递增序号（不依赖文件名或时间戳唯一性），并在 `BackupFileActions` 中以 `aliveRef` + `saveSeqRef` + `backupRef` 拦截迟到分享成功/取消/失败回调，确保新备份绝不继承旧交付或确认资格、普通父组件重渲染保留有效交付状态，且不中断已明确确认发起的 `confirmBackupSaved` 写事务。

**定向修复验证结果**：
- **Vitest 单元与集成测试**：新增 `src/pages/__tests__/settings-data-management-review-fixes.test.tsx`（11 项，覆盖 CE-1a–e、CE-7a–e、CE-6a–e、CE-2a–g），连续三次全量 `npm test` 全部通过（均 **56 文件 456/456 通过**，耗时 10.55s / 10.24s / 10.47s）。
- **TypeScript 检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + SW precache 13 项）通过。
- **双端生产 PWA 回归（Chromium + WebKit，串行执行，合计 70 通过 / 0 失败 / 12 历史归档跳过）**：
  - `e2e/settings-data-management-refinement.spec.ts`：**10/10 通过**（Chromium 5/5、WebKit 5/5，新增 CE-1 / CE-6b / CE-7 真实 IndexedDB 复验）。
  - `e2e/phase5-ui.spec.ts` `UI-P1-1`：**8/8 通过**（Chromium 4/4、WebKit 4/4，复核 `ConfirmDialog` 扩展零副作用）。
  - `e2e/backup.spec.ts`：**22 通过 / 0 失败 / 12 跳过**（Chromium 11 通过 / 6 历史归档跳过，WebKit 11 通过 / 6 历史归档跳过）。
  - `e2e/pwa.spec.ts`：**12/12 通过**（Chromium 6/6、WebKit 6/6）。
  - `e2e/pwa-audit.spec.ts`：**18/18 通过**（Chromium 9/9、WebKit 9/9）。

---

## 阶段五第七批：独立数据导出验收

2026-12-22，基于已核实 `main`（`b6d81f33049f602a2914a90bace4b3fc786afdf5`，PR #23 已合并，CI `51035744343` 与 Pages `51035744499` 均成功）在独立分支 `ag/independent-data-export` 交付独立数据导出功能（单词本导出与学习记录导出）。全程未修改 Dexie v3（原生版本 30）表结构与索引、FSRS-6、背诵/拼写/巩固评分与调度逻辑、完整备份格式 v4 与恢复事务、`runDataWrite` 与持久代次机制、既有核心业务服务契约或运行时第三方依赖，界面层零 Dexie 直接导入，绝不调用 `confirmBackupSaved` 或修改 `lastBackupAt`。

### 核心实现与安全边界

1. **新增纯只读导出服务与安全格式化工具（`src/types/export.ts`、`src/lib/export-format.ts`、`src/services/export.ts`）**：
   - 新增 `previewWordbookExport`、`exportWordbook`、`previewLearningRecordsExport`、`exportLearningRecords` 及工厂 `createExportService`，全部使用单一只读事务（`r!`）与分块 `bulkGet`（1,000 条/批），在事务外完成 CSV/TXT/JSON 格式化并支持 `AbortSignal` 取消。
   - **CSV 安全策略**：UTF-8 BOM + CRLF；标准 RFC 4180 转义完整保留逗号、引号、多行文本、中文、Unicode/Emoji、制表符与前后空白；不可信文本列对以 `=`、`+`、`-`、`@`、制表符、换行及前导空白后危险字符开头的内容前置单引号 `'` 防范电子表格公式注入；可信数值用时列保持纯数值；文件名净化非法字符、路径穿越、控制字符、Windows 保留名及 Unicode 码点截断。
2. **单独导出单词本（`src/components/WordbookExportSheet.tsx`）**：
   - 从单词本管理菜单「导出单词本」进入，严格绑定所选 `wordbookId`，支持导出当前与非当前词本且不改变 `activeWordbookId`。
   - 支持 **TXT 纯单词**（UTF-8 无 BOM，按成员 `position` 顺序输出原始拼写，不合并不同 `WordId` 大小写变体，验证与既有 TXT 导入兼容）与 **CSV 表格**（10 项可选字段，默认仅勾选单词/音标/中文释义，个人笔记、例句与私人学习状态默认关闭并附隐私提醒；音标/中文释义沿用自定义优先规则，背诵与拼写状态及下次复习时间独立读取）。
   - 缺失词条或本地词典不可用时绝不自动联网下载词典、绝不从 `WordId` 猜测拼写、绝不静默遗漏；明确展示总数、可导出数与无法解析数，需用户显式勾选「仅导出可解析词条」后方可生成部分导出文件；空词本与他页已删词本均有明确空态/错误态。
3. **独立导出学习记录（`src/components/LearningRecordsExportPanel.tsx`、`src/pages/LearningRecordsExportPage.tsx`）**：
   - 在设置「数据」区新增独立「导出学习记录」入口（`/settings?panel=export`），并在统计页总览新增轻量快捷入口跳转 `/export/records` 复用同一导出面板。
   - 支持背诵、拼写、今日巩固单选/多选及全部、近 7 天、近 30 天、自定义学习日闭区间筛选（按持久化 `studyDate` 过滤，不以当前日界线重算历史归属，拦截非法或倒序日期）。
   - 完整保留已删词本、已移出成员、已重置背诵卡、缺失会话、无法解析历史 `WordId`、多本共享及同日/同时间戳多次真实评分，按确定性顺序输出；背诵单题用时留空不伪造，所属词本仅取可靠会话来源不反推，严格排除用户拼写答案与个人笔记；独立 JSON 格式 `wordflow-learning-records` v1 已验证被完整恢复入口 `validateBackup` 拒绝。
4. **通用只读文件交付与代次隔离（`src/components/ExportFileActions.tsx`）**：
   - 同步点击触发 `navigator.share` 保留瞬时用户激活；取消分享（`AbortError`）不提示失败或已保存，分享失败保留文件并降级 Blob 下载；下载后准确说明浏览器已开始处理；按单调递增 `attemptId` 隔离同名不同内容文件的迟到回调且父组件普通重渲染保留有效交付状态。
   - 预览上限 5 条且与最终导出字段/顺序/转义一致；修改筛选条件、前台检测数据快照变更、收到恢复广播或无广播恢复（`generation-changed`）及代次读取异常（`generation-unavailable`）时立即失效并清除旧预览与旧文件。

### 生产构建截图索引（24 张，5 视口 + 深色模式，0 报错、0 横向溢出）

目录：`docs/screenshots/independent-data-export/`（由 `node e2e/independent-data-export-screenshots.mjs` 基于生产构建与合成数据生成）

| 场景 | 截图文件 |
| --- | --- |
| 单词本导出入口（管理菜单） | `390x844-wordbook-export-entry.png` |
| 单词本 TXT 导出与预览（多视口） | `320x568-wordbook-txt-preview.png`、`390x844-wordbook-txt-preview.png`、`820x1180-wordbook-txt-preview.png` |
| 单词本 CSV 字段选择与个人笔记隐私提醒 | `390x844-wordbook-csv-fields.png`、`390x844-wordbook-csv-privacy-warning.png`、`1180x820-wordbook-csv-privacy-warning.png` |
| 单词本文件交付界面（手机/宽屏/深色） | `390x844-wordbook-file-delivery.png`、`1440x900-wordbook-file-delivery.png`、`390x844-wordbook-export-dark.png` |
| 空词本与缺失词条警告及显式选择 | `390x844-wordbook-empty-state.png`、`390x844-wordbook-unresolved-warning.png` |
| 学习记录模块与日期范围选择（5 视口） | `320x568-records-export-options.png`、`390x844-records-export-options.png`、`820x1180-records-export-options.png`、`1180x820-records-export-wide.png`、`1440x900-records-export-wide.png` |
| 学习记录 CSV / JSON 生成结果与交付（手机/宽屏/深色） | `390x844-records-csv-generated.png`、`1440x900-records-csv-generated.png`、`390x844-records-json-generated.png`、`390x844-records-export-dark.png`、`1440x900-records-export-wide-dark.png` |
| 非法日期错误提示与统计页快捷入口 | `390x844-records-date-error.png`、`390x844-statistics-export-shortcut.png` |

### 自动化验证与大数据量性能结果

- **Vitest 单元与集成测试**：保留既有 456 项并新增 17 项（`src/lib/export-format.test.ts` 5 项、`src/services/export.test.ts` 6 项、`src/pages/__tests__/independent-data-export.test.tsx` 6 项），**连续三次全量 `npm test` 全部通过（均 59 文件 473/473 通过）**。
- **大数据量性能实测（Windows / Node + fake-indexeddb，单次只读事务 + 事务外分片格式化）**：2,000 词本 CSV 耗时 `37.6–41.8 ms`，10,500 条学习记录 CSV 耗时 `102.0–113.4 ms`，10,500 条学习记录 JSON 耗时 `77.2–79.8 ms`；全部记录零截断，13 张用户逻辑表及持久代次零写入。
- **TypeScript 检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + SW precache 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e`（WebKit + Edge 全量词典）**6/6 通过**。
- **双端生产 PWA 回归（Chromium + WebKit，串行执行，合计 98 通过 / 0 本批失败 / 12 历史归档跳过）**：
  - `e2e/independent-data-export.spec.ts`：**6/6 通过**（Chromium 3/3、WebKit 3/3，读取并解析真实下载文件字节验证 TXT/CSV BOM/转义/公式安全/JSON 结构/分享降级/独立 JSON 拒收/无广播恢复锁定/13 表零写入）。
  - `e2e/settings-data-management-refinement.spec.ts`：**10/10 通过**（Chromium 5/5、WebKit 5/5）。
  - `e2e/backup.spec.ts`：**22 通过 / 12 跳过**（Chromium 11/6、WebKit 11/6；跳过项均为缺历史构建归档环境变量）。
  - `e2e/pwa.spec.ts`：**12/12 通过**（Chromium 6/6、WebKit 6/6）。
  - `e2e/phase5-ui.spec.ts`：**20/20 通过**（Chromium 10/10、WebKit 10/10）。
  - `e2e/wordbook-refinement.spec.ts`：**16/16 通过**（Chromium 8/8、WebKit 8/8）。
  - `e2e/statistics.spec.ts`（Chromium）：**12/12 通过**；注：桌面 WebKit（iPhone 13 390px）上该既有测试在 `/settings?panel=all` 直接点击手机端已被第六批隐藏的底栏主导航，属第六批既有测试定位差异，与本批无关，已如实记录。
- **真机待验事项**：桌面 WebKit 无法替代真实 iPhone / iPad Safari 及主屏幕 PWA 环境下的系统分享表单（`navigator.share`）、文件保存至「文件 App」、大文件导出内存占用及 Excel/Numbers 打开 BOM CSV 的真机验收，保留至后续真机验收统一核验。

### PR #24 首次独立审查定向修复（审查基线 `5819111268afc0b9b125b542c4ba1b2cfc205094`）

1. **P1-1（单词本完整快照核对）**：升级 `createSignatureHasher()` 为长度前缀、类型标注的 64 位无歧义结构化哈希；`readWordbookSnapshot` 中 `previewLimit` 仅限制预览返回条数，单只读事务内按需分块读取全部可解析成员的 `wordNotes`/`recallCards`/`spellingCards` 并哈希全部成员顺序、缺失集合及全部已选输出字段（未选私人字段零读取，未选字段与无关词条不误失效，预览与生成间变化同步刷新预览并提示）。
2. **P2-3（学习记录按格式完整快照核对）**：`materializeLearningRecords` 分别为 CSV（全部实际表头与列）与 JSON（全部实际结构化字段，排除 `exportedAt`）计算无歧义快照签名；仅影响 JSON 的字段变更不误失效无关 CSV 文件。
3. **P2-1（前台复核在途交付保护）**：两个导出面板在 `focus`/`pageshow`/`visibilitychange` 首个 `await` 前同步置位 `verifyingRef`，由 `ExportFileActions` 的同步 `canDeliver` 守卫阻断同事件循环点击下载/分享/降级下载；重叠复核以递增序号防旧请求提前解锁，普通读取失败保持暂停旧文件并提供只读重试，合法点击仍同步调用 `navigator.share`。
4. **P2-2（部分导出授权精确绑定）**：服务层新增覆盖全部缺失成员 `(position, wordId)` 的 `unresolvedSignature` 与 `expectedUnresolvedSignature` / `ExportError('unresolved-changed')` 校验；UI 授权绑定 `{ wordbookId, signature }`，缺失增减、同数量换词、超样本修改或生成前变化均强制重新确认。
5. **P3-1（私人字段会话重置）**：关闭重开（按钮/Escape/遮罩）、切换 `wordbookId` 及 `CSV→TXT→CSV` 均重置为 `TXT` 与 `DEFAULT_WORDBOOK_CSV_FIELDS`（私人字段全部关闭，零存储持久化），普通重渲染与后台刷新保留当前会话选择。
6. **额外授权历史测试导航修正（独立提交）**：最小修正 `e2e/statistics.spec.ts` 在窄屏 `/settings?panel=all` 下通过顶部「返回」按钮退至主导航可见再进入目标页，不改 `AppLayout` 或业务断言。

**定向修复验证与性能结果**：
- **Vitest 单元与集成测试**：新增 `src/services/export-review-fixes.test.ts`（6 项）与 `src/pages/__tests__/independent-data-export-review-fixes.test.tsx`（5 项），**连续三次全量 `npm test` 全部通过（均 61 文件 484/484 通过）**。
- **完整快照核对性能实测（Windows / Node + fake-indexeddb，单跑 ~ 全套并发负载区间）**：
  - 2,000 词本 CSV：`42.1–82.9 ms`（修复前 `37.6–41.8 ms`）。
  - 10,000 词本含笔记与背诵/拼写状态（全 10 字段 CSV）：预览 `358.5–779.5 ms`、前台复核 `337.5–672.1 ms`、完整导出 `387.4–722.4 ms`。
  - 10,500 条混合学习记录：预览 `94.5–188.3 ms`、CSV 导出 `127.4–242.7 ms`（修复前 `102.0–113.4 ms`）、JSON 导出 `108.9–213.5 ms`（修复前 `77.2–79.8 ms`）。
  - 全部记录零截断，13 张用户逻辑表与持久代次严格零写入。
- **TypeScript 检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + SW precache 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e` **6/6 通过**。
- **双端生产 PWA 回归（Chromium + WebKit，串行执行，合计 102 通过 / 0 失败 / 12 历史归档跳过）**：
  - `e2e/independent-data-export.spec.ts`：**10/10 通过**（Chromium 5/5、WebKit 5/5，含新增 100 词第 80 词笔记失效、部分导出缺失变更重授权、关闭重开默认 CSV 零隐私泄漏及无广播恢复同事件循环阻断）。
  - `e2e/statistics.spec.ts`：**24/24 通过**（Chromium 12/12、WebKit 12/12，全量通过且未暴露新产品缺陷）。
  - `e2e/settings-data-management-refinement.spec.ts`：**10/10 通过**（Chromium 5/5、WebKit 5/5）。
  - `e2e/wordbook-refinement.spec.ts`：**16/16 通过**（Chromium 8/8、WebKit 8/8）。
  - `e2e/backup.spec.ts`：**22 通过 / 0 失败 / 12 历史归档跳过**（Chromium 11/6、WebKit 11/6）。
  - `e2e/phase5-ui.spec.ts`：**20/20 通过**（Chromium 10/10、WebKit 10/10）。

### PR #24 第二轮最小定向修复（待修复基线 `a73902b9a9b598745aeb7d08f099f99b7a0a2469`）

1. **NEW-P1-1（NB-1：生成结果迟于新快照复核返回）**：`WordbookExportSheet.tsx` 与 `LearningRecordsExportPanel.tsx` 维护 `latestPreviewRef`、`previewRevisionRef`、`optionsKeyRef` 与 `generatingContextRef`，新快照复核完成时同步作废被取代的在途生成（并同步加固「取消生成」、预览失败与删本路径），不依赖 `AbortController`；`handleGenerate` 成功/失败/`finally` 均按最新会话上下文与序号严格隔离，同时保留同快照复核不误伤在途生成、预览后正常更新为最新数据及同步点击 `navigator.share`。
2. **NEW-P1-2（NB-5：部分导出授权撤销后迟到文件仍可交付）**：`WordbookExportSheet.tsx` 为每次部分导出授权分配单调 `token` 并绑定在途生成上下文，撤销授权时同步作废已生成与在途生成任务，杜绝同数量换词、A→B→A、取消重勾、关闭重开、切本或切格式后旧任务复活。
3. **NEW-P3-1（测试并行等待竞态）**：修正 `src/pages/__tests__/independent-data-export-review-fixes.test.tsx` L234 及同类预览断言等待真实最新预览结果，并新增 NB-1a–e 与 NB-5a–e 确定性回归测试。

**第二轮验证结果**：
- **Vitest**：保留全部 484 项 + 新增 4 项（NB-1a–e / NB-5a–e），默认并行配置下**连续五次全量 `npm test` 全部通过（均 61 文件 488/488 通过）**。
- **构建**：`npm run build`（4 套 `tsconfig` + Vite + SW precache 13 项）通过。
- **双端生产 PWA（Chromium + WebKit 串行，合计 36 通过 / 0 失败 / 0 跳过）**：`e2e/independent-data-export.spec.ts` **10/10**、`e2e/settings-data-management-refinement.spec.ts` **10/10**、`e2e/wordbook-refinement.spec.ts` **16/16**；13 表与持久代次零写入。

---

## 阶段五第八批 A：个人笔记事务内并发保护验收（NOTE-P1-1）

- **分支与基线**：`ag/note-transaction-conflict-protection`，基于已核实 `main` `87e472a5a45a2355a602778ee45d72dcbd201229`（PR #24 已合并，CI `51113380659` 与 Pages `51113380434` 均成功）。
- **范围遵守**：仅定向解决 `NOTE-P1-1`（本批标记为「已修复，待独立审查验收」），未提前进入 8B/8C/8D，未修改 Dexie v3（原生版本 30）、13 张用户逻辑表与索引、`WordNote` 持久化结构、完整备份格式 v4 与恢复事务、`runDataWrite` 与持久代次机制、FSRS-6、背诵/拼写/巩固调度、自定义词并发保存语义、独立导出服务或第三方依赖；前端零 Dexie 直接导入。

### 公共契约与事务内保障

- **`saveWordNote(wordId, input, generation?, expected?)`（`src/services/dictionary.ts`）**：保留第三参数 `generation?: DataGeneration` 的位置与默认语义，新增向后兼容第四参数 `expected?: WordNote | null`：
  - `undefined`：兼容既有调用与明确底层写入；所有正式 UI 笔记保存必须显式传入有效快照或 `null`，禁止因无笔记而传入 `undefined`。
  - `null`：仅允许写事务内当前不存在笔记时新建，已存在则拒绝并抛出 `DictionaryError('NOTE_CHANGED')`。
  - `WordNote`：入口同步校验 `expected.wordId === wordId`（不一致返回 `INVALID_INPUT`）并克隆快照防调用方在异步等待期间篡改；在同一 `runDataWrite` 写事务内先校验持久代次，再读取 `database.wordNotes.get(wordId)` 并比对 `wordId`、`text`、`examples` 长度及逐项内容与顺序、`updatedAt`，匹配才执行 `put` 并返回真实已提交的 `WordNote`，否则抛出 `DictionaryError('NOTE_CHANGED')`（错误消息不携带私人笔记内容或用户例句）。
- **共享比较与删除兼容**：抽取无副作用内部辅助函数 `cloneExpectedNote` 与 `matchesNoteSnapshot` 供 `saveWordNote` 与 `deleteWordNote` 复用，保留 `deleteWordNote` 原有返回值与幂等语义。
- **已知契约边界（无新增持久 `revision` 字段）**：因不修改数据库结构与 `WordNote` 持久化字段，若同代次下他页修改后又恢复为完全相同的 `text`、`examples`（内容与顺序）及同一毫秒 `updatedAt`，该不可区分的 ABA 场景无法通过现存字段区分，已明确记录于 `INTERFACES.md` 与交付报告。

### 正式 UI 接入与冲突交互

- 全面核实仓库全部个人笔记写入入口，均收敛于 `src/components/QuickNoteSheet.tsx`（背诵翻面快捷笔记）与 `src/pages/WordDetailPage.tsx`（查词详情、词本窄屏/宽屏详情、背诵翻面完整词条弹层与已答词条入口）。
- 两入口均在进入编辑时克隆并锁定真实笔记快照（无笔记为 `null`），保存时显式作为第四参数传入 `saveWordNote`，保留前置核验并在捕获事务内 `NOTE_CHANGED` 后停止写入（绝不自动重读后用新快照重试覆盖），只读重读最新笔记并顺序复核持久代次，明确区分六类状态：他页修改/新建、他页删除、读取最新笔记失败、完整恢复代次失效、无法核实数据代次与普通存储错误。
- **真实浏览器交互修复**：为两入口编辑表单的操作按钮（`重新读取最新笔记` / `加载最新笔记` / `保存笔记`）分配独立 React `key`，避免在真实 Chromium / WebKit 中点击 `加载最新笔记`（`type="button"`）触发重渲染时就地复用为 `type="submit"` 按钮导致表单立即隐式提交退出编辑态。
- 保留并统一 `trackAppWrite` 离页合法保存完成保护（卸载后已确认合法写事务仍可安全提交且禁止在新页弹出过期 Toast）与切词迟到锁隔离。

### 自动化验证结果

- **Vitest 单元与界面回归**：保留既有 488 项并新增 16 项（`src/services/word-note-conflict.test.ts` 11 项覆盖 CE-1 至 CE-10、`src/pages/__tests__/word-note-conflict.test.tsx` 5 项覆盖两入口竞争窗口、六类状态、重读重试、离页与切词隔离），**默认并行配置下连续三次全量 `npm test` 全部通过（均 63 文件 504/504 通过）**。
- **TypeScript 严格检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + Service Worker precache 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e`（WebKit + Edge 全量词典）**6/6 通过**。
- **双端生产 PWA 回归（Chromium + WebKit 串行执行）**：
  - `e2e/word-note-conflict.spec.ts`（已注册至 `playwright.pwa.config.ts`）：**6/6 通过**（Chromium 3/3、WebKit 3/3，通过测试侧可控 `IDBDatabase.prototype.transaction` 拦截复现前置只读核验后、写事务前竞争窗口，验证事务内 `putCalls === 0` 且 `aborted`，涵盖双页已有笔记修改、空笔记并发新建、一页删除防复活、加载最新再编辑、QuickNoteSheet 跨入口与无广播完整恢复）。
  - `e2e/search-word-detail-refinement.spec.ts`：**10/10 通过**（Chromium 5/5、WebKit 5/5）。
  - `e2e/study-experience-refinement.spec.ts`：**8/8 通过**（Chromium 4/4、WebKit 4/4）。
  - `e2e/independent-data-export.spec.ts`：**10/10 通过**（Chromium 5/5、WebKit 5/5）。
  - `e2e/phase5-ui.spec.ts`（`UI-P1-1` 模态与草稿）：**8/8 通过**（Chromium 4/4、WebKit 4/4）。
  - `e2e/phase4-integration.spec.ts`：**4 通过 / 2 跳过**（Chromium 2/1、WebKit 2/1；跳过项为缺历史构建归档环境变量的跨版本归档用例）。
  - `e2e/pwa.spec.ts`：**12/12 通过**（Chromium 6/6、WebKit 6/6）。
  - `e2e/pwa-audit.spec.ts`（写保护与更新 4 项）：首跑 3 通过 / WebKit 1 失败（既有已知偶发 `openShell` 15s 离线初始化超时，与本批改动无关），双端复跑 **4/4 通过**（Chromium 2/2、WebKit 2/2）。
- **真实数据安全核验**：上述服务层、界面层及真实浏览器场景均逐表逐值核对 13 张用户逻辑表与 `runtimeState3.generation`，确认合法笔记写/删仅变更 `wordNotes`，冲突拒绝、无修改、取消、失败与只读重试严格零额外写入。
- **合并状态**：PR #25 已通过独立审查并正式合并至 `01d579d3b8a08ff867b954300189b14292ec7559`（main CI `51260490882` 成功），`NOTE-P1-1` 正式关闭。

---

## 阶段五第八批 B：核心只读接口补全与真实业务数据接入验收

- **分支与基线**：`ag/study-readonly-interfaces`，基于已核实 `main` `01d579d3b8a08ff867b954300189b14292ec7559`（PR #25 已合并，main CI `51260490882` 成功）。
- **范围遵守**：补齐五项核心只读接口并接入现有正式页面；未修改 Dexie v3（原生版本 30）、13 张用户逻辑表与索引、FSRS-6、评分算法、熟练标准、既有选词/调度/评分语义、完整备份格式 v4 与恢复事务、`runDataWrite` 与持久代次机制、已验收的 8A 笔记并发保护、独立导出规则或项目依赖；前端零 Dexie 直接导入；未提前实现拼写重置/放弃轮次或进入 8C/8D/主题设计。

### 五项核心只读接口与正式界面接入

1. **功能 A & B — 拼写轮次真实只读回顾与已答词表（`getSpellingRoundReview` / `SpellingRoundPage.tsx`）**：
   - 在单一只读事务内利用 `[sessionId+reviewedAt]` 复合索引读取真实持久化 `spellingReviews`，严禁使用 `spellingCards` 最新状态、全局错词集合或 `queue.slice(0, position)`；不暴露用户错误拼写输入 `submission.answer`；缺失词典/无法解析词条返回 `resolved: false, word: null` 不猜测拼写。
   - 本轮错词仅纳入 `Again`（含显式空答案），`Hard`（提示后拼对）与 `Good`（无提示拼对）不纳入；保留同词多次 `Again` 与先错后对历史。
   - 拼写练习顶栏新增「已答」词表（`ResponsivePanel` 模态层与焦点保护），打开/关闭完整保留未提交输入草稿、提示、`operationId`、断点与反馈，不泄露当前待答词和后续队列，支持打开 `WordDetail` Sheet。
   - 拼写总结接入本轮错词数、查看本轮错词、零错词完成态及「重练本轮错词」（复用既有 `startSpellingSession` + `selection: 'manual'`、不传 `limit`、绑定 `requestId`/`wordbookId`/`currentStudyDate`/`generation`、切本/删本保留历史禁启、部分移出/无法解析/缺释义明确说明排除项且支持显式改用英文听写重练）。
2. **功能 C — 今日巩固真实已评分词表（`getConsolidationRoundReview` / `ConsolidationRoundPage.tsx`、`ConsolidationSummary.tsx`）**：
   - 在单一只读事务内利用 `[sessionId+position]` 复合索引读取 `consolidationRatings`，准确区分 `scoredCount` 与 `uniqueWordCount`，保留同一词多次合法重复评分，严格零写入且隔离 FSRS/拼写数据。
   - 练习页「本轮巩固词表」新增「已练习」区域，体现「已练过 · 仍需重复」双态，当前未翻面卡片隐藏释义防泄密；总结页支持展开真实已练习词表及独立只读重试。
3. **功能 D — 按 `WordId` 查询所属单词本（`listWordbooksForWord` / `WordDetailPage.tsx`）**：
   - 在单一只读事务内直接使用 `wordbookMembers.wordId` 索引精确查询全部真实所属词本，不遍历词本、不依赖学习卡、严格区分大小写 `WordId`、当前学习本优先稳定排序。
   - 接入共用 `WordDetail`「所属单词本」卡片（覆盖查词、词本窄/宽屏、背诵与拼写弹层、自定义词条与无卡词条），支持当前页加入刷新、前台返回去重合并刷新、切词 A→B 迟到隔离、局部重试及完整恢复代次锁定；归属刷新绝不触碰 8A 笔记草稿与事务内 `expected` 快照。
4. **功能 E — 离线词典本地真实词条数量（`getLocalDictionaryStats` / `useDictionaryStatus.tsx`、`SettingsPage.tsx`）**：
   - 独立只读服务模块 `src/services/dictionary-local-stats.ts`（并从 `dictionary-init.ts` re-export），在单一只读事务中使用 `[version+id]` 范围 `.count()` 统计当前已激活版本真实条数，不加载词条对象、不计入旧版/新版导入中残留、不硬编码 38,243、不套用远端新版 manifest、不触发下载导入。
   - `DictionaryProvider` 按 `activeVersion` 按需缓存并在设置「离线词典」接入，准确区分检查中、未激活、读取失败（附独立只读「重新读取数量」重试）、真实 0 条与数量未知，零拖慢学习首页首屏可用时间。

### 性能实测与零写入核验

- **Windows / Node + fake-indexeddb 实测（`src/services/study-readonly-interfaces.test.ts`）**：
  - 38,243 条激活版本 + 2,000 条旧版本残留并存 `getLocalDictionaryStats()`：**25.5 ms**（精确返回 38,243）。
  - 5 个词本 × 200 词共享成员 `listWordbooksForWord()`：**0.4 ms**。
  - 2,000 条无关历史评分噪声下 `getSpellingRoundReview()`：**0.4 ms**。
  - 2,000 条无关历史评分噪声下 `getConsolidationRoundReview()`：**0.3 ms**。
- **只读安全核验**：全部纯查看、列表展开/关闭、切词、前台刷新、读取失败与只读重试场景均逐表逐值核对 13 张用户逻辑表、`runtimeState3.generation`、`dictionary` 与 `dictionaryImports`，严格零意外写入。

### 生产构建截图（23 张）

执行 `npm run build` 后运行 `node e2e/study-readonly-screenshots.mjs`（合成数据，检查全视口 0 横向溢出与 0 页面异常），截图保存于 `docs/screenshots/study-readonly-interfaces/`：

- 离线词典本地真实词条数：`320x568` / `390x844` / `820x1180` / `1180x820` / `1440x900` / 深色 `390x844`（6 张）
- 单词所属多个词本与无归属状态：`390x844` / `1180x820` / 深色 `390x844` / 无归属 `390x844`（4 张）
- 巩固真实已练习词表：`390x844` / `1180x820` / 深色 `390x844`（3 张）
- 拼写已答词表：`390x844` / `1180x820` / 深色 `390x844`（3 张）
- 拼写总结本轮错词、部分可重练与切本不可重练：`320x568` / `390x844` / `820x1180` / `1440x900` / 深色 `390x844` / 部分可重练 `390x844` / 切本不可重练 `390x844`（7 张）

### 自动化验证结果

- **Vitest 单元与界面集成**：保留原 504 项并新增 11 项（服务与性能 5 项 + 界面集成 6 项，覆盖 CE-1 至 CE-16），**连续三次全量 `npm test` 全部通过（均 65 文件 515/515 通过，0 失败、0 跳过）**。
- **TypeScript 严格检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + Service Worker precache 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e`（WebKit + Edge 全量词典）**6/6 通过**。
- **双端生产 PWA 回归（Chromium + WebKit 串行，合计 84 通过 / 0 失败 / 0 跳过）**：
  - `e2e/study-readonly-interfaces.spec.ts`（已注册至 `playwright.pwa.config.ts`）：**6/6 通过**（Chromium 3/3、WebKit 3/3）。
  - `e2e/study-experience-refinement.spec.ts`：**8/8 通过**。
  - `e2e/search-word-detail-refinement.spec.ts`：**10/10 通过**。
  - `e2e/word-note-conflict.spec.ts`：**6/6 通过**。
  - `e2e/settings-data-management-refinement.spec.ts`：**10/10 通过**。
  - `e2e/phase5-ui.spec.ts`（`UI-P1-1`）：**8/8 通过**。
  - `e2e/wordbook-refinement.spec.ts`（详情与成员相关）：**2/2 通过**。
  - `e2e/spelling-ui.spec.ts` + `e2e/consolidation-ui.spec.ts`（直接相关回归）：**34/34 通过**。

### PR #26 首次独立审查定向修复（P1-1 / P1-2 / P2-1 / P2-2 / P2-3 / P3-1 / P3-2）

- **修复基线**：`980500b2b46bd01e9b16a51bc0bd2940b902533c`，仅在前端页面与状态 Hook 实施局部修复，未改动已通过审查的四个核心只读服务契约、共享 `useStudyRefresh`、数据库结构、FSRS-6、备份或 8A 笔记锁。
- **P1-1（NB-1）**：`SpellingRoundPage.tsx` 显式追踪 `inFlightMistakeRetryRef`、`mistakeRetryPendingRef` 与 `mistakeRetryRunSeq`，移除 state updater 副作用；切本、删本、跨日、恢复或可重练集合变化同步作废在途与可重试上下文，隔离迟到 `resolve`/`reject`/`finally`，同上下文保留 `requestId` 幂等性。
- **P1-2（NB-2）**：`SpellingRoundPage.tsx` 在 `read()` 首个 `await` 前同步置位 `readingRef`，并在快照完成后无缝衔接 `loadRoundReview` 消除空窗；事件入口同步守卫与按钮 `disabled` 双层保护，覆盖主快照在途、错词查询在途、同事件循环 `focus + click`、交错刷新与读取失败，非法点击 `startSpellingSession` 调用严格为 0。
- **P2-1（NB-4）+ 收口 `SPELLING-P3-1`**：为已完成拼写轮次补齐 `refreshState.wordbookId`，延迟设置首次水合期间切本/删本/跨日自动对账刷新，撤销旧重练资格并清除最后一题旧反馈（切回不复活），同本完成零冗余补刷。
- **P2-2（NB-5）**：`WordDetailPage.tsx` 移除 150ms 节流，改为同 tick 微任务合并 + `membershipPendingRefreshWordRef` 有界尾随补读，确保在途旧读期间的真实跨页变更收敛到最新数据且不触碰 8A 笔记草稿与 `expected`。
- **P2-3（NB-7）**：`useDictionaryStatus.tsx` 同步更新 `localEntryCountRef` 消除 `v1→v2` 重复计数；返回版本与目标不一致时最多自动补读 1 次，持续不一致退出加载并展示可重试错误态，补充 `.catch` 与版本往返隔离。
- **P3-1**：`ConsolidationPage.module.css` 与 `ConsolidationRoundPage.tsx`/`ConsolidationSummary.tsx` 优化双标签换行布局，确保 `abandon` 等英文单词在 320/390/820/1180/1440px 与深色模式下均保持完整单行不折断，已更新受影响的巩固已练习词表截图并保留其余已通过截图。
- **P3-2（NB-10）**：`ConsolidationRoundPage.tsx` 与 `ConsolidationSummary.tsx` 区分 `generation-changed`（终态清除旧计数/详情入口/旧列表/无效重试，迟到回调不可覆盖）、`generation-unavailable` 与普通失败（保留只读重试）。
- **复验结果**：新增 `src/pages/__tests__/study-readonly-review-fixes.test.tsx`（10 项）；3 次专项（21/21）、`TZ=UTC`（15/15）、`TZ=Asia/Shanghai`（15/15）、**连续 5 次全量并行 `npm test`（66 文件 525/525）全部通过**，`npm run build` 通过；双端生产 PWA **62/62 通过**（`study-readonly-interfaces` 6/6、`study-experience-refinement` 8/8、`word-note-conflict` 6/6、`search-word-detail-refinement` 10/10、`settings-data-management-refinement` 10/10、`phase5-ui` `UI-P1-1` 8/8、`spelling-ui` + `consolidation-ui` 直接回归 14/14）。
- **合并状态**：PR #26 已合并至 `main`（`7822f7f7e23a4dc031e65d4823be3c25fdf66a17`，main CI `51315641588` 与 Pages `51315641515` 均成功），`SPELLING-P3-1` 已正式关闭。

---

## 阶段五第八批 C-1：拼写学习状态重置与安全交互验收

- **分支与基线**：`ag/spelling-state-reset`，基于已核实 `main` `7822f7f7e23a4dc031e65d4823be3c25fdf66a17`（PR #26 已合并，main CI `51315641588` 与 Pages `51315641515` 均成功）。
- **不可突破边界遵守**：保留 FSRS-6、Dexie v3（原生版本 30）、13 张用户逻辑表与索引、完整备份格式 v4 与恢复事务安全、`runDataWrite` 与持久代次机制、8A 笔记乐观锁、8B 四个只读服务、第七批独立导出快照与授权保护及现有运行时依赖；前端零 Dexie 直接导入；未提前实施 8C-2（放弃/删除轮次）、8D 历史债务清理或主题重构。

### 核心能力、活跃轮次限制与界面交互

1. **只读预览与原子重置服务（`src/services/spelling-reset.ts`、`src/types/spelling.ts`）**：
   - 新增 `previewSpellingReset`、`resetSpellingState`、`createSpellingResetService` 与 `SpellingResetError`，支持词本批量来源 `{ kind: 'wordbook', wordbookId }` 与全局词条详情来源 `{ kind: 'word' }`。
   - 单一只读事务预览真实影响范围（选择总数、可重置数、无卡数、缺失成员、全部真实受影响与共享词本、阻断活跃拼写轮次、持久代次及 64 位结构化快照摘要 `confirmation`），零初始化、零表写入、零时间戳修改。
   - 原子写事务接入 `trackAppWrite` 与 `runDataWrite`，顺序校验持久代次（最高优先级）→ 来源词本 → 活跃轮次阻断 → 完整业务快照（涵盖 `SpellingCard` 全字段、目标词 `spellingReviews` 计数防同毫秒重置再练 ABA 竞态、共享成员与阻断轮次；不受无关词条、切换当前词本或跨学习日干扰）→ 有效目标，按 1,000 条分块仅删除明确目标 `spellingCards`，异常整笔回滚。
   - 合法重置完整保留 `spellingReviews`、正确率与有效学习时长、当日已完成拼写计数、已完成与历史会话、8B 错词/已答记录、背诵与巩固全部数据、词本成员、自定义词条、个人笔记、`dailyPlans`、`settings` 与 `runtimeState3.generation`；下次评分从新拼写卡重新累计连续无提示拼对次数，且与备份 v4 导出/校验/恢复完全兼容。
2. **活跃拼写轮次安全限制策略与 8C-2 衔接**：
   - 因既有拼写会话采用固定非空 `queue`、`operationId` 稳定映射及备份 v4 对手动子序列与已提交位置的严格校验，本批不对活跃拼写队列做静默裁剪、强制完结或伪造评分；对仍在现存词本活跃拼写轮次待答队列（`queue.slice(position)` 且成员有效）中的可重置目标，提交前明确提示受阻轮次与单词（区分当前待答词与未作答待办词），写事务拒绝提交（`active-session-conflict`，零写入），引导用户先完成练习或留待 8C-2 轮次管理功能处理。
   - 已完成轮次、已删除起始词本的失效轮次、以及活跃轮次中已评分且不再待答的词条均正常放行。
3. **正式界面接入（`SpellingResetSheet.tsx`、`WordbookDetailPage.tsx`、`WordDetailPage.tsx`）**：
   - 单词本完整词表批量操作栏新增「重置拼写」（与「重置背诵」明确区分，保留仅作用于当前已加载成员规则与 320px 响应式布局）。
   - 共用 `WordDetail` 拼写学习状态区新增「重置拼写状态」，覆盖查词详情、单词本窄屏/宽屏双栏、背诵翻面弹层、拼写已答词表弹层及深链接，不扰动背景答题输入、提示、翻面或断点；重置后明确区分当前未拼写状态与保留的历史拼写记录（绝不宣称「从未拼写过该单词」）。
   - 危险确认弹层默认聚焦安全「取消/关闭」按钮（且在预览状态切换期间持久挂载不丢焦点），遵守 `useModalLayer` 嵌套模态隔离与 `busy` 保护，阻断同事件循环双击重复提交；区分「重置已提交，当前状态暂时无法重新读取」与写失败，仅提供只读「重新核对状态」按钮，绝不诱导重复执行危险操作；前台返回自动同步最新拼写状态且不触碰 8A 笔记草稿。

### 性能实测（Windows / Node + fake-indexeddb）

在 `src/services/spelling-reset.test.ts`（CE-25，5,000 词主本 + 500 词共享本）中无截断实测：
- **100 个目标**：预览 `10.8–18.5 ms`，原子重置 `11.1–22.6 ms`（实际重置 100）。
- **1,000 个目标**：预览 `22.4–58.2 ms`，原子重置 `30.3–67.7 ms`（实际重置 1,000）。
- **5,000 个目标**：预览 `77.5–190.0 ms`，原子重置 `131.3–293.8 ms`（实际重置 5,000）。

### 生产构建截图（25 张）

执行 `npm run build` 后运行 `node e2e/spelling-state-reset-screenshots.mjs`（全视口 0 横向溢出、0 页面异常、0 遮挡），截图保存于 `docs/screenshots/spelling-state-reset/`：

| 场景 | 320 × 568 | 390 × 844 | 820 × 1180 | 1180 × 820 | 1440 × 900 | 深色（390 × 844） |
| --- | --- | --- | --- | --- | --- | --- |
| 单词本批量重置入口 | [320x568](screenshots/spelling-state-reset/320x568-batch-entry.png) | [390x844](screenshots/spelling-state-reset/390x844-batch-entry.png) | [820x1180](screenshots/spelling-state-reset/820x1180-batch-entry.png) | [1180x820](screenshots/spelling-state-reset/1180x820-batch-entry.png) | [1440x900](screenshots/spelling-state-reset/1440x900-batch-entry.png) | [深色](screenshots/spelling-state-reset/390x844-batch-entry-dark.png) |
| 多词批量确认与跨词本共享提示 | [320x568](screenshots/spelling-state-reset/320x568-batch-shared-confirm.png) | [390x844](screenshots/spelling-state-reset/390x844-batch-shared-confirm.png) | [820x1180](screenshots/spelling-state-reset/820x1180-batch-shared-confirm.png) | [1180x820](screenshots/spelling-state-reset/1180x820-batch-shared-confirm.png) | [1440x900](screenshots/spelling-state-reset/1440x900-batch-shared-confirm.png) | [深色](screenshots/spelling-state-reset/390x844-batch-shared-confirm-dark.png) |
| 无有效目标提示 | — | [390x844](screenshots/spelling-state-reset/390x844-no-target.png) | — | — | — | — |
| 词条详情重置入口 | — | [390x844](screenshots/spelling-state-reset/390x844-detail-entry.png) | — | [1180x820](screenshots/spelling-state-reset/1180x820-detail-entry.png) | — | [深色](screenshots/spelling-state-reset/390x844-detail-entry-dark.png) |
| 单词确认弹层 | — | [390x844](screenshots/spelling-state-reset/390x844-single-confirm.png) | — | — | — | [深色](screenshots/spelling-state-reset/390x844-single-confirm-dark.png) |
| 活跃轮次安全阻断提示 | — | [390x844](screenshots/spelling-state-reset/390x844-active-session-blocked.png) | — | — | — | [深色](screenshots/spelling-state-reset/390x844-active-session-blocked-dark.png) |
| 已移出原词本仍受未推进轮次阻断（NB-1） | — | [390x844](screenshots/spelling-state-reset/390x844-active-session-removed-member-blocked.png) | — | — | — | [深色](screenshots/spelling-state-reset/390x844-active-session-removed-member-blocked-dark.png) |
| 冲突后重新确认 | — | [390x844](screenshots/spelling-state-reset/390x844-conflict-reconfirm.png) | — | — | — | — |
| 重置后未拼写态及保留历史 | — | [390x844](screenshots/spelling-state-reset/390x844-after-reset-history.png) | — | — | — | [深色](screenshots/spelling-state-reset/390x844-after-reset-history-dark.png) |

### PR #27 首次独立审查定向修复验收（审查基线 `2ac09f7339d9501d35720e3d41aa4a24c2227ab6`）

按项目经理裁定完成全部 6 项缺陷（P0-1 / P1-1 / P2-1 / P2-2 / P3-1 / P3-2）与 1 项防御性加固（NB-9），未改动 FSRS-6、Dexie v3（原生版本 30）、13 张用户逻辑表与索引、备份格式 v4、既有 `operationId`/队列结构、8A 笔记锁、8B 只读服务或第七批独立导出：

1. **P0-1（NB-1）**：`src/services/spelling-reset.ts` 移除活跃轮次待答区间的临时成员关系放行过滤，改为凡现存词本活跃拼写会话的持久化 `queue.slice(Math.max(0, session.position))` 包含可重置目标即在预览与写事务内双重阻断（混合批量整批原子拒绝，零写入），并新增 `removedFromSessionWordbookIds` 供 `SpellingResetSheet.tsx` 准确说明「即使单词已经移出原词本，也需要先处理该轮次，才能安全重置拼写状态」与「来源词本：…」。持久游标合法推进越过目标后解除阻断且 Backup v4 往返合法；现有入口难以解除的历史残留轮次登记交由 **8C-2 活跃轮次管理**承接。
2. **P1-1（NB-5）**：`WordDetailPage.tsx` 与 `WordbookDetailPage.tsx`（含嵌入 `MemberDetail` `onSpellingReset`）在写事务成功提交后、任何成功 Toast/父回调/状态回填前后双重核实持久 `getDataGeneration()`，严格分离 A（写前恢复）、B（写后恢复最高优先级终态：`数据已恢复，刚才提交的重置可能已被恢复覆盖。请重新打开页面并核对当前数据。`，无成功 Toast、无 `G+1` 状态写入、不可被迟到回调覆盖）、C（写后 `generation-unavailable` 只读重核不误报恢复）、D（写后普通读失败保留已提交语义与只读重核）与 E（同代次确认成功并如实展示他页新练卡片且不重复删除）。
3. **P2-1（NB-6）**：`WordDetailPage.tsx` 将历史首读、分页加载、重置后重读及 `handleRecheckSpellingAfterReset` 统一纳入 `wordVisitSeqRef` + `historySeqRef` + `spellingResetOpSeqRef` 隔离，切词同步复位旧锁，同词刷新保留已展开的拼写 FSRS 面板，零影响 8A 笔记与 8B 归属刷新。
4. **P2-2（NB-7）**：`WordbookDetailPage.tsx` 绑定 `sourceBookId`、`query`、`bookVisitSeq`、`queryVisitSeq`、`opSeq` 与 `generation`，切本退出选择并复位新访问锁，彻底隔离迟到 Toast、清选区、错误态与列表更新。
5. **P3-1 & P3-2**：预览与重置统一强制 `source.kind === 'word'` 去重后严格单目标（`wordIds.length === 1`）并严格校验 `expectedGeneration`/`generation` 非负安全整数，非法参数统一抛 `SpellingResetError('invalid-input')`（不误报 `generation-changed`）。
6. **NB-9（同步防御性加固）**：两页在预览/重读首个 `await` 前同步置位 `spellingResetPreviewLoadingRef` 并清空 `spellingResetPreviewRef`，`handleConfirmSpellingReset` 同步阻断同事件循环重读 + 点击旧确认及各类不可提交状态（0 次调用 `resetSpellingState`）。
7. **NB-14 大规模历史评分索引查询实测与登记**：不重构核心查询架构；Windows / Node + fake-indexeddb 下实测 `50,000` 条历史 `spellingReviews` 单目标预览 `3.7 ms` / 100 词批量预览 `358.3 ms` / 重置 `333.3 ms`，`100,000` 条历史 `spellingReviews` 单目标预览 `2.5 ms` / 100 词批量预览 `688.0 ms` / 重置 `674.7 ms`（零超时、零截断、历史流水全保留），移动端真机内存与延迟评估登记至后续真机验收。

**定向修复自动化验证结果**：
- **Vitest 单元与界面集成**：新增 `src/services/spelling-reset-review-fixes.test.ts`（6 项）与 `src/pages/__tests__/spelling-reset-review-fixes.test.tsx`（7 项），覆盖 NB-1a–h、NB-5a–h、NB-6a–d、NB-7a–d、NB-9a–c、P3-1、P3-2；新增测试连续 3 次 **13/13**、本批 4 文件联合 **27/27**、默认并行**连续 3 次全量 `npm test` 全部 70 文件 552/552 通过（0 失败、0 跳过）**。
- **TypeScript 检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + Service Worker precache 13 项）通过。
- **双端生产 PWA 回归（Chromium + WebKit 串行，合计 126 通过 / 0 失败 / 12 历史归档跳过）**：
  - `e2e/spelling-state-reset.spec.ts`（含新增 NB-1 实景用例 4）：**8/8 通过**（Chromium 4/4、WebKit 4/4）。
  - `e2e/study-readonly-interfaces.spec.ts`：**6/6 通过**。
  - `e2e/word-note-conflict.spec.ts`：**6/6 通过**。
  - `e2e/independent-data-export.spec.ts`：**10/10 通过**。
  - `e2e/spelling-ui.spec.ts` + `e2e/wordbook-refinement.spec.ts` + `e2e/search-word-detail-refinement.spec.ts` + `e2e/backup.spec.ts`：**88 通过 / 0 失败 / 12 跳过**（`backup.spec.ts` 6 项历史构建归档迁移双端按既有条件跳过）。
  - `e2e/phase5-ui.spec.ts`（`UI-P1-1`）：**8/8 通过**。

### PR #27 第二轮最小定向修复验收（待修复基线 `d5631971e42e08d031d00ffa08fb1255cca8f481`，远端 CI `51600612178`）

第一轮全部 6 项缺陷（P0-1 / P1-1 / P2-1 / P2-2 / P3-1 / P3-2）与 NB-9 同步加固均已独立复验通过并关闭；本轮仅在 `src/pages/WordDetailPage.tsx` 与 `src/pages/WordbookDetailPage.tsx` 最小修复复验新增的 2 项界面状态 P2 缺陷，零触碰核心服务、公共契约、数据库、备份、8A/8B 或第七批导出，无视觉变更：

1. **NEW-P2-1（NB-16，`WordDetailPage.tsx`）**：抽取统一辅助函数 `resetHistoryPaginationState` / `advanceHistorySeq` 并增加按类型序号 `historyMoreSeqRef`，覆盖 `loadHistory`（含静默前台刷新）、词条访问切换、重置后历史核对与手动 `handleRecheckSpellingAfterReset` 全部递增 `historySeqRef` 路径，同步清理被废弃分页持有的锁、loading 与错误态；旧分页迟到 `resolve`/`reject`/`finally` 绝不覆盖新卡片、不写过期历史、不注入旧错误、不提前释放新分页锁，双侧并发分页及 61+ 条连续分页至末尾零重复零遗漏。
2. **NEW-P2-2（NB-18，`WordbookDetailPage.tsx`）**：引入 `spellingResetVerifySeqRef` 与只读 `runPostCommitVerifyForQuery`，在 `spellingResetPostCommit.kind === 'verifying'` 期间若同词本发生搜索、清空搜索、筛选、排序、升降序或连续查询切换（含 `A→B→A`），将持久代次 + 统计 + 列表只读核对安全转交给最新查询（不无条件清空 `verifying` 提前开放写入口）；同代次核对通过后恢复合法重置入口且不弹旧成功 Toast，期间发生完整恢复仍保持 `generation-changed` 最高终态优先级，`generation-unavailable` 与普通读失败保留明确只读「重新核对状态」入口且普通切查询绝不清除 `generation-unavailable`。

**第二轮验证结果**：
- **Vitest 单元与界面集成**：在 `src/pages/__tests__/spelling-reset-review-fixes.test.tsx` 新增 4 组测试（覆盖 NB-16a–g 与 NB-18a–i，13 表逐值零额外写入及二次合法重置校验）；本文件连续 3 次 **11/11**、本批 4 文件联合 **31/31**、默认并行**连续 3 次全量 `npm test` 全部 70 文件 556/556 通过（0 失败、0 跳过）**。
- **构建**：`npm run build`（4 套 `tsconfig` + Vite + SW precache 13 项）通过。
- **双端生产 PWA 回归（Chromium + WebKit 串行，合计 54/54 通过、0 失败、0 跳过）**：
  - 全量：`spelling-state-reset.spec.ts` **8/8**、`study-readonly-interfaces.spec.ts` **6/6**、`word-note-conflict.spec.ts` **6/6**。
  - 直接相关回归：`wordbook-refinement.spec.ts` **16/16**、`search-word-detail-refinement.spec.ts` **10/10**、`spelling-ui.spec.ts` 定向 **8/8**。

### 自动化验证结果

- **Vitest 单元与界面集成**：保留原有 525 项并新增 14 项（`spelling-reset.test.ts` 9 项 + `spelling-state-reset.test.tsx` 5 项，覆盖 CE-1 至 CE-25），默认并发**连续 3 次全量 `npm test` 全部通过（均 68 文件 539/539 通过，0 失败、0 跳过）**。
- **TypeScript 严格检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + Service Worker precache 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e`（WebKit + Edge 全量词典）**6/6 通过**。
- **双端生产 PWA 回归（Chromium + WebKit 串行，合计 124 通过 / 0 失败 / 12 历史归档跳过）**：
  - `e2e/spelling-state-reset.spec.ts`（已注册至 `playwright.pwa.config.ts`）：**6/6 通过**（Chromium 3/3、WebKit 3/3）。
  - `e2e/spelling-ui.spec.ts`：**40/40 通过**。
  - `e2e/wordbook-refinement.spec.ts`：**16/16 通过**。
  - `e2e/study-readonly-interfaces.spec.ts`：**6/6 通过**。
  - `e2e/independent-data-export.spec.ts`：**10/10 通过**。
  - `e2e/word-note-conflict.spec.ts`：**6/6 通过**。
  - `e2e/search-word-detail-refinement.spec.ts`：**10/10 通过**。
  - `e2e/backup.spec.ts`：**22 通过 / 0 失败 / 12 跳过**（缺历史产物环境变量的 6 项双端历史归档迁移用例按既有条件跳过）。
  - `e2e/phase5-ui.spec.ts`（`UI-P1-1` 危险确认与嵌套模态隔离路径）：**8/8 通过**。

---

## 阶段五第八批 C-2a：未完成轮次管理数据与核心服务验收及 8C-2b 交接

- **分支与基线**：`ag/session-abandon-core`，基于已核实 `main` `7906c4a2a52aa999f874408f689e6783df640832`（PR #27 已合并，main CI `51618468440` 与 Pages `51618468448` 均成功）。
- **本批界面边界（仅做 CE-38 最小只读兜底，严禁提前实施 8C-2b）**：
  - `SpellingRoundPage.tsx`：当深链接或恢复的 v5 备份命中 `view.state === 'abandoned'` 时，隐藏作答输入框、提示与进度推进，安全展示「本轮拼写已放弃」只读提示卡、放弃前真实已评分统计（如存在）及「返回拼写」「返回首页」纯导航出口，严格零写入。
  - `ConsolidationRoundPage.tsx`：当命中 `view.state === 'abandoned'` 时，隐藏翻面/四档评分及继续巩固按钮，安全展示「本轮巩固已放弃」只读提示卡与「返回今日巩固」「返回首页」纯导航出口，严格零写入；`consolidation-ui.ts` 补齐 `round-abandoned` 错误文案映射。
  - 未在拼写页、今日巩固页、拼写重置受阻弹层或全局导航新增任何放弃按钮、管理抽屉或危险确认弹窗；保留所有既有 5 视口与深色模式布局、普通退出保留断点行为、8A 笔记锁、8B 只读面板与 8C-1 拼写重置交互。
- **核心验证结论**：
  - 3 次默认并行全量 `npm test`：**72 文件 589/589 全通过**（`16.57s` / `16.21s` / `16.32s`，含 `src/pages/__tests__/session-abandon-readonly.test.tsx` 覆盖 CE-38 跨 5 页零写入验证）。
  - `npm run build` 通过；`npm run test:e2e` **6/6 通过**。
  - Chromium + WebKit 双端真实 `7906c4a` 跨构建生产迁移专项 `e2e/v4-migration-7906c4a.spec.ts`（`WORDFLOW_7906C4A_DIST`，覆盖 PWA-1..PWA-12）：**8/8 全通过（0 跳过）**。
  - Chromium + WebKit 双端 9 套核心回归（`backup`、`pwa`、`pwa-audit`、`spelling-ui`、`consolidation-ui`、`spelling-state-reset`、`study-readonly-interfaces`、`independent-data-export`、`settings-data-management-refinement`）：**140 通过、0 失败、12 项历史构建归档跳过**；其余 13 套 Chromium CI 回归 **69 通过、0 失败、3 项历史归档跳过**。
- **8C-2b 正式界面与交互交接清单（待单独授权实施）**：
  1. **拼写入口未完成轮次管理（`SpellingPage.tsx`）**：消费 `listUnfinishedSpellingSessions()`，在当前词本可续练列表基础上提供折叠/抽屉入口查看并管理全部未完成拼写轮次（含非当前词本、已删除词本、往日学习日、额度耗尽及成员临时移出导致的不可直接续练断点），普通退出继续保留断点。
  2. **今日巩固入口未完成轮次管理（`ConsolidationPage.tsx`）**：消费 `listUnfinishedConsolidationSessions()`，支持查看并管理当前及非当前/已删除词本、往日、`awaiting-continuation` 与 `no-pending-words` 等全部未完成巩固轮次。
  3. **危险确认弹层（新建共享 `AbandonSessionSheet` / 复用 `Sheet` + `useModalLayer`）**：调用 `previewAbandonSession()` 展示练习类型、来源词本（含已删状态）、开始日期、真实已答/已评分数量（区别于游标位置，绝不展示用户错误输入）、剩余待办数、明确承诺「已完成记录与学习状态会保留」及「放弃后无法继续原轮次」；默认聚焦安全「取消/关闭」，支持 `busy` 保护、同事件循环防双击、`preview-changed` 自动刷新重核、`already-abandoned`/`already-completed` 平滑收口、`generation-changed` 最高终态锁定与 `generation-unavailable` 只读重核，取消/关闭/预览严格零写入。
  4. **8C-1 拼写状态重置受阻引导（`SpellingResetSheet.tsx`）**：当 `blockingActiveSessions.length > 0` 时提供受控引导（或直接跳转/展开受阻拼写轮次管理入口），用户主动逐个确认放弃全部受阻活跃拼写轮次后返回重新核对并解除 8C-1 阻断（同一词被多轮次引用时须逐个确认，不静默批量放弃）。
  5. **旧页面/深链接、避免误触与视觉验收**：继续复用 8C-2a 已落地的「本轮拼写已放弃 / 本轮巩固已放弃」安全兜底与历史只读回顾；将放弃入口置于二级管理/明确危险操作区避免与普通退出误触；不提供删除历史记录功能、不改动背诵轮次、不新增主题或修改全局导航；交付 5 视口（320–1440px）与深色模式截图及双端生产 PWA E2E（含 CE-19 / CE-20 界面专属并发场景）。

### PR #28 首轮最小定向修复（P1-1 / P2-1 / P2-2 / P2-3 / P3-1 / P3-2）

- **修复基线**：`bc48bc192860c34b10569dc2546f16540def6edd`（初审远端 CI `51726458925`：`test-and-build` 72 文件 589/589 通过；`pwa-browser` 139 通过 / 13 跳过，其中 4 项为未注入 `WORDFLOW_7906C4A_DIST` 的 `7906c4a` 跨构建用例，本地开发与 Carbon 独立审查双端均 8/8 通过；其余 9 项为既有历史归档跳过）。
- **核心修复要点**：
  - **P1-1（NB-21）**：两套放弃确认凭证 `confirmation` 均显式绑定持久 `generation`，全量恢复同数据后旧凭证配合新代次报 `preview-changed`、配合旧代次报 `generation-changed`，零写入。
  - **P2-1（NB-13）**：写服务按 `max(clock(), startedAt, updatedAt, 本轮已提交评分/巩固最大时间戳)` 防止时间回拨并拒绝非法时钟；Backup v5 同步补齐 `abandonedAt >= startedAt` 校验（不改动 v1–v4 历史契约）。
  - **P2-2（NB-25） & P2-3（NB-27）**：预览与写事务复用同一事务内有效资格计算，`wordbook` 核来源本成员、`allWordbooks` 加载全量现存词本与 `listUnfinishedSpellingSessions`/`getSpellingSession` 保持一致、`daily` 拼写另绑定有效剩余目标的持久化 `SpellingCard` 状态、巩固绑定成员存在与 `recallCard.firstLearnedAt` 匹配；排除 `activeWordbookId`、自然时钟/跨日、无关词条/词本/评分及 `dailyPlans` 目标调整。
  - **P3-1**：三个只读公共函数统一改为 `async function`，非法参数一律返回 rejected Promise（`.catch()` 与 `Promise.all` 可捕获）；同步修正 `INTERFACES.md` 与 `generation` 必填说明。
  - **P3-2**：新增 `database.test.ts` 2,001 单主键 + 4,001 复合主键真实多批迁移与第 2 批次失败回滚重试测试；登记 `primaryKeys()` 峰值、十万级游标分页优化、真机低存储升级与历史构建迁移常态化 CI 四项后续工程观察事项。
- **验证结果**：3 次定向回归 **100/100 × 3**、4 套核心联合 **101/101**、3 次默认并行全量 `npm test` **72 文件 598/598 × 3**（`13.55s` / `13.88s` / `13.91s`）、`npm run build` 通过；Chromium + WebKit 双端生产 PWA **84 通过、0 失败、12 项历史归档跳过**（其中 `v4-migration-7906c4a.spec.ts` **8/8 零跳过**）。
- **合并状态**：PR #28 已正式合并至 `main`（`15b14a453059d24d1cd7cf17324e4ecfce9824ec`，main CI `51804030339` 成功，Pages `51804030368` build 与 deploy 均成功），8C-2a 正式完成。

---

## 阶段五第八批 C-2b：未完成轮次管理界面、放弃安全交互及拼写重置联动验收

- **分支与基线**：`ag/session-abandon-ui`，基于已核实 `main` `15b14a453059d24d1cd7cf17324e4ecfce9824ec`（PR #28 已合并，main CI `51804030339` 与 Pages `51804030368` 均成功）。
- **边界遵守**：严格复用 8C-2a 核心服务完成真实 UI 与端到端闭环；未改动数据库 v4 Schema / 索引 / 物理表、Dexie 版本与 Backup v5、迁移与 SW 切换协议、`runDataWrite` 与持久代次、FSRS-6、8C-2a / 8C-1 / 8A / 8B / 导出核心服务、全局导航 / 主题 / 图标或项目依赖；页面/组件/Hooks 零 Dexie 直接导入；不实施背诵轮次放弃、不提供删除历史记录、未提前进入 8D。

### 实际界面能力与安全机制

1. **未完成拼写与巩固轮次管理（`UnfinishedSessionsSheet.tsx`、`SpellingPage.tsx`、`ConsolidationPage.tsx`）**：
   - `SpellingPage` 与 `ConsolidationPage` 均提供常驻可达的「管理未完成练习」入口（无当前词本、目标为 0、额度耗尽、无候选词、词典不可用或主候选读取失败时均独立可用；管理读取失败不阻塞正常学习入口）。
   - 按需只读调用 `listUnfinishedSpellingSessions(expectedGeneration)` 与 `listUnfinishedConsolidationSessions(expectedGeneration)`，覆盖当前词本、非当前词本（显式提供「切换至『…』」安全切本入口并在切本成功后重读最新状态，绝不自动切本）、已删除来源词本（不提供无效续练、不创建同名替代词本）、往日学习日、额度耗尽、无有效待办、`allWordbooks` 与无 `spelling` 字段旧轮次、`awaiting-continuation` 及重复待办；前端每批 20 条内存分批展示避免静默截断，支持有界合并前台刷新；打开/关闭纯只读零写入。
   - 拼写卡片准确展示真实已答 `scoredCount` / `uniqueAnsweredCount`（绝不用 `position` 冒充）、持久剩余队列 `remainingCount` 与当前可练 `actionableRemainingCount`（不将无有效待办的活跃轮次伪装为自然完成）；巩固卡片准确区分 `scoredCount`、`uniqueScoredWordCount`、`remainingCount`、`actionableRemainingCount` 与 `repeatingCount`（绝不用 `snapshotCount - remainingCount` 推算）。
2. **共享危险确认与写后代次隔离（`AbandonSessionSheet.tsx`）**：
   - 所有放弃入口统一打开 `AbandonSessionSheet`，实时调用 `previewAbandonSession` 并在提交时严格使用同一成功预览返回的 `(kind, sessionId, confirmation, generation)` + `confirmed: true`（绝不使用新 Context `generation` 替换旧预览代次，绝不展示用户错拼原文、未答答案或未翻面释义）。
   - 完整实现 16 态状态机（含 `loading-preview`、`ready`、`refreshing`、`submitting`、`preview-changed`、`already-completed`、`already-abandoned`、`session-not-found`、`generation-changed`、`generation-unavailable`、`preview-failed`、`submit-failed`、`committed-verifying`、`committed-reload-failed`、`committed-gen-unavailable`、`committed-restored`），默认聚焦安全「取消/关闭」、`busy` 锁防关闭、同步 ref 拦截同事件循环双击与 `focus + click` 竞态、`preview-changed` 自动只读重读并强制再次确认（绝不自动提交）、在途写操作不因卸载取消并持续受 `trackAppWrite` 保护。
   - 提交成功后执行写前/写后双阶段代次核实与只读页面/列表刷新：重读失败明确提示「本轮已放弃，但当前状态暂时无法重新读取。」并仅提供只读「重新核对状态」（零重复放弃写入）；写后发生无广播完整恢复立即进入最高优先级终态「数据已恢复，刚才提交的放弃操作可能已被恢复覆盖，请重新打开页面核对当前状态。」且不可被迟到 Toast/错误/刷新覆盖。
3. **练习页放弃入口与 CE-44 嵌套联动（`SpellingPresentation.tsx`、`SpellingRoundPage.tsx`、`ConsolidationRoundPage.tsx`）**：
   - 正常答题态在「已答」/「词表」`ResponsivePanel` 底部提供低干扰「放弃此轮练习」，暂停/受阻/额度耗尽/无有效待办/已删本活跃态在对应状态卡内提供放弃入口；普通「退出」保持保留断点语义；已完成或已放弃态隐藏放弃入口。
   - 打开与取消确认保留拼写输入草稿、提示、`operationId`、当前题目、巩固翻面状态与真实断点，暂停前台展示计时且不抢移动端焦点；存在在途评分/提示/续练写入时同步阻断并发放弃；确认放弃后停止在途语音播放、清理失效反馈引用并收敛至只读已放弃页；拼写页嵌套打开 `WordDetail` → `SpellingResetSheet` 原地放弃当前活跃轮次时同步通知背景 `SpellingRoundPage` 立即停止继续作答与评分（CE-44）。
4. **8C-1 拼写重置受阻原地联动（`SpellingResetSheet.tsx`、`WordDetailPage.tsx`、`WordbookDetailPage.tsx`）**：
   - 每个阻断活跃拼写轮次独立展示「放弃此轮」按钮（不默认全选、不自动批量放弃、不自动重置）；原地经 `AbandonSessionSheet` 确认放弃并核实后立即作废旧重置预览凭证并重调 `previewSpellingReset`；多轮次阻断逐个解除，全部解除后仍须用户再次明确确认重置；取消重置后已完成的放弃保留且不删 `spellingCards`；放弃后重置预览重读失败仅提供只读「重新核对状态」零重复放弃、零自动重置。
5. **已放弃轮次历史与错词重练（`SpellingRoundPage.tsx`、`ConsolidationRoundPage.tsx`）**：
   - 已放弃拼写页展示「本轮拼写已放弃」、真实评分数/错词数/正确率/有效用时、只读「查看已答单词」「查看本轮错词」（零错误输入泄露），无自然完成庆祝文案，复用 8B 错词重练契约（`getSpellingRoundReview` + `startSpellingSession` `selection: 'manual'`、无 `limit` 截断、仅计 `Again`、核验原词本/当前词本/成员/解析/释义/听写/代次、保留原 `requestId` 失败重试、原已放弃轮次保持永久已放弃）。
   - 已放弃巩固页展示「本轮巩固已放弃」、真实评分次数/不同词数/四档分布/有效用时与已练习词表，消除全部待办与重复待办标签，绝不调用 `startNewConsolidationRound`；零评分放弃呈现简洁空态且不伪造 `0%`。

### 生产构建截图（27 张）

执行 `npm run build` 后运行 `node e2e/session-abandon-ui-screenshots.mjs`（校验 5 视口 0 横向溢出、0 页面错误、安全「取消」默认聚焦及危险按钮触控高度 `>= 44px`），截图保存于 `docs/screenshots/session-abandon-ui/`：

| 场景 | 320 × 568 | 390 × 844 | 820 × 1180 | 1180 × 820 | 1440 × 900 | 深色（390 × 844） |
| --- | --- | --- | --- | --- | --- | --- |
| 拼写未完成管理（含当前/非当前/已删本） | [320x568](screenshots/session-abandon-ui/320x568-spelling-management.png) | [390x844](screenshots/session-abandon-ui/390x844-spelling-management.png) | [820x1180](screenshots/session-abandon-ui/820x1180-spelling-management.png) | [1180x820](screenshots/session-abandon-ui/1180x820-spelling-management.png) | [1440x900](screenshots/session-abandon-ui/1440x900-spelling-management.png) | [深色](screenshots/session-abandon-ui/390x844-spelling-management-dark.png) |
| 放弃轮次危险确认 | [320x568](screenshots/session-abandon-ui/320x568-abandon-confirm.png) | [390x844](screenshots/session-abandon-ui/390x844-abandon-confirm.png) | [820x1180](screenshots/session-abandon-ui/820x1180-abandon-confirm.png) | [1180x820](screenshots/session-abandon-ui/1180x820-abandon-confirm.png) | [1440x900](screenshots/session-abandon-ui/1440x900-abandon-confirm.png) | [深色](screenshots/session-abandon-ui/390x844-abandon-confirm-dark.png) |
| 写入冲突重确认提示 | — | [390x844](screenshots/session-abandon-ui/390x844-abandon-conflict.png) | — | — | — | — |
| 已放弃拼写历史与错词重练 | [320x568](screenshots/session-abandon-ui/320x568-abandoned-spelling-history.png) | [390x844](screenshots/session-abandon-ui/390x844-abandoned-spelling-history.png) | — | — | [1440x900](screenshots/session-abandon-ui/1440x900-abandoned-spelling-history.png) | [深色](screenshots/session-abandon-ui/390x844-abandoned-spelling-history-dark.png) |
| 巩固未完成管理（含重复待办） | — | [390x844](screenshots/session-abandon-ui/390x844-consolidation-management.png) | — | [1180x820](screenshots/session-abandon-ui/1180x820-consolidation-management.png) | — | [深色](screenshots/session-abandon-ui/390x844-consolidation-management-dark.png) |
| 已放弃巩固历史 | — | [390x844](screenshots/session-abandon-ui/390x844-abandoned-consolidation-history.png) | — | — | — | [深色](screenshots/session-abandon-ui/390x844-abandoned-consolidation-history-dark.png) |
| 8C-1 拼写重置受阻联动 | — | [390x844](screenshots/session-abandon-ui/390x844-reset-blocked-linkage.png) | — | [1180x820](screenshots/session-abandon-ui/1180x820-reset-blocked-linkage.png) | — | [深色](screenshots/session-abandon-ui/390x844-reset-blocked-linkage-dark.png) |
| 多层嵌套模态（重置→放弃确认） | — | [390x844](screenshots/session-abandon-ui/390x844-nested-modal-reset-abandon.png) | — | [1180x820](screenshots/session-abandon-ui/1180x820-nested-modal-reset-abandon.png) | — | — |

### 自动化验证结果与留存待办

- **Vitest 单元与界面集成**：新增 `src/pages/__tests__/session-abandon-management.test.tsx`（5 项）、`session-abandon-concurrency.test.tsx`（5 项）、`session-abandon-flows.test.tsx`（7 项）完整覆盖 **CE-1 至 CE-45** 与 13 表/代次逐值核对；新增专项连续 3 次 **17/17 × 3**（`2.77s` / `2.77s` / `2.70s`）；默认并行**连续 3 次全量 `npm test` 全部 75 文件 615/615 通过（0 失败、0 跳过）**。
- **TypeScript 严格检查与生产构建**：`npm run build`（4 套 `tsconfig` + Vite + Service Worker precache 13 项）通过。
- **普通 Playwright 浏览器测试**：`npm run test:e2e`（WebKit + Edge 全量 38,243 词典）**6/6 通过**。
- **双端生产 PWA 回归（Chromium + WebKit 串行，合计 182 通过 / 0 失败 / 12 项历史构建归档跳过）**：
  - `e2e/session-abandon-ui.spec.ts`（已注册至 `playwright.pwa.config.ts`）：**8/8 通过**（Chromium 4/4、WebKit 4/4）。
  - `e2e/spelling-ui.spec.ts`：**40/40**、`e2e/consolidation-ui.spec.ts`：**14/14**、`e2e/spelling-state-reset.spec.ts`：**8/8**、`e2e/study-readonly-interfaces.spec.ts`：**6/6**、`e2e/word-note-conflict.spec.ts`：**6/6**、`e2e/study-experience-refinement.spec.ts`：**8/8**。
  - `e2e/phase5-ui.spec.ts`（`UI-P1-1`）：**8/8**、`e2e/wordbook-refinement.spec.ts`：**16/16**、`e2e/search-word-detail-refinement.spec.ts`：**10/10**、`e2e/home-plan-refinement.spec.ts`：**10/10**、`e2e/v4-migration-7906c4a.spec.ts`（`WORDFLOW_7906C4A_DIST`）：**8/8 零跳过**、`e2e/pwa-audit.spec.ts`：**18/18**、`e2e/backup.spec.ts`：**22 通过 / 12 历史归档跳过**。
- **真机待验与 8D 交接**：桌面模拟与 Windows WebKit 不替代 iPhone / iPad Safari 真机软键盘、语音取消、PWA 切后台恢复与低内存实测；继续原样保留 8D 历史技术债清单（`PLAN-P3-1`、`IMPORT-P3-1`、`STAT-P3-NEW-1`、`STAT-P3-NEW-2`、既有测试稳定性清单含 `study-experience-refinement.test.tsx:627` 与 76 并发下偶发的 `search-word-detail-review-fixes.test.tsx:696`、8B 永久回归覆盖缺口）留待后续 8D 独立处理。

### PR #29 首次独立审查最小定向修复（P1-1 / P2-1 / P3-1）

- **修复基线**：分支 `ag/session-abandon-ui`，修复前 HEAD `212a66f10215d60510434cdc291f4f3c115fc299`，原远端 CI `51813724315`，`main` 基线 `15b14a453059d24d1cd7cf17324e4ecfce9824ec`。严格限定产品改动于 `src/components/UnfinishedSessionsSheet.tsx`、`src/components/AbandonSessionSheet.tsx`、`src/pages/SpellingPage.tsx`。
- **修复要点**：
  - **P1-1（NB-3）**：`UnfinishedSessionsSheet.tsx` 在 `focus`/`pageshow`/有效 `visibilitychange` 触发时于 `queueMicrotask` 和首个 `await` 之前同步置位 `foregroundPendingRef` 与 `refreshing`，并在 `handleSwitchWordbook`、`handleResumeSpelling`、`handleResumeConsolidation` 与双端「放弃此轮」入口统一执行 `canInitiateRowAction()` 同步校验（覆盖挂载、打开态、`actionBusyRef`、`inFlightRef`、`foregroundPendingRef`、代次终态、列表已核实状态与嵌套确认弹层互斥）；刷新期间禁用行内按钮、失败仅保留只读重试绝不重放旧点击、先发起的合法写事务遇前台刷新不取消并在结算后补读收敛。
  - **P2-1**：`AbandonSessionSheet.tsx` 在 `[targetKind, targetSessionId]` 目标切换与卸载清理中复位 `submittingRef`/`activeOpSeqRef`/`verifyingRef`，在 `handleConfirm` 与 `verifyPostCommit` 中双重校验 `openSessionSeq === sessionSeqRef.current` 与序号，保持已提交 A 写事务的 `trackAppWrite` 保护与 A 迟到 `resolve`/`reject`/`finally` 完全隔离，普通父组件重渲染同目标不解除提交锁。
  - **P3-1**：`SpellingPage.tsx` 新增 `sessionsInvalidated` 与 `expiredModeRef`，管理抽屉变更后父页刷新失败时立即隐藏未经核实的旧「未完成的练习」卡片（不误报已放弃失败、不误称「当前没有未完成轮次」、不重复调用 `abandonSpellingSession`），保留只读「重新读取」恢复剩余合法轮次，刷新期间遇完整恢复立即清除旧状态并进入 `expired` 终态。
- **定向与回归验证**：
  - 新增 `src/pages/__tests__/session-abandon-review-fixes.test.tsx`（10 项覆盖 **A1–A12**、**B1–B8**、**C1–C4** 与 13 表/代次逐值零额外写入）；`session-abandon-management.test.tsx` 最小同步 1 处等待前台合并刷新完成后再触发 CE-22；`e2e/session-abandon-ui.spec.ts` 新增第 5 项双端浏览器 P1-1（NB-3）同事件循环拦截测试。
  - 5 套 session-abandon UI 专项连续 3 次 **28/28 × 3**，`TZ=UTC` **28/28**，`TZ=Asia/Shanghai` **28/28**；默认并行**连续 3 次全量 `npm test` 全部 76 文件 625/625 通过（0 失败、0 跳过）**；`npm run build` 通过；Chromium + WebKit 双端生产 PWA 回归合计 **102/102 通过（0 失败、0 跳过）**（`session-abandon-ui.spec.ts` **10/10**、`spelling-state-reset.spec.ts` **8/8**、`study-readonly-interfaces.spec.ts` **6/6**、`spelling-ui.spec.ts` **40/40**、`consolidation-ui.spec.ts` **14/14**、`word-note-conflict.spec.ts` **6/6**、`home-plan-refinement.spec.ts` **10/10**、`phase5-ui.spec.ts` `UI-P1-1` **8/8**）。

### PR #29 第二轮最小定向修复（P1-NEW-1 / NB-13）

- **修复基线**：分支 `ag/session-abandon-ui`，修复前 HEAD `2a08acd2753d1cb0fe267e8e056ee9c1b504062a`，原远端 CI `51901644259`，`main` 基线 `15b14a453059d24d1cd7cf17324e4ecfce9824ec`。首轮 P1-1、P2-1、P3-1 及 NB-11/NB-12/NB-14/NB-15 均已通过独立复验关闭；本轮产品代码严格限定仅修改 `src/components/UnfinishedSessionsSheet.tsx`。
- **修复要点**：
  - 引入单调刷新需求版本计数器 `refreshDemandSeqRef`、`attemptedDemandSeqRef` 与 `coveredDemandSeqRef`；有效前台事件（`focus` / `pageshow` / `!document.hidden` 的 `visibilitychange`）在判断 `abandonTargetRef` / `actionBusyRef` / `inFlightRef` 前即同步递增 `refreshDemandSeqRef`，确保确认弹层打开期间（含微任务调度后才发现确认已开启的路径）绝不丢失刷新需求。
  - `canInitiateRowAction()` 同步校验 `refreshDemandSeqRef <= coveredDemandSeqRef && !pendingRefreshRef`；`handleCloseAbandon` 在存在未覆盖刷新需求时同步启动 `loadSessions({ silent: true })`（在首个 `await` 前置位 `inFlightRef` 与 `refreshing`），在同事件循环内阻断关闭确认后立即点击旧切本、拼写续练、巩固续练与再次打开放弃确认；无前台事件正常取消零额外读取立即恢复合法操作。
  - `loadSessions` 启动前捕获 `myTargetDemandSeq` 并仅在成功时推进 `coveredDemandSeqRef`，确保 `handleAfterAbandon` 已覆盖的需求在关闭时不重复读取，读取在途新触发的前台变化在关闭后自动尾随补读一次不丢失；读取失败安全留在错误态仅提供只读重试，终端恢复与关闭/切类型/卸载/StrictMode 完整复位。
- **定向与回归验证**：
  - `src/pages/__tests__/session-abandon-review-fixes.test.tsx` 新增 7 组覆盖 **NB-13a 至 NB-13l**（合计 17 项）与 13 表/代次逐值零额外写入核验；`session-abandon-management.test.tsx` 最小同步 1 处等待确认期 `focus` 触发的关闭后补读完成；`e2e/session-abandon-ui.spec.ts` 新增第 6 项真实浏览器 NB-13 回归。
  - `session-abandon-review-fixes.test.tsx` 连续 3 次 **17/17 × 3**，5 套 Session-Abandon UI 联合 **35/35**（含 `TZ=UTC` **35/35**）；默认并行**连续 3 次全量 `npm test` 全部 76 文件 632/632 通过（0 失败、0 跳过）**；`npm run build` 通过；Chromium + WebKit 双端生产 PWA 回归合计 **88/88 通过（0 失败、0 跳过）**：`session-abandon-ui.spec.ts` **12/12**、`spelling-state-reset.spec.ts` **8/8**、`study-readonly-interfaces.spec.ts` **6/6**、`spelling-ui.spec.ts` **40/40**、`consolidation-ui.spec.ts` **14/14**、`phase5-ui.spec.ts` `UI-P1-1` **8/8**。







<a id="phase5-8d1"></a>

## 阶段五第八批 8D-1 已知缺陷与统计测试

[PR #29](https://github.com/qingse138/WoldFlowr/pull/29) 合并到 `098cf868c4e9be4ee2f8075d2f5c1e59edb8109e`，main [CI](https://github.com/qingse138/WoldFlowr/actions/runs/51916866917) 与 [Pages](https://github.com/qingse138/WoldFlowr/actions/runs/51916866913) 成功。8D-1 分支为 `ag/phase5-known-issue-fixes`，等待独立审查。

### 复现与处理

- **PLAN-P3-1**。在真实写服务返回后令最终代次读取失败。他页修改唯一提交项、仅修改两项中的拼写目标，或从 2028-02-29 跨至 03-01，原弹窗都提示「刚才提交的修改已生效」。根因是待核对状态只有布尔值。编辑器现在仅在本次会话保留返回的学习日与实际写入字段值，按最新快照计算提示。前台再刷新也会更新提示。代次暂不可读时仍可只读重试，确认恢复时锁定旧操作，清除提示和徽标。
- **IMPORT-P3-1**。延迟创建或创建后的词本刷新，转到查词、另一目标或 A→B→A，原回调都会导航到新建词本的导入地址。共用选择器需要在卸载后完成已确认的操作。导入页在打开选择器时保存页面序号，回调复核页面存活、序号、锁与持久代次。已确认创建仍由 `trackAppWrite` 跟踪，共用选择器不变。
- **STAT-P3-NEW-1**。上层已传入解析后的日期，原 `!selectedDate` 分支无法运行。根据当前选中柱和容器的实际边界，只在越界时修改图表自身的横向位置。范围组件保存窗口起止日、选中日、宽度与位置，刷新短暂卸载时能恢复手动位置。日期和窗口语义继续由原页面控制。
- **STAT-P3-NEW-2**。全库唯一的 `waitForReady` 定义在 `src/pages/__tests__/statistics-page.test.tsx`，基线第 105 行。错误提示已出现时原辅助函数仍正常返回。现按路由范围与子视图检查真实内容，失败态精确检查「读取学习统计失败。请重新读取。」且不显示旧结果。测试在真实统计只读事务内执行 `abort()`，覆盖首次、连续和已有快照时失败。原订阅故障保持到手动重读，以免设置水合触发的补读提前解除故障。

### 浏览器位置

生产 PWA 固定 2028-02-29 13:00，320×568。下表为 CSS 像素，图表可视横坐标为 29–291，位置取自选中按钮的 `getBoundingClientRect()`。原始两项测试在 Chromium 和 WebKit 各失败两项。

| 场景 | 修复前柱范围 / scrollLeft | 修复后柱范围 / scrollLeft |
| --- | --- | --- |
| 默认 7 天，02-29 | 283–323 / 0，部分越界 | 249–289 / 34，完整可见 |
| 90 天，02-29 | 655–701 / 0，完全越界 | 243–289 / 412，完整可见 |
| 30 天深链接，02-23 | 367–413 / 0，完全越界 | 137–183 / 230，完整可见 |

### 确定性回归定位

下表的 K 为 [known-issue-fixes.test.tsx](../src/pages/__tests__/known-issue-fixes.test.tsx)，S 为 [statistics-page.test.tsx](../src/pages/__tests__/statistics-page.test.tsx)，P 为 [statistics.spec.ts](../e2e/statistics.spec.ts)，W 为 [pwa-audit.spec.ts](../e2e/pwa-audit.spec.ts)。编号为测试或共同断言所在行。

| 编号 | 位置 | 断言 |
| --- | --- | --- |
| CE-1 | K55–56、140 | 两项一致才显示已生效，再次前台刷新后清除失实提示 |
| CE-2 | K57、107 | 仅写新词，其他页面改成 31，提示全部已变更 |
| CE-3 | K58、108 | 未提交的复习上限改成 52，已提交项仍有效 |
| CE-4 | K59、109，[双页 PWA](../e2e/home-plan-refinement.spec.ts#L324) | 拼写改成 35，明确指出部分变化和字段名 |
| CE-5 | K60、110 | 跨闰日显示原提交日与新学习日 |
| CE-6 | K61–62、111–130 | 无广播完整恢复后锁定，暂不可读保留重读入口 |
| CE-7 | K100–149，[双页 PWA](../e2e/home-plan-refinement.spec.ts#L324) | 原页面两次写入、一次代次读取失败，重读前后写次数、全表与代次一致 |
| CE-8 | K161、217，W306 | 写入中离页，更新按钮受保护，完成后停留原目的地 |
| CE-9 | K173–197、217 | 仅阻塞创建后的列表刷新，释放后不再导航或写入 |
| CE-10 | K219–230、256 | 换目标、往返及同址重入保留新内容和预览，迟到失败无提示污染 |
| CE-11 | K250，W306 | 同会话切换至返回的词本 ID，学习本不变 |
| CE-12 | K231–244 | 写前及刷新中无广播完整恢复，恢复后重新取基线 |
| CE-13 | K211–255 | 同一事件内双提交仅调用一次，创建失败后可离页 |
| CE-14 | P808 | 默认及 90 天实际选中柱完整可见 |
| CE-15 | P858 | 30/90 天历史首日、中间日、跨年、非法及越界日期、刷新 |
| CE-16 | P808、642，S695–744 | 翻页同步 URL、选中柱、明细行及巩固展开日 |
| CE-17 | P808 | 手动滚动至 24 后挂起并释放前台补读，位置、纵坐标、URL、历史长度不变 |
| CE-18 | P808、858 | 全部范围单日无滚动，320、820、1180 之间切换 |
| CE-19 | S108、584，P257 | 真实只读事务失败，校验完整错误提示、可重读及旧内容消失 |
| CE-20 | S496、584，P284、322、387 | 连续失败后手动重读，离页、迟到和恢复交错仍对应最新数据 |

### 数据边界和后续事项

- 隔离 IndexedDB 中逐值比对 `user4_*` 的 13 张逻辑表及 `runtimeState4.generation`。计划只改 `dailyPlans`，已有学习本时新建只增加一条 `wordbooks`，不导入成员、不切换学习本。测试中的完整恢复走保护备份与原子替换，代次从 0 增至 1 后重新取基线。重读、离页、统计定位及重试无额外写入。
- 8D-2 保留 `independent-data-export-review-fixes.test.tsx:153`、`search-word-detail-review-fixes.test.tsx:696`、`wordbook-review-fixes.test.tsx:389`、`study-experience-refinement.test.tsx:627` 及 WebKit 离线初始化、备份、巩固导航偶发等待。8B 部分用例标题与实际断言范围不一致，永久覆盖缺口仍待单独处理。
- 真机待验包括 iPhone / iPad Safari 与主屏幕 Web App 的触控、软键盘、语音、离线冷启动、切后台恢复、文件分享保存、卸载重装恢复、存储持久性及低内存和低配额行为。桌面 WebKit 仅作浏览器回归。

### 本地验证记录

- 定向 Vitest 为 `known-issue-fixes`、`home-plan-refinement`、`home-plan-review-fixes`、`import`、`statistics-page`、`statistics-content`、`statistics-data`。连续三轮分别在 UTC、Asia/Shanghai、Asia/Shanghai 运行，每轮 7 文件 74/74。
- 默认并行 `npm test` 保留原有 632 项，新增计划和导入 18 项、统计 1 项。第一组依次为 651/651、650/651、651/651。第二轮 `study-experience-refinement.test.tsx:627` 在 banana 翻面后同步查询「熟练」，当时 DOM 仍为「正在加载释义…」。该测试、巩固页、`StudyCard` 无改动，对应原 8D-2 登记项。该文件单独复跑 7/7。第二组默认并行连续三轮每轮 77 文件 651/651。未调低并发、增加跳过或自动重试，未据此关闭历史问题。
- `npm run build` 通过，SW 预缓存 13 项，Vite 提示主包超过 500 kB。`npm run test:e2e` 通过 6/6（WebKit 5 项、Edge 1 项）。
- 开发期的反例与测试修正单独记录。旧版趋势在双端共 4 项失败。首次定位修复后两端首载与翻页通过，宽度切换各失败 1 项，820px 容器仍有 20px 可滚动距离。改为核对实际溢出量，单日无溢出仍要求位置为 0。计划核对后的再次刷新曾复现旧提示残留，改为按当次快照计算。统计失败注入以真实 Dexie 事务中止为准，故障持续至手动重读。测试编写期间修正了首页按钮就绪等待、同名词本可创建的测试前提和快照类型。
- 生产 PWA 联合运行 **136/136**，Chromium、WebKit 各 68/68，无跳过。每端覆盖统计 14、首页计划 5、词本 8、设置 5、拼写 20、阶段五 UI 10、在途写保护 2、离线与词典导入 2、4B 正式跨模块链路 1、非当前本导入与导出 1。
- 联合运行启动后补齐了计划核对成功后再刷新的提示同步，并追加 `home-plan-refinement.spec.ts:324` 双页提交故障专项。WebKit 在该提示同步改动后构建。新增专项分别在 Chromium、WebKit 通过 1/1，最后将含该专项的完整选集在 Chromium 重跑，69/69 通过。不同运行不累加。未另跑无关的旧构建迁移、全量历史备份和真机专项。


<a id="phase5-8d1-review"></a>
## PR #30 首次独立审查后的定向修复

修复起点为 `be5c06d4c08ed8b6d64e4f54d4c5bae6024b61de`。原四项已独立验证。下文记录新增两项，前节数据仅对应首次送审版本。原 [CI 51921886314](https://github.com/qingse138/WoldFlowr/actions/runs/51921886314) 的首次单测失败和同提交复跑成功均保留。

### NEW-P2-1 创建后的只读核对

原流程把创建事务和后续选择放在同一异常路径中。生产 PWA 在 `user4_wordbooks.add` 完成后注入 `runtimeState4` 单表只读异常，双端均在创建 1 次、代次核对 1 次时提示「操作失败，请稍后重试」。独立审查中用户再次点击才产生第二条同名记录。

选择器原来的 `onSelect` 无法区分普通选择和创建后的选择，也无法告知列表刷新失败。新增可选 `onCreated` 仅供导入页接管提交后处理，其他调用方沿用原路径。写入失败仍留在创建表单。成功后以真实返回的词本及原代次为准，刷新列表，在按 ID 读取目标的前后分别核对代次。页面序号、存活状态和同步操作锁保护异步边界。列表、目标、普通代次读取或代次不可用分别反馈，重核只读。删除后只能另选，改名沿用原 ID，恢复后阻断旧导航并提供新页面入口。明确退出后可独立创建同名词本。

| 编号 | 永久回归位置 | 核心断言 |
|---|---|---|
| IR-1、5、6、9 | `known-issue-fixes.test.tsx:313`、`pwa-audit.spec.ts:357` | 同名目标仅按 ID 选择。创建 1 次、核对 3 轮（手动 2 轮）。前两轮各失败 1 次，末轮在 ID 查询前后分别读取代次，共 4 次代次读取 |
| IR-2、3、4 | `known-issue-fixes.test.tsx:313–373、383` | 暂不可用不报恢复。静默全量恢复与读取交错，即使恢复保留同一 ID，代次变化后也移除旧重试入口 |
| IR-7、8 | 同一参数组及第 409 行 | 重核前删除、代次读取挂起期间删除均不进失效地址，可改选。改名显示新名称 |
| IR-10、11 | `known-issue-fixes.test.tsx:431、444` | 选已有词本失败创建 0 次。真实创建事务内抛错后表值不变，明确重试后仅 1 条新增 |
| IR-12 | `known-issue-fixes.test.tsx:314、480` | 列表失败及目标查询失败均可只读重试。同址重入、A→B→A 后旧列表失败不关闭新弹层，不改输入 |
| IR-13、14 | `known-issue-fixes.test.tsx:296、351、461`、`pwa-audit.spec.ts:306、357` | 同步双提交、连续点击、双击和回车无重复创建。退出后主动新建生成不同 ID，合法选择及在途保护保留 |

### NEW-P3-1 刷新期间保持阅读位置

旧实现更新读取版本后卸载统计内容，文档收缩，浏览器把纵向位置夹紧到 0。此前 CE-17 从页顶开始，只能证明横向恢复。现将同一路由、范围和布局下的旧内容隐藏并设为 `inert`，保留几何尺寸，不可见且不可操作。挂起期间合并重复刷新。成功后浏览器按新文档自然夹紧，用户在读取期间的滚动有效。失败移除业务内容，保留占位高度和可见的错误、重试按钮。焦点仅在原控件仍在且用户没有转向其他控件时以 `preventScroll` 恢复。未给普通刷新增加窗口滚动、定时循环或布局观察器。

生产 PWA 固定 2028-02-29 13:00，320×568，`#/statistics?range=90d`，历史长度 3，焦点 BODY。图表可视横坐标 29–291。先手动横滚离开已定位的选中柱，故此时选中柱在可见区域右侧。下表为两端同一场景的 CSS 像素，顺序为读取前、挂起中、完成后。

| 版本 | scrollY | scrollLeft | 文档高度 | 选中柱矩形（左、上、右、下） |
|---|---|---|---|---|
| 首次送审 | 557 → 0 → 0 | 27 → 卸载 → 27 | 1915 → 568 → 1915 | (628,211,674,357) → 卸载 → (628,768,674,914) |
| 本轮 | 557 → 557 → 557 | 27 → 27 → 27 | 1915 → 1915 → 1915 | 三次均为 (628,211,674,357) |

| 编号 | `e2e/statistics.spec.ts` | 核心断言 |
|---|---|---|
| SR-1、2、3 | 950 | focus、pageshow、有效 visibilitychange、手动读取，三阶段位置、矩形、URL、历史长度和焦点一致 |
| SR-4、9、12 | 969 | 键盘 End 在挂起期间滚到底部，完成后保持。前台事件合计只新增一次读取。插入一条隔离评分后空提示消失，按实际高度夹紧 |
| SR-5 | 1007 | 中止真实只读事务，在原视口显示错误及重试。错误态无旧图表，重试后两轴恢复 |
| SR-6、7、8 | 1035 | 切范围后旧成功和旧错误迟到均不影响新位置。切到指定日期记录，离页后设置页保持 123，重新进入统计不沿用旧坐标 |
| SR-10 | 1084 | 320、390、820、1180、1440 宽度逐一核对选中日期、非零起点和焦点恢复。读取中跨断点不套用旧布局 |
| SR-11 | 1115 | 详细记录在 234 位置刷新，随后明确卷回详情顶部离开。后退、前进、总览返回和历史长度符合原导航规则 |

隔离库逐值比较 13 张逻辑表及 `runtimeState4.generation`。已有当前学习本时每次合法创建只加一条 `wordbooks`，核对、重选、离页、迟到处理与统计操作无额外写入。全量恢复后以代次 1 重取快照。删除、改名及 SR-9 注入评分单独取对照快照。

### 本轮验证与遗留

- 开发期双端旧版反例各两项失败。导入首轮单测 CE-12 检出恢复后仍有成功措辞，改为只提示恢复。统计扩展专项首轮两端各 4 通过、2 失败。范围往返时模拟点击滚动到页首，浏览器前进恢复详情原位置 234。测试改为先确认范围并按实际矩形定位，显式控制详情离开位置。两端复跑对应两项通过。
- 8D-2 保留前节四处偶发测试及 WebKit 离线初始化、备份、巩固导航等待。另有 `session-abandon-review-fixes.test.tsx:866`，B 关闭时外围 A 写保护 Promise 可能尚未结算，未证实永久泄漏。第 627 行问题涉及释义异步加载与同步查询按钮。8B 覆盖缺口和 iPhone、iPad 真机项目沿用前节清单。

- 导入补测在首次修复上复现 IR-7。若先查词本，代次读取挂起时删除会导航到已删除 ID。现先核代次再查 ID，并在查询返回后复核代次。增加「查找期间恢复且保留相同 ID」反例。补强前的浏览器组合运行在 Chromium 42 项、WebKit 4 项后停止，未计入最终结果。
- 补强后首组默认并行全量为 666/666、665/666、665/666。第二轮 CE-11 在写保护结束后读取到了原路由。改为先等新目标按钮，再检查准确路径和 13 表，保留写保护断言。第三轮命中历史 `wordbook-review-fixes.test.tsx:389`，复制后再次点击「选择」，banana 仍呈现为普通按钮，找不到复选框。该路径选择已有词本，不经过新建回调。原文件单独复跑 10/10，未改测试，继续保留至 8D-2。
- CE-11 调整后，定向 9 文件 102 项连续三轮通过（UTC、Asia/Shanghai、Asia/Shanghai）。默认并行三轮分别为 666/666、666/666、665/666，第三轮同一 `wordbook-review-fixes.test.tsx:389`，DOM 仍为普通按钮。
- 最终产品构建的生产 PWA 联合运行，Chromium 42/42，WebKit 41/42，均无跳过。两端统计各 20/20、词本各 8/8、首页计划各 6/6、在途保护与导入各 3/3。其余覆盖拼写、巩固、自定义词条和详情。WebKit `consolidation-ui.spec.ts:393` 首次等待「可完整离线使用」15 秒超时，未到选择器或巩固操作。保留首轮日志与 trace。
- 五种视口均高 568，宽 320 / 390 / 820 / 1180 / 1440。读取前、中、后各自保持不变。Chromium 纵坐标依次 557 / 550 / 353 / 507 / 507，WebKit 为 557 / 549 / 352 / 506 / 506。两端文档高度依次 1915 / 1818 / 1388 / 2497 / 2388，图表横坐标依次 27 / 27 / 20 / 27 / 27。SR-10 的柱按钮在挂起时不可交互，焦点从选中柱暂回 BODY，成功后恢复至同一柱。SR-4 两端均从 557 主动滚至 1347，读取完成保留 1347。SR-9 高度 1915 → 1864，纵坐标 1347 → 1296。
- 联合运行结束后，默认并行完整 `npm test` 连续三次均为 77 文件 666/666（原 651 项及新增 15 项）。`npm run build` 成功，预缓存 13 项，保留主包超过 500 kB 的 Vite 提示。WebKit 仅手动复跑前述失败项，1/1。另跑 `study-experience-refinement.spec.ts:158、207` 直接操作拼写和巩固的选择器，Chromium、WebKit 各 2/2。复跑与首轮分列，未关闭历史问题。

<a id="phase5-8d1-review2"></a>

### 8D-1 PR #30 第二轮定向修复

从 `86d611f93e56772c6e45144aa73fa3203c418eb8`（CI [51954741359](https://github.com/qingse138/WoldFlowr/actions/runs/51954741359)）继续。main 为 `098cf868c4e9be4ee2f8075d2f5c1e59edb8109e`。保留第一轮的创建提交反馈、写保护和刷新布局。

#### 统计刷新与 SR-10

修复前，Chromium 和 WebKit 在真实只读事务被中止、他页正式评分写入一条 recallReviews、连续前台事件后，均只记录一次中止，显示读取错误。无写入跨日也仅完成一次旧读取，仍显示 2 月 29 日。原先 pending 直接返回，失败的订阅无法保证获知新写入，时钟推进本身也不会使 IndexedDB 查询失效。

StatisticsPage 分开记录前台需求、当前订阅批次及其起始学习日。回调先验证挂载及批次。失败且启动后有新需求，或成功快照在跨日后已过期时，保留当前不可交互布局并接续一次新订阅。每次补读重新划定覆盖范围，失败没有新需求即停止。同日成功沿用 liveQuery。边界由设置和 studyDateAt 决定。没有轮询或延迟，不改 useStudyRefresh、统计服务和口径。

RE-P3-2 的修复前探针在 320、390、820、1180、1440 五种宽度均记录到 inert 变更当刻 BUTTON、后续帧 BODY。SR-10 现在等待 BODY 条件成立，再通过 Enter 和真实鼠标点击验证旧图表收到 0 次点击。仍断言 inert、aria-hidden、几何、焦点恢复及用户改选焦点不被抢回。

下表中 S 为 `src/pages/__tests__/statistics-page.test.tsx`，P 为 `e2e/statistics.spec.ts`。计数从初次页面就绪之后开始，按 **服务订阅 / 实际快照查询 / 中止 / 应用补读** 排列。查询已包含补读及 Dexie 响应式重查。手动重试另计。S 直接监测服务和只读快照函数，P 监测原生事务，避免将一次读取重复相加。

| 场景 | 永久回归 | 结果 |
| --- | --- | --- |
| RF-1 | S928、P1191 | 2/2/1/1，另一页评分后新学 0→1 |
| RF-2 | S928、P1191 | 1/2/0/0，原订阅响应式重查 1 次，新学 1 |
| RF-3 | S871、P1246 | 2/2/0/1，本地 2028-03-01 03:59→04:01，90 天 2027-12-02 至 2028-02-29 → 2027-12-03 至 2028-03-01，默认选中末日 |
| RF-4 | S872 | 2/2/1/1，跨日并中止，补读新学习日 |
| RF-5、6 | S897、P 的 SR-12 | 同日一批事件 1/1/0/0，隐藏时 0/0/0/0 |
| RF-7、8 | S911、P1273 | 1/1/1/0 或 2/2/2/1 后显示错误且停止，手动重试均另加 1/1/0/0 |
| RF-9 | S928、P1191 | 3/3/2/2，补读中再评分，最终新学 2 |
| RF-10、11 | S873–874 | 各 2/2/0/1，06:14→06:16 遵守 375 分钟设置，合法深链 2028-02-15 保持选中 |
| RF-12 | P322、387、1035 及 SR-11 | 范围、日期、子视图、前进后退和离页隔离旧回调 |
| RF-13、14 | P1084、1273 | 衔接期间保持占位，旧控件不可交互，End 后不回拉 |
| RF-15 | S855–865、897、911、P1273 | 稳定后单订阅，卸载后 0，前台事件不再触发读取，失败无自旋 |

#### 导入目标与草稿

RE-P3-1 在双端自动与手动核对中均复现。B 在 getWordbook 成功之后、最后一次代次结果交付前被他页删除，代次不变。原逻辑替换地址后只剩找不到目标和返回列表，退出会卸载表单。现在将原目的页的目标加载放到替换地址之前，按准确 ID 消费该结果。带草稿时并行验证代次，代次变化优先。普通异常和代次不可用保留只读重核。真实缺失时留在原导入页，可核对原本或原地另选已有词本。

文件、解析选项和文本只归本页持有。恢复后按目标 ID、当前标签和输入重新核对，使用公开查词和成员接口，异步读取不阻塞编辑。大草稿逐词核对可能较慢，提示反映读取时结果，最终成员与数量由原导入事务决定。其他页面仍可在读取之后继续修改或删除目标。

K 为 `src/pages/__tests__/known-issue-fixes.test.tsx`，A 为 `e2e/pwa-audit.spec.ts`。

| 场景 | 永久回归 | 结果 |
| --- | --- | --- |
| DR-1、2、3 | K596、A414 | 自动或手动最后核对期间删除 B，地址留在 A，返回 A 保留 proof.csv、banana、分号、首行表头及英文列，新增 1、已有 0 |
| DR-4、5、6 | K615 | 保留 apple apple banana，A 新增 2、已有 0。A 和 B 都删除后另选同名 C，新增 1、已有 1 |
| DR-7 | K635 | B 改名后按创建返回 ID 加载新名称 |
| DR-8 | K646、730 | 静默恢复即使复用 ID 也停止旧操作，失效页再次恢复也不可继续 |
| DR-9 | K659 | 普通加载失败、代次不可用与真实缺失分开反馈 |
| DR-10 | K676、695 | 同址重入、A→B→A、新选择器、next.csv 和新导入锁隔离旧回调 |
| DR-11 | K596、659、A414 | 多次核对只创建 1 次，自动导入 0 次 |
| DR-12 | K744 | 无效深链可安全退出，不显示无来源草稿 |

#### 验证边界

每次使用隔离库。逐值比较 customWords、wordNotes、wordbooks、wordbookMembers、recallCards、recallReviews、spellingCards、spellingReviews、dailyPlans、learningSessions、settings、consolidationSessions、consolidationRatings 和 runtimeState4.generation。统计浏览、补读、草稿恢复和迟到回调差异均为 0。合法评分后以新快照为准，确认新增 1 或 2 条真实背诵流水。已有学习本时创建 B 仅增加 1 条 wordbooks，删除 B 后与创建前一致。改名、删除、恢复均在合法写入完成后重建基线。DR-10 单独点击新导入后只允许新文件的成员变化。

#### 构建与测试记录

- 开发期反例在原统计实现上双端各失败 2 项，焦点时序探针双端各通过 1 项。原导入实现上 Chromium 自动、手动和 WebKit 自动均在缺少草稿恢复入口处失败。WebKit 手动首跑遇到并行构建占用，单独重做后复现同一缺口。开发期探针和中途构建不计入最终通过数。
- 新增统计测试最初 7 项失败，隔离库代次及评分时钟夹具修正过程中仍有 3 项失败，随后 10/10。两次开发构建分别暴露测试将评分结果当会话、泛型快照成员类型不明确，改用真实会话读取和类型明确的成员基线。开发期按名称筛选的未选用例已在后续整文件运行。统计提交前的全量首次 675/676，`wordbook-review-fixes.test.tsx:389` 未找到 banana 复选框，原文件 10/10、全量 676/676。
- 最终保留 666 项，增加统计 10、导入 12。生产构建通过，预缓存 13 项，保留 Vite 大包提示。直接相关 7 文件（UTC、Asia/Shanghai、Asia/Shanghai）各 104/104。默认并行 `npm test` 77 文件首组三轮分别通过 688、688、687 项，补充三轮分别 688、687、688 项。第三轮 `independent-data-export-review-fixes.test.tsx:153` 未找到「改用下载」，单文件 9/9。第五轮 `search-word-detail-review-fixes.test.tsx:696` 仍见旧的重试加入按钮，单文件 11/11。这些路径与已登记的 8D-2 时序问题一致，不经过本次统计与目标恢复逻辑。保留首跑记录，复跑不能证明历史问题消失。
- 8D-2 继续保留上述三处、`study-experience-refinement.test.tsx:627` 的释义异步时序、`session-abandon-review-fixes.test.tsx:866` 的外围写保护结算顺序（未证实永久泄漏），以及 WebKit 离线初始化、备份和巩固导航偶发超时。未修改这些测试、写保护、全局并行度或超时。未重复无关历史迁移、全量备份、截图及全量学习专项。桌面 WebKit 不替代 iPhone 真机验收。
- 本轮生产 PWA 的 DR-1、2 双端各通过两条，创建各 1 次。统计创建后的单表 generation 只读请求，自动共 4 次，手动共 5 次（含一次故障）。均已计入恢复 A 时的读取。WebKit SR-10 独立 5/5，Chromium 专项 49/49。双端汇总和最新 CI 在 [PR #30](https://github.com/qingse138/WoldFlowr/pull/30) 更新。
- SR-10 实测宽 320 / 390 / 820 / 1180 / 1440、高 568。前、中、后 Chromium 的 scrollY 各为 557 / 550 / 353 / 507 / 507，WebKit 各为 557 / 549 / 352 / 506 / 506。双端 scrollLeft 为 27 / 27 / 20 / 27 / 27，文档高度为 1915 / 1818 / 1388 / 2497 / 2388。320 下手动横滚后选中柱矩形 [628,211,674,357]，图表可视区 [29,291]，保持用户横滚。地址 #/statistics?range=90d、历史长度 3 不变，选中柱 → BODY → 选中柱。用户主动将焦点移至刷新按钮时保留新焦点。

## 阶段五第八批 8D-2a 自动化稳定性与 8B 永久回归

[PR #30](https://github.com/qingse138/WoldFlowr/pull/30) 已合并，8D-1 验收结束。分支 `ag/phase5-test-stability` 从 `2e77a4a135e0a839e3de354a2b3bc2bfbfbaa98c` 建立。[main CI](https://github.com/qingse138/WoldFlowr/actions/runs/52085701486) 与 [Pages](https://github.com/qingse138/WoldFlowr/actions/runs/52085701483) 均成功。只修改测试及交接文档。正式页面、服务、SW、依赖、配置、公共契约及数据库不变。

### T-1 至 T-6 的时序和反例

临时副本在相同的受控挂起点执行旧判断，五项均如预期失败。只筛选这五项，另外 52 项未选中。副本已移除，永久测试保留了中间状态与释放后的断言。这些探针证明旧判断存在时间窗口，不能据此反推每次历史 CI 的具体耗时或调度。

| 项目与测试位置 | 旧判断为什么失败 | 永久检查 |
| --- | --- | --- |
| T-1 [放弃轮次](../src/pages/__tests__/session-abandon-review-fixes.test.tsx#L762) | A 真实落库后挂起外层任务，B 已关闭。旧判断期望 false，实际 true。 | 分别等待两次受保护调用返回的 Promise。A 先结束时 B 仍锁定，B 先结束时 A 仍受保护。A 迟到成功或抛错后都只回调 B 一次，全部结算才为 false。校验目标顺序、同目标重渲染、重复点击和其他会话原值。原 B3/B5/B6 的 A→B→A 与旧回调隔离保留。 |
| T-2 [分享降级](../src/pages/__tests__/independent-data-export-review-fixes.test.tsx#L143) | 分享挂起时没有“改用下载”。旧查询绑定捕获的区域，结果更新后可能失效，未证明历史每次都替换过 DOM。 | 点击同步调用 share，受控完成后从当前文档获取结果，核对分享反馈与可用下载按钮。切到 B 并生成文件后再返回 A 的分享结果，B 无旧状态。保留取消、失败、下载、前台复核与过期锁定。 |
| T-3 [部分保存重试](../src/pages/__tests__/search-word-detail-review-fixes.test.tsx#L690) | 原提示和新提示共享“词条已保存。加入…失败”。真实重试失败后的代次读取仍在途，旧按钮存在且禁用。 | 挂起真实代次读取的返回，结算后原入口消失，另选词本和查看已保存词条可用，保留恢复优先级和旧请求隔离。 |
| T-4 [复制后选择](../src/pages/__tests__/wordbook-review-fixes.test.tsx#L378) | 复制提示早于列表刷新结束。点击禁用入口后找不到 banana 复选框。 | 阻塞 listLearningWords 返回，核对成功数、已移出数、成员与禁用状态。刷新后 apple 消失，入口启用，单击后在批量选择区核对已选 0，再选择 banana、cherry。保留后续移动与重复项校验。 |
| T-5 [巩固释义](../src/pages/__tests__/study-experience-refinement.test.tsx#L623) | banana 标题与翻面均完成，词条释义区仍在加载，找不到“熟练”。 | 独立挂起真实详情读取，确认仅 1 条评分。释义区出现香蕉后核对当前标题及评分，验证 Good、Easy 与总结。另以他页正式评分推进 apple，旧详情返回后 banana 内容及数据不变。 |
| T-6 [统计离页](../e2e/statistics.spec.ts#L1035) | 软件离线状态先就绪，StoragePersistence 仍在读取 persisted()。既有反例高度 4668→4710，滚动 123、历史 5、焦点 BODY、URL 不变。 | 等持久化状态进入四个终态之一再建立基线。释放旧统计请求，比较完整 readingPosition，并确认趋势区和每日学习表均未恢复。保留范围、日期和子视图旧成功及错误隔离。 |

### T-8 逐项审计

测试标题中的 CE 编号是线索。下表按实际操作和断言归属，位置指向本批文件。S 为服务，U 为界面，P 为生产浏览器。原有测试中有些标题同时列出多项，不能以同一标题代替跨层验证。

- [S1 · src/services/study-readonly-interfaces.test.ts L78](../src/services/study-readonly-interfaces.test.ts#L78)　CE-1 / CE-2 / CE-3 / CE-4：拼写轮次只读回顾严格基于 spellingReviews，跳过项不误计，错词不受后续轮次篡改且不暴露错误输入
- [S2 · src/services/study-readonly-interfaces.test.ts L256](../src/services/study-readonly-interfaces.test.ts#L256)　CE-6：今日巩固只读回顾准确保留同一词多次合法评分，不修改任何背诵/拼写/巩固表
- [S3 · src/services/study-readonly-interfaces.test.ts L344](../src/services/study-readonly-interfaces.test.ts#L344)　CE-8 / CE-9 / CE-15：按 WordId 查询所属词本支持多词本、无学习卡、自定义词、大小写严格不串词与代次校验
- [S4 · src/services/study-readonly-interfaces.test.ts L396](../src/services/study-readonly-interfaces.test.ts#L396)　CE-13 / CE-14：离线词典本地真实词条数多版本隔离、导入中、失败残留、真实零条、未激活与零写入
- [S5 · src/services/study-readonly-interfaces.test.ts L465](../src/services/study-readonly-interfaces.test.ts#L465)　性能与只读安全验证：38,243 条词典多版本并存计数、2,000 条无关历史评分隔离及多词本共享成员查询
- [U1 · src/pages/__tests__/study-readonly-interfaces.test.tsx L176](../src/pages/__tests__/study-readonly-interfaces.test.tsx#L176)　CE-1 / CE-2 / CE-3 / CE-4 / CE-16：拼写总结展示真实错词、不暴露错误输入、排除移出项、切本/删本禁启、重练复用 startSpellingSession 且支持局部失败重试
- [U2 · src/pages/__tests__/study-readonly-interfaces.test.tsx L307](../src/pages/__tests__/study-readonly-interfaces.test.tsx#L307)　CE-5 / CE-7：拼写练习已答词表零已答空状态、提交后更新、打开关闭保留输入草稿与提示、且不泄露当前待答词和后续队列
- [U3 · src/pages/__tests__/study-readonly-interfaces.test.tsx L383](../src/pages/__tests__/study-readonly-interfaces.test.tsx#L383)　CE-6 / CE-7：今日巩固真实已练习词表区分评分数与词数、体现重复双态、未翻面不泄露当前词释义，且总结页可查看
- [U4 · src/pages/__tests__/study-readonly-interfaces.test.tsx L449](../src/pages/__tests__/study-readonly-interfaces.test.tsx#L449)　CE-8 / CE-9 / CE-10 / CE-11 / CE-12：词条详情所属词本、大小写隔离、前台刷新、A→B→A 迟到隔离、及笔记编辑期间保留草稿与 8A 并发保护
- [U5 · src/pages/__tests__/study-readonly-interfaces.test.tsx L550](../src/pages/__tests__/study-readonly-interfaces.test.tsx#L550)　CE-11：A→B→A 旧 %s 与 finally 不覆盖新归属、不解除新请求合并
- [U6 · src/pages/__tests__/study-readonly-interfaces.test.tsx L600](../src/pages/__tests__/study-readonly-interfaces.test.tsx#L600)　CE-12：归属刷新保留原 expected，预检后他页抢写触发真实 NOTE_CHANGED
- [U7 · src/pages/__tests__/study-readonly-interfaces.test.tsx L640](../src/pages/__tests__/study-readonly-interfaces.test.tsx#L640)　CE-16：归属读取失败不阻塞词条与笔记，局部重读恢复真实成员
- [U8 · src/pages/__tests__/study-readonly-interfaces.test.tsx L659](../src/pages/__tests__/study-readonly-interfaces.test.tsx#L659)　CE-13 / CE-14 / CE-16：设置离线词典真实本地词条数、离线冷启动、新版本导入中保留旧数、激活后更新、读取失败只读重试且不重复计数
- [U9 · src/pages/__tests__/study-readonly-interfaces.test.tsx L722](../src/pages/__tests__/study-readonly-interfaces.test.tsx#L722)　CE-4 / CE-15：旧重练按钮遇到 %s，真实服务拒绝越界创建
- [U10 · src/pages/__tests__/study-readonly-interfaces.test.tsx L774](../src/pages/__tests__/study-readonly-interfaces.test.tsx#L774)　CE-15：无广播完整恢复推进持久代次后，旧页面只读查询与旧错词重练意图全部安全锁定
- [P1 · e2e/study-readonly-interfaces.spec.ts L42](../e2e/study-readonly-interfaces.spec.ts#L42)　1. 拼写已答词表（跳过项不误计、输入草稿保留、不泄露未答答案）与本轮错词重练（13 表零意外写入）
- [P2 · e2e/study-readonly-interfaces.spec.ts L131](../e2e/study-readonly-interfaces.spec.ts#L131)　2. 今日巩固重复评分真实已练习词表与未翻面防泄密 + 离线词典冷启动本地真实词条数
- [P3 · e2e/study-readonly-interfaces.spec.ts L241](../e2e/study-readonly-interfaces.spec.ts#L241)　3. 词条详情多词本归属、跨页更新、归属刷新不丢笔记草稿，以及无广播完整恢复后旧代次隔离

| 要求 | 用例 | 已执行的业务操作和原有断言 | 原缺口与本批补充 |
| --- | --- | --- | --- |
| CE-1 跳过不计已答 | S1、P1 | 答题前移出 banana，下一题是 cherry，已答列表无 banana。P1 他页移出 ability 后只计 abandon。 | 原操作充分。U1 移出的 cherry 已经答过，只证明重练过滤。 |
| CE-2 原轮次历史 | S1 | 第二轮把 apple、date 都拼对并核对最新卡为 correct，回读首轮两项仍在错词。 | 保留真实两轮与同词多记录反例。 |
| CE-3 评分分类 | S1、U1、U2 | 显式空答案、拼错、提示后对、无提示对，错词只收 Again。 | 增加已答逐项 Again、Hard、Again、Good 顺序断言和提示后对界面。 |
| CE-4 重练 | U1、U9、P1 | 移出一项，真实 startSpellingSession 使用 manual、原本、原代次、单词数组且无 limit，切本后不可重练。 | 增加新会话精确增量、删本仍可看两项历史、点击后移出成员返回 null、切本或删本拒绝 book-changed。 |
| CE-5 词表保留状态 | U2、P1 | 打开关闭空列表和已答列表，保留两题输入草稿。 | 补首字母实际提示、operationId、完整断点和已加载的答案反馈逐字比对。 |
| CE-6 重复评分 | S2、U3、P2 | 服务中途 3 次 2 词与最终 4 次 2 词，核对 Again→Hard→Good 和待练、重复标记。原 UI、PWA 到 2 次 2 词。 | UI 完成后展开总结，核对 3 次 2 词及各词次数。P2 对 abandon 再评 Hard，继续巩固后仍需重复，2 词 3 次。 |
| CE-7 遮挡 | U2、U3、P1、P2 | 已答面板不含待答和后续词，未翻面隐藏当前释义，翻面后可见。 | 补真实重复后再遮挡。T-5 另验证加载期不可评。 |
| CE-8 真实归属 | S3、U4、P3 | 无学习卡时加入多个词本，检查成员 ID、顺序与当前本。P3 通过选择器加入第二本。 | 原有真实成员查询充分，U7 覆盖局部恢复。 |
| CE-9 身份 | S3、U4 | apple、Apple、自定义 CustomTerm 和无成员词分别读取，归属不串词。 | 自定义项由 S3 验证，U4 中仅创建 CustomOnly 不计作归属证明。 |
| CE-10 前台刷新 | U4、U5、P3 | 外部重命名、移出，连续 focus、pageshow、visibilitychange 同批读一次。P3 真实第二页改名。 | 原删除后重挂页面。改为页面保持打开，删除后 focus 到空归属。另验在途事件只合并出一次尾随读。 |
| CE-11 快速切词 | U4、U5 | 原 U4 只到 A→B，旧 A 返回不污染 B。 | 新增 A→B→A，旧 A 成功或失败时新 A 仍加载，旧 finally 不释放新读取锁。连续事件总调用为 4，最终仅新名称。 |
| CE-12 笔记并发 | U4、U6、P3 | 归属刷新后保留草稿，他页已改笔记时写前检查阻断。 | 原提示不足以证明事务冲突。U6 核验原 expected，挂起预检后的真实保存，他页先提交，原事务拒绝 NOTE_CHANGED，草稿及他页值保留，无自动重试。 |
| CE-13 仅激活版本 | S4、S5 | 多版本及 pending 分片并存，只统计激活的 3 条。 | 补真实第一片提交、第二片数量错误、激活失败，残留 1 条时激活版本仍为 0。 |
| CE-14 计数状态 | S4、U8、P2 | 未激活为 unavailable，真实零为 0，导入 45,000 目标时保留旧 5 条，激活后 2 条。 | 原 P2 拦截 manifest 后刷新。再关闭页面、上下文断网、新开页面核验 navigator.onLine 为 false 与真实条数。 |
| CE-15 代次 | S3、S5、U9、U10、P2、P3 | 独立备份服务无广播完整恢复，同一会话 ID、代次 0→1。P2/P3 直接推进代次，仅模拟失效。 | 断言真实旧启动 generation-changed，缺行时 generation-unavailable。三种带代次只读查询在同 ID 下逐一拒绝，逐表核对。 |
| CE-16 局部重试 | U1、U2、U3、U7、U8 | 拼写总结与离线计数失败后可重读。 | 增加拼写已答、巩固已练习、归属独立失败和真实重读，保留草稿、继续答题与总结。直接核对 initializeDictionary 调用数不增。 |

**数据边界**　比对 customWords、wordNotes、wordbooks、wordbookMembers、recallCards、recallReviews、spellingCards、spellingReviews、dailyPlans、learningSessions、settings、consolidationSessions、consolidationRatings 和 runtimeState4.generation。无写入断言从合法他页操作或故障注入之后开始。缺代次行时直接核对仍缺失。T-1 只改变目标两行 learningSessions，T-4 只增加目标本 banana 成员，T-5 只允许本轮巩固会话与评分变化。重练只增加一个真实 learningSessions 记录。导出、只读重试、迟到回调和被拒绝的旧意图无额外写入。完整恢复由 backup.spec.ts 的真实导出、全新设备预览、逐表替换及失败回滚覆盖。

### T-7 WebKit 失败阶段和证据

`playwright.pwa.config.ts` 使用原有单 worker、90 秒用例和 15 秒 expect 配置。检查了 `e2e/pwa-server.ts` 的 worker 临时目录、三个生产构建和两类 harness。每例使用独立端口及浏览器上下文，服务端退出时关闭连接，worker 结束时移除自有目录。初始页面通过 IndexedDB 导入本地词典，`AppUpdateCard` 要求 `shellReady && dictionary.localReady`。控制器身份与壳状态由 `app-updates.ts` 查询。单独收到 sw.js 或词典返回 200 都不能证明离线可用。

| 首次失败 | Trace、网络和 DOM | 处置 |
| --- | --- | --- |
| WebKit 生产组 pwa.spec.ts L104 | 导航后约 5.45 秒才请求 sw.js，清单、两个分片、脚本均 200。最终 DOM 显示 60 条、当前版本已激活，软件区仍为“正在准备应用资源”，检查按钮禁用。15 秒内未达联合条件。 | 只对该断言失败增加服务器请求、注册范围、安装/等待/激活、控制器和缓存名附件，随后原样抛出。原 Trace 未记录完整 Worker 内部请求，无法推断具体卡在注册、激活还是壳查询。 |
| WebKit 专项第 3 轮 consolidation-ui.spec.ts L393 | 导航后约 10.67 秒才请求 manifest，20.81 秒请求 sw.js，均 200。Trace 未见完成分片请求，软件区仍在准备。 | 尚未进入跨学习日业务。没有证据表明按钮选择器失效。保留原断言。 |
| 同轮 consolidation-ui.spec.ts L350，生产组 P2 离线新页 | 两者已通过初始离线状态。断网后新文档请求分别约 5060、5018 ms 后失败，状态 -1，控制台报 Response served by service worker is an error。发生在进入路由前。 | 单列离线重开风险。未能区分浏览器、资源竞争和正式 SW 行为。保留断网与新页导航，不用联网兜底，不改 SW。 |
| 候选更新单测第 3 次 | Vite 报同一工程另一构建进程 PID 9208，pwa-old 构建尚未开始，未进入业务断言。 | 独立 Playwright 命令重叠，临时产物目录不同也会共用项目锁。后续错开构建命令，不绕锁，不改配置。 |

最初的多条验证命令有时间重叠。只能确认构建争锁，未证明其导致浏览器内超时。已检查 `consolidation-ui.spec.ts:229` 通过首页入口、断点、总结、直达链接返回首页的导航链路及备份文件各阶段。未在没有证据的情况下改写共享辅助函数。后续若再现，应先保存失败附件与 Trace，再区分未受控、安装中和已经受控但离线导航失败。

### 调试记录与复现

- 临时五项旧判断反例见前表。第一次修改后筛选 10 项有 8 通过、2 失败，另 46 未选。T-4 页面有两处“已选 0”，T-5 侧栏合法显示上一题苹果释义，改为查询批量控制区及当前释义区。第一次加入逐表差异的 7 文件联合跑 72 通过、3 失败，T-1 种子已有 4 个其他会话，改为从提交前所有行推导预期差异。定向复核三种顺序 3 通过，16 未选。
- 8B 开发期首次 10 通过、1 失败，反馈区“正在读取…”变成“n. 苹果”，改为等释义就绪。扩展后 13 通过、5 失败，空笔记按钮应为“添加笔记”，resetDb 保留代次，缺失行影响后四例。每例显式初始化隔离代次。再跑 16 通过、2 失败，自动归属刷新已恢复列表、切本时旧按钮已被禁用。改为局部故障维持至手动重读，点击后才放行真实重练事务。与巩固联合 26 通过。
- 8B 联合首轮 18 通过，第二轮 UTC 17 通过、1 失败。删本提示已到但点击后 DOM 只有总结，没有错词弹层。仅检查按钮再跑 UTC 同样 17 通过、1 失败。探针记录两次真实回顾，单文件 13 通过，联合 18 通过。改为等待前台快照衔接的回顾、当前按钮可用再点击一次。随后三轮各 18 通过。新增事务冲突及代次拒绝核验后三轮各 19 通过，再明确三种重练拒绝结果后三轮各 19 通过。
- 开发期 typecheck 曾提示浏览器数据库行是 unknown，已明确会话 ID 类型。未添加跳过、固定等待、自动重试、生产后门或超时调整。P3 原来的 200 ms 等待已去掉。
- 历史五文件按 UTC、Asia/Shanghai、UTC、Asia/Shanghai、UTC 顺序联合执行。初版每轮 56 通过，补换题后每轮 57 通过。首次送审前分开控制提交与释放并核对加入调用后，再独立记录五轮。8B 最终专项按 UTC、Asia/Shanghai、UTC，三轮分别用时 5.02、5.02、4.97 秒，均 2 文件 19 通过、0 失败、0 跳过。

复现时依次运行下列命令，每次等前一条命令退出。历史五文件重复五轮，8B 三轮，完整 Vitest 连续十轮。生产 WebKit 备份、巩固及 SR-6/7/8 单独重复五轮。各次使用独立日志和 Playwright 输出目录。不要同时启动两条 Vite 构建。

```powershell
npm test -- session-abandon-review-fixes independent-data-export-review-fixes search-word-detail-review-fixes wordbook-review-fixes study-experience-refinement
npm test -- study-readonly-interfaces
npm test
npm run build
npm run test:e2e
npm run test:e2e:pwa -- '(^|[\\/])(statistics|study-readonly-interfaces|backup|consolidation-ui|pwa)\.spec\.ts$'
npm run test:e2e:pwa -- --project=pwa-webkit 'backup\.spec|consolidation-ui\.spec|statistics\.spec' -g 'SR-6/7/8|backup.spec|consolidation-ui.spec'
```

### 8D-2a 本地验证账本

首次送审前五个历史文件联合五轮，每轮 57 通过、0 失败、0 跳过。依次耗时 7.16、7.24、6.99、7.25、7.21 秒。以下每轮均为默认并行完整 `npm test`，77 文件，未改测试超时或并行度。前 8 轮为补充事务冲突前的 698 项。首次送审 699 项保留原 688 项，T-1 参数化净增 2 项，T-5 增加 1 项，8B 新增 A→B→A 两项、并发笔记一项、归属独立重试一项、重练异常四项。

| 轮次 | 通过 | 失败 | 跳过 | 耗时 |
| --- | --- | --- | --- | --- |
| 1 | 698 | 0 | 0 | 17.41s |
| 2 | 698 | 0 | 0 | 18.24s |
| 3 | 698 | 0 | 0 | 19.17s |
| 4 | 698 | 0 | 0 | 17.93s |
| 5 | 698 | 0 | 0 | 22.62s |
| 6 | 698 | 0 | 0 | 19.40s |
| 7 | 698 | 0 | 0 | 24.05s |
| 8 | 697 | 1 | 0 | 20.01s |
| 9 | 699 | 0 | 0 | 15.11s |
| 10 | 699 | 0 | 0 | 15.22s |
| 11 | 699 | 0 | 0 | 15.50s |
| 12 | 699 | 0 | 0 | 15.67s |
| 13 | 699 | 0 | 0 | 15.70s |
| 14 | 699 | 0 | 0 | 15.74s |
| 15 | 699 | 0 | 0 | 16.21s |
| 16 | 699 | 0 | 0 | 16.15s |
| 17 | 699 | 0 | 0 | 16.04s |
| 18 | 699 | 0 | 0 | 15.83s |
| 19 | 700 | 0 | 0 | 15.13s |
| 20 | 700 | 0 | 0 | 15.51s |
| 21 | 700 | 0 | 0 | 15.55s |
| 22 | 700 | 0 | 0 | 15.56s |
| 23 | 700 | 0 | 0 | 15.80s |
| 24 | 700 | 0 | 0 | 16.01s |
| 25 | 700 | 0 | 0 | 16.27s |
| 26 | 700 | 0 | 0 | 16.04s |
| 27 | 700 | 0 | 0 | 16.03s |
| 28 | 700 | 0 | 0 | 16.50s |

第 8 轮 `src/lib/study-day.test.ts:11` 首次失败。Node 环境同步启动 America/New_York 子进程校验 DST，耗时 7071 ms 超过 5000 ms，无 DOM，也没有日期值错误。与独立浏览器任务重叠，未确认具体阻塞点。超出本批允许修改的范围，未改动。浏览器退出后单文件 UTC 5/5（277 ms）、Asia/Shanghai 5/5（283 ms）。第 9 至 18 轮独立于浏览器任务运行。部分 jsdom 输出含未实现整页导航提示，保留原日志。

### 浏览器逐次结果

以下数字分别表示通过、失败、跳过。每组独立报告，不跨轮累计。备份每端每轮 6 个既有跳过，缺少 `WORDFLOW_D790364_DIST`、`WORDFLOW_8EF536F_DIST`、`WORDFLOW_C68E674_DIST` 和 `WORDFLOW_2FC2A99_DIST`。后两者还各用于一次数据库枚举升级。没有新增跳过。

| 首次生产 PWA 文件 | Chromium | WebKit |
| --- | --- | --- |
| statistics.spec.ts | 25 / 0 / 0 | 25 / 0 / 0 |
| study-readonly-interfaces.spec.ts | 3 / 0 / 0 | 2 / 1 / 0 |
| consolidation-ui.spec.ts | 7 / 0 / 0 | 7 / 0 / 0 |
| backup.spec.ts | 11 / 0 / 6 | 11 / 0 / 6 |
| pwa.spec.ts | 6 / 0 / 0 | 5 / 1 / 0 |

Chromium 首组 52 / 0 / 6。WebKit 的备份和巩固取下表首轮，另三文件联合 32 / 2 / 0。独立验证新增的 8B 浏览器操作时双端各 3 / 0 / 0。增加诊断后的 pwa.spec.ts 双端各 6 / 0 / 0。候选更新另开独立命令的五次结果为通过、通过、构建锁失败、通过、通过。上述失败见 T-7。

| WebKit 独立轮次 | 备份 | 巩固 | SR-6/7/8 | 该轮合计 |
| --- | --- | --- | --- | --- |
| 1 | 11 / 0 / 6 | 7 / 0 / 0 | 1 / 0 / 0 | 19 / 0 / 6 |
| 2 | 11 / 0 / 6 | 7 / 0 / 0 | 1 / 0 / 0 | 19 / 0 / 6 |
| 3 | 11 / 0 / 6 | 5 / 2 / 0 | 1 / 0 / 0 | 17 / 2 / 6 |
| 4 | 11 / 0 / 6 | 7 / 0 / 0 | 1 / 0 / 0 | 19 / 0 / 6 |
| 5 | 11 / 0 / 6 | 7 / 0 / 0 | 1 / 0 / 0 | 19 / 0 / 6 |

SR-6/7/8 五轮各 1 项通过，耗时依次 6.6、6.6、11.3、6.6、6.6 秒。巩固 L229 的导航五轮均通过，备份全部未跳过项五轮均通过，原导航与备份超时未复现。独立运行 `npm run build` 通过，预缓存 13 项，保留 Vite 超过 500 kB 提示。`npm run test:e2e` 首次 6 通过、0 失败、0 跳过，含 Edge 全词典导入。

与其他任务错开后，单独运行 `npm run test:e2e:pwa -- --project=pwa-webkit pwa.spec.ts:100 study-readonly-interfaces.spec.ts:131` 五次，候选更新和真实断网新页每轮均 2 通过、0 失败、0 跳过，耗时依次 36.5、37.1、37.1、37.7、36.7 秒。未重试失败的同一运行，前述失败结论保留。不能由此认定 WebKit 问题已解决。

### 本批停止位置

仅提交 Draft PR 等待独立审查。8D-2b 保留 FINAL-P3-1 无草稿创建目标后旧代次导航、FINAL-P3-2 CSV 重新解析期间短暂显示旧成员计数、PERF-1 WebKit 大规模导入草稿成员核对。未重建历史构建、未开展全量截图、8D-3 综合审查、iPhone/iPad 真机验收或主题设计。桌面 WebKit 结果不替代真机。

### PR #31 首次 CI 与 T-1 补充修复

首次提交 `22e5f70` 的 [CI 52117820618](https://github.com/qingse138/WoldFlowr/actions/runs/52117820618) 中，[test-and-build](https://github.com/qingse138/WoldFlowr/actions/runs/52117820618/job/161155438549) 为 76 文件通过、1 文件失败，698 通过、1 失败、0 跳过，37.64 秒。构建步骤未执行。A 先完成分支第 880 行在 A、B 都结算后期望 false，实际为 true。断言对象是全局写保护，日志没有 DOM。[pwa-browser](https://github.com/qingse138/WoldFlowr/actions/runs/52117820618/job/161155438169) 首次运行 176 项，163 通过、13 既有跳过，5.7 分钟。未手动重跑。

在临时副本中只选 A6 与 B 的 A 先完成分支。让 A6 的真实词典初始化等待 manifest，页面卸载后继续执行 B。A、B 结算后保护仍为 true，仅释放清单请求并等待初始化结束即为 false。旧判断 1 通过、1 失败、17 项未选。相同挂起条件下在 A6 清理时放行，修复后两项通过、18 项未选。已移除探针。该反例证明了额外的跨用例写保护来源，远端日志没有逐任务追踪，无法断定所有历史失败都来自同一请求。

[用例清理](../src/pages/__tests__/session-abandon-review-fixes.test.tsx#L233)记录真实 initializeDictionary 返回的 Promise，卸载后等待本例实际启动的初始化，再恢复 mock、时钟与可见性。[永久反例](../src/pages/__tests__/session-abandon-review-fixes.test.tsx#L745)验证卸载后仍有保护，真实 404 处理完毕才释放。T-1 启动前和两任务结算后都立即核对 false，没有等待全局归零、主动改计数或更改正式写保护。

首轮修复后单文件 20/20，五个历史文件双时区五轮均 58/58、无跳过，分别用时 11.87、11.85、11.91、11.86、11.92 秒。账本第 19 至 28 轮为修复后默认并行完整十轮，每轮 77 文件 700/700，较原始 688 项净增 12 项。构建再次通过。仅修改上述 Vitest 文件与交接文档，未改动浏览器用例，先前浏览器验证仍单独保留。

<a id="phase5-8d2b"></a>

## 阶段五第八批 8D-2b 导入目标恢复安全、CSV 预览一致性与大批量草稿核对性能

[PR #31](https://github.com/qingse138/WoldFlowr/pull/31) 已正式合并，8D-2a 验收结束。任务分支 `ag/import-draft-recovery-performance` 从已核实 `main`（`0eb409e23182bcbabd14950961c2c98cf1238531`，[CI 52425355619](https://github.com/qingse138/WoldFlowr/actions/runs/52425355619) 与 [Pages 52425355416](https://github.com/qingse138/WoldFlowr/actions/runs/52425355416) 均成功）切出。严格限定在导入页与只读草稿核对服务边界内交付，未改动 Dexie v4/原生 40、13 张用户逻辑表、`runtimeState4.generation`、`runDataWrite`、`trackAppWrite`、Backup v5、FSRS-6、评分/导入写事务语义、第三方依赖、CI workflow、全局主题/导航或 Service Worker 正式逻辑。

### 修复前独立复现

1. **FINAL-P3-1**：无草稿（无 CSV/粘贴/手动词）在甲本导入页新建乙本，捕获 `verifyCreated` 第 2 次 `getDataGeneration()` 返回的 `G0` 并延迟交付；期间另页改名乙本为「恢复后乙本」并执行真实无广播完整恢复推进至 `G1`；放行 `G0` 后，原代码因 `created && !hasDraft ? generation : getDataGeneration()` 跳过实时核对，页面错误跳转 `/books/<B.id>/import` 并显示 `G1` 新名「恢复后乙本」，`hasRestoredMsg: false`。
2. **FINAL-P3-2**：甲本已有 `apple`，恢复 2 列 CSV（`apple;banana`）且选中 `banana` 列；挂起原成员核对后切换至 `apple` 列并挂起新 CSV 解析，放行旧 `banana` 核对；原代码在 `fileLoading: true` 期间未清空旧 `fileWords`，画面同时呈现「正在解析文件…」与过期「可新增 1 个单词，目标已有 0 个」。
3. **PERF-1**：基于 10,507 条测试词典数据（含 10,500 条规范化去重的真实 ECDICT 词条 + 7 条人工补造的大小写测试词条以覆盖 `US/us`、`ABC/abc`、`RAM/ram`、`LED/led` 对）、200 个自定义词与 3 个词本（目标本 2,550 成员 + 两共享本各 2,500 成员，共 7,550 成员）构建混合数据集（60% 词典精确词 + 20% 重复 + 8% 自定义 + 8% 未匹配 + 4% 歧义词；原始输入 100 / 1,000 / 5,000 / 10,000 对应去重非歧义目标 76 / 760 / 3,600 / 6,500）及纯词典精确集：
   - Node + fake-indexeddb：`mixed` 100 / 1,000 / 5,000 / 10,000 词分别耗时 `101.5 / 687.9 / 3,209.4 / 6,449.8 ms`（168 / 1,608 / 7,608 / 13,808 次只读事务）。
   - Chromium 生产 PWA：`mixed` 100 / 1,000 / 5,000 / 10,000 词分别耗时 `243.6 / 849.4 / 3,373.8 / 6,480.0 ms`（170 / 1,611 / 7,611 / 13,811 次事务，796 / 7,157 / 33,837 / 61,137 次原生 IDB 请求）。
   - Windows WebKit 生产 PWA：`mixed` 100 词耗时 `21,078.5 ms`（170 tx / 796 req / 最大帧间隔 `5,007 ms`）；1,000 词在 `35,064.9 ms` 超时未完成（仅完成 419/764 次查词，尚未开始成员核对；不作无证据的完成耗时外推）。根因为旧实现逐词开启独立只读事务并反查全部词本归属 `listWordbooksForWord`。

### 正式修复与批量只读架构（含 PR #32 首轮审查后 P2-1 定向修复）

- **FINAL-P3-1（`src/pages/ImportPage.tsx`，首轮审查已关闭）**：`enterTarget` 移除 `created && !hasDraft` 特判，有草稿与无草稿一律并发执行 `getWordbook(id)` 与 `getDataGeneration()` 并比对 `expectedGeneration`（创建路径传入 `target.generation`）；同步更新两处原断言 4 次代次读取的用例（`known-issue-fixes.test.tsx:378`、`pwa-audit.spec.ts:408`）为 5 次以反映无草稿最终核对。
- **FINAL-P3-2（`src/pages/ImportPage.tsx`、`src/pages/ImportPage.module.css`，首轮审查已关闭）**：新增 `invalidateFilePreview` 与单调 `filePreviewSeqRef`/`fileWordsSeq`/`fileParseToken`，在替换文件、修改编码/表头/分隔符/列及新增只读「清除文件」按钮时同步清空旧 `fileWords`/`csvPreview` 并挂载基于 `requestKey` 的 `RecoveredDraftPreview`；`RecoveredDraftPreview` 按 `draft.requestKey` 稳定触发单次核对并在卸载/变更时调用 `AbortController.abort()`，隔离迟到 `resolve`/`reject`/`finally`，失败态提供只读「重新核对」，恢复终态展示重新打开链接。
- **PERF-1 与 P2-1 定向修复（`src/services/import-draft-preview.ts`、`src/services/word-import.ts`、`INTERFACES.md`）**：导出 `cleanImportSpellings` 供正式导入与预览共用；新增只读 `previewImportDraft(wordbookId, spellings, { expectedGeneration?, selections?, signal? })`。首轮 `d9ade21` 在 `recallReviews`/`spellingReviews` 未决候选阶段使用单字符 `between` 范围 + `eachUniqueKey` 线性游标且回调内无取消检查，导致 10,500+10,500 条历史评分下 1,000 个跨 `a..z` 未匹配输入扫描 21,000 个历史键，阻塞同库并发写事务（独立审查 WebKit 中位数 `7,120 ms`，首键取消后仍推进至 `310` 键）。定向修复（`c9eb573`）改进为：
  1. 事务外清洗输入，并对非 ASCII 键分类（以 >=2 个非组合标记前导 ASCII 开头的词如 `café`/`naïve` 收缩为精确短 ASCII 大小写前缀；其余一般非 ASCII 键预热 `prepareCaseKeySearch`），确保事务内不触发定时器。
  2. 单个 `'r'` 事务内挂接 `signal` 的 `abort` 监听直接调用 `tx.abort()` 并在 `finally` 清理；并行读取 `readDataGeneration`、`requireWordbook`、`dictionaryImports.get('builtin')` 且严格保留 `generation-unavailable > generation-changed > wordbook-not-found` 错误优先级。
  3. 精确词典（`[version+id]`）与精确自定义词（`:id`）继续采用 `<= 32` 直查 / `4,096` 分页仅键读取，零正文反序列化。
  4. 未决候选阶段移除 8 次判空探针，对每张索引表打开单个 B-tree 跳扫仅键游标（以 `Dexie.Promise` 封装并在每次 `onsuccess` 立即校验 `signal?.aborted`）：
     - `dictionary.[version+normalizedWord]` 与 `customWords.normalizedWord` 使用有序 `scanSortedNormalizedKeys`，直接 `cursor.continue(nextKey)` 跳过无关词条。
     - 6 张引用表（`wordbookMembers.wordId`、`wordNotes`、`recallCards`、`spellingCards`、`recallReviews.[wordId+reviewedAt]`、`spellingReviews.[wordId+reviewedAt]`）对 ASCII 键使用 `scanCaseInsensitiveAsciiWordIds`（保留 `word:v1:` 小写前缀并用 `nextAsciiCasing` 精确跳至下一个合法大小写目标，同时一次性跳过同一 `WordId` 的全部重复 `reviewedAt` 历史行与多词本共享行）；对非 ASCII 键使用 `scanNonAsciiPrefixWordIds` 合并区间跳扫并以 `[wordId, maxKey]` 跳过重复时间戳。所有引用表均为仅键游标，不加载任何评分正文、错误拼写输入或笔记正文。
     - 注：未决候选解析依既有 `WordId` 契约跨表核对其他词本与历史流水中的有效 `WordId`；最终目标成员归属仍严格限定目标词本 `[wordbookId+wordId]`（`<= 32` `bulkGet`，`> 32` `4,096` 分页 `primaryKeys()`），不将其他词本计为目标已有。

### 三环境性能对比

#### 1. 原混合数据集 PERF-1（10,507 条测试词典 = 10,500 条规范化去重真实 ECDICT 词条 + 7 条人工补造大小写测试词条，200 自定义词，7,550 成员；原始输入 / 去重非歧义目标）

| 环境 / 批次 | 原始输入（去重目标） | 基线（`main`） | 首轮 `d9ade21` 中位 [区间] | 本轮 `c9eb573` 中位 [区间] | 本轮事务 / 原生请求 | 零写入 |
| --- | --- | --- | --- | --- | --- | --- |
| Node + fake-indexeddb (`mixed`) | 100 (76) | 101.5 ms / 168 tx | 34.8 ms [31.0–48.9] | 106.5 ms [103.8–118.8] | 1 tx | 零写入 |
| Node + fake-indexeddb (`mixed`) | 1,000 (760) | 687.9 ms / 1,608 tx | 30.9 ms [30.1–36.9] | 118.2 ms [107.2–121.9] | 1 tx | 零写入 |
| Node + fake-indexeddb (`mixed`) | 5,000 (3,600) | 3,209.4 ms / 7,608 tx | 36.9 ms [35.1–39.3] | 98.5 ms [77.4–128.6] | 1 tx | 零写入 |
| Node + fake-indexeddb (`mixed`) | 10,000 (6,500) | 6,449.8 ms / 13,808 tx | 42.1 ms [41.2–43.4] | 102.7 ms [102.2–112.7] | 1 tx | 零写入 |
| Chromium PWA (`mixed`) | 100 (76) | 243.6 ms / 170 tx / 796 req | 128.7 ms [116.0–133.3] (38 req) | 134.1 ms [127.6–141.3] | 3 tx (1 预览) / 19 req | 零写入 |
| Chromium PWA (`mixed`) | 1,000 (760) | 849.4 ms / 1,611 tx / 7,157 req | 131.0 ms [115.0–133.6] (38 req) | 126.3 ms [125.0–128.5] | 3 tx (1 预览) / 19 req | 零写入 |
| Chromium PWA (`mixed`) | 5,000 (3,600) | 3,373.8 ms / 7,611 tx / 33,837 req | 114.5 ms [114.3–115.8] (38 req) | 129.5 ms [125.2–137.7] | 3 tx (1 预览) / 19 req | 零写入 |
| Chromium PWA (`mixed`) | 10,000 (6,500) | 6,480.0 ms / 13,811 tx / 61,137 req | 116.7 ms [116.3–118.1] (38 req) | 125.5 ms [124.5–127.8] | 3 tx (1 预览) / 19 req | 零写入 |
| Windows WebKit PWA (`mixed`，开发者批次) | 100 (76) | 21,078.5 ms / 170 tx / 796 req | 1,378.7 ms [861.0–5,698.3] (38 req) | 1,377.0 ms [1,376.7–6,247.6] | 3 tx (1 预览) / 19 req | 零写入 |
| Windows WebKit PWA (`mixed`，开发者批次) | 1,000 (760) | >35,064.9 ms 超时（421 tx 截断） | 857.8 ms [857.1–862.7] (> ~40.8×) | 1,381.3 ms [887.2–1,390.8] (> ~25.4×) | 3 tx (1 预览) / 19 req | 零写入 |
| Windows WebKit PWA (`mixed`，开发者批次) | 5,000 (3,600) | 基线超时未测 | 859.8 ms [859.2–875.5] | 1,379.2 ms [1,379.1–1,395.6] | 3 tx (1 预览) / 19 req | 零写入 |
| Windows WebKit PWA (`mixed`，开发者批次) | 10,000 (6,500) | 基线超时未测 | 873.4 ms [872.3–875.2] | 1,392.8 ms [1,385.8–1,406.6] | 3 tx (1 预览) / 19 req | 零写入 |
| Windows WebKit PWA (`mixed`，独立审查批次单列) | 1,000 (760) | >35,069.0 ms 超时（462 tx / 1,840 req） | 710.7 ms [710.3–711.2] (> ~49.3×) | —（待独立定向复验） | — | — |

> 口径说明：开发者批次与独立审查批次分别列出、不混合计算。对 `main` 1,000 词超时场景仅报告实测超时下界（开发者首轮 `> ~40.8×`、本轮 `> ~25.4×`；独立审查首轮 `> ~49.3×`），不进行无实测依据的推算。首轮与本轮 WebKit 部分冷启动/写后轮次观察到的多秒停顿统一归类为「前序写入相关延迟，具体根因未确认」（不作无证据的 SQLite WAL 底层归因）。浏览器总事务 `3 tx` 包含 `enterTarget` 两次单表读取与 `previewImportDraft` 自身 **1 个只读事务**。基准脚本见 [e2e/import-draft-benchmark.mjs](../e2e/import-draft-benchmark.mjs)。

#### 2. P2-1 历史评分规模扩展与并发写/取消对照（1,000 未匹配 `a..z` 输入 + 他页并发 `renameWordbook`，每档 3 次中位数）

| 环境 / 历史规模（总条数 / 不同 WordId） | 修复前并发改名中位（请求 / 历史键） | 修复后空闲改名中位 | 修复后并发改名中位 [区间] | 修复后预览事务 / 请求 / 历史游标键 | 首键取消并发改名中位（取消后剩余键 / `oldTxAborted`） |
| --- | --- | --- | --- | --- | --- |
| Windows WebKit · 0（0 / 0） | 1,411 ms（92 req / 0 键；独立审查 1,443 ms） | 61 ms | **338 ms** [293–341] | 307 ms / 15 req / 0 键 | — |
| Windows WebKit · 1,000（500×2 / 500） | — | 31 ms | **214 ms** [211–215] | 399 ms / 15 req / 6 键 | **29 ms** [27–29]（1 键 / `true`） |
| Windows WebKit · 10,000（5,000×2 / 5,000） | — | 31 ms | **330 ms** [328–333] | 523 ms / 15 req / 14 键 | **25 ms** [23–27]（0–1 键 / `true`） |
| Windows WebKit · 21,000（10,500×2 / 10,500） | 独立审查 **7,120 ms** [7,037–7,189]（196 req / **21,000 键**；取消 3,209–3,236 ms / 310 键）；本地持久化库 >15,000 ms 超时（15s 仅走 1,034 键） | 62 ms | **462 ms** [452–492] | 647 ms / 15 req / **22 键** | **27 ms** [22–28]（**0–1 键** / `true`，新 1 词结果 `220.9 ms`） |
| Chromium · 0（0 / 0） | 6.0 ms（92 req / 0 键） | 0.4 ms | **2.8 ms** [2.2–4.0] | 5.1 ms / 15 req / 0 键 | — |
| Chromium · 1,000（500×2 / 500） | — | 0.6 ms | **2.6 ms** [2.2–4.8] | 8.6 ms / 15 req / 6 键 | **2.6 ms** [0.5–5.0]（0 键） |
| Chromium · 10,000（5,000×2 / 5,000） | — | 0.5 ms | **5.7 ms** [5.1–7.0] | 10.8 ms / 15 req / 14 键 | **4.5 ms** [3.4–4.7]（0 键） |
| Chromium · 21,000（10,500×2 / 10,500） | **2,465.1 ms** [2,414.5–2,465.2]（196 req / **21,000 键**；取消 25.4 ms / 310 键、取消后 290–300 键） | 0.9 ms | **15.2 ms** [9.1–16.3] | 20.7 ms / 15 req / **22 键** | **4.7 ms** [4.2–5.3]（**0 键** / `true`） |
| Chromium · 50,000 不同词（25,000×2 / 25,000） | — | 0.6 ms | **64.7 ms** [48.0–64.9] | 69.4 ms / 15 req / 66 键 | **5.1 ms** [3.8–5.9]（**0 键** / `true`） |
| Chromium · 50,000 集中（25,000×2 / 500 词） | — | 0.5 ms | **6.2 ms** [5.2–15.5] | 12.2 ms / 15 req / **6 键** | **3.0 ms** [3.0–5.4]（**0 键** / `true`） |
| Chromium · 100,000 不同词（50,000×2，38,243 真实 ECDICT + 11,757 合成词） | — | 0.4 ms | **99.3 ms** [95.3–100.6] | 104.8 ms / 15 req / 102 键 | **3.7 ms** [3.7–4.2]（**0 键** / `true`） |
| Node + fake-indexeddb · 0 / 1k / 10k / 21k / 50k / 50k集中500词 / 100k / 100k集中1000词 | — | — | 6.5 / 5.7 / 32.2 / 68.8 / 463.6 / 56.4 / 1,452.7 / 130.2 ms | 均 1 tx / 2 游标 / 0, 6, 14, 22, 66, 6, 102, 6 键 | 全部零额外写入 |

> 并发脚本见 [e2e/import-draft-history-benchmark.mjs](../e2e/import-draft-history-benchmark.mjs)。注：性能脚本中的 `takeSnapshot()` 对 14 张中小表逐值序列化比较，对 2 张大型历史评分表采用行数 `count()` 核对；完整的 16 表逐值比对由服务单测（`import-draft-history-concurrency.test.ts`、`import-draft-round2-fixes.test.ts`）与 E2E（`readLearningData`）覆盖。WebKit 全部轮次 `snapshotDiffs = []`、`unhandled = []`，取消后 `oldTxAborted = true` 且并发改名耗时回落至接近空闲水平（`22–29 ms`）。受 Windows WebKit 单次 `put` 约 15ms 限制，50,000 / 100,000 行历史扩展在 Node 与 Chromium 全量实测，WebKit 完整实测 0 / 1,000 / 10,000 / 21,000 四档。

### PR #32 第二轮独立审查定向修复（P2-NEW-1 / P2-NEW-2 / P2-NEW-3）

> 基线与范围：沿用分支 `ag/import-draft-recovery-performance` 与原 Draft PR #32，修复前 HEAD `c4e97e06be21750b0bb7f856eff40761b449588e`（远端 CI `52494805616`），`main` 基线 `0eb409e23182bcbabd14950961c2c98cf1238531`。仅修改 `src/services/import-draft-preview.ts` 并拆分纯算法无 IDB 辅助模块 `src/services/import-draft-preview-helpers.ts`，未修改数据库 v4/原生 40、索引、13 表、`runtimeState4.generation`、Backup v5、`runDataWrite`/`trackAppWrite`、正式导入写事务、WordId 契约、FSRS-6、8A/8B/8C 服务、SW、依赖、CI 或全局测试配置。

#### 1. 三项 P2 根因、修复前独立复现与正式修复

1. **P2-NEW-1（大量命中历史身份并发阻塞严重回归）**：
   - **修复前复现（`c4e97e0`）**：在 Windows WebKit 21,000 条真实 ECDICT 历史库（10,500×2）上导入 1,000 个大写命中词（`ecdict[100..1100).map(toUpper)`），独立复现测得 2 轮并发改名 `30,846 ms` / `30,904 ms`（`2,018` 历史游标键，与独立审查中位数 `30,803 ms` 完全吻合）；微基准证实 Windows WebKit 每次单独 `openKeyCursor`/`continue`/`getKey` IPC 往返耗时约 `15.3 ms`（单次系统调度周期），而单次批量 `getAll(range, 2000)` 仅 `15–18 ms`；同时原 `scanCaseInsensitiveAsciiWordIds` 在所有输入共享首字母 `'a'` 时逐键线性遍历全部 `K` 个目标，造成 `O(R·K·L)` 二次方放大（Node 1,164,830 次调用、耗时 `2,275 ms`）。
   - **正式修复**：
     - 抽取纯算法模块 [src/services/import-draft-preview-helpers.ts](../src/services/import-draft-preview-helpers.ts) 实现 `buildAsciiCaseTrie` + `nextAsciiCasingInTrie`，将单步大小写后继计算由 `O(K·L)` 降至 `O(L · log(branching))`（与未决目标数 `K` 无关），彻底消除同首字母 JS 计算退化。
     - 对规范化索引（`dictionary.[version+normalizedWord]`、`customWords.normalizedWord`）与 6 张引用表实现**自适应跳扫 + 字典树引导有界批读**：未命中/稀疏场景（如 `P-1` 21k 未匹配 22 键、`H-4` 52 键、首键/中段取消）全程保持 100% 仅键 `openKeyCursor`；触发命中/步数阈值（连续命中 `>= 6`、累计命中 `>= 10`、ASCII 游标 `>= 30` 步或非 ASCII `>= 24` 步）后切换为有界批读（每批 `1,024`–`2,048` 行，批末由 `nextAsciiCasingInTrie` 跳过剩余重复时间戳与无关间隙，命中稀疏或重复行密集时自动回退至游标跳扫）。其中词典、自定义词、成员、笔记与双卡均采用 100% 仅键 `getAllKeys`（零正文反序列化）；`recallReviews`/`spellingReviews` 受限于 IndexedDB 复合索引 `getAllKeys` 仅返回 UUID 主键，仅在触发高命中批读后按紧界范围读取并只提取 `wordId` 字段。
2. **P2-NEW-2（Unicode 前缀闭区间上界遗漏合法候选）**：
   - **修复前复现（`c4e97e0`）**：词本已有成员 `word:v1:AB\uFFFFZ`（通过 Backup v5 导出校验），输入 `ab\uFFFFz` 时旧版 `previewImportDraft` 返回 `{ addable: 1, existing: 0 }`，而正式 `importWords` 返回 `{ added: 0, duplicate: 1, wordId: 'word:v1:AB\uFFFFZ' }`。根因为 `buildMergedWordIdPrefixRanges` 使用闭区间上界 `prefix + '\uffff'`，小于 `prefix + '\uffffZ'`。
   - **正式修复**：实现 `computeStrictPrefixUpperBound` 计算严格排他 UTF-16 后继上界（从右向左递增首个 `< 0xFFFF` 码元，全 `0xFFFF` 时返回 `null` 退化为 `IDBKeyRange.lowerBound`），`buildMergedWordIdPrefixRanges` 正确合并相邻/包含/重叠半开区间 `[lower, upper)`，`buildHalfOpenWordIdKeyRange` 在普通索引与 `[wordId+reviewedAt]` 复合索引（`[upper, minKey], upperOpen: true`）上实现完全一致的 `wordId` 语义。
3. **P2-NEW-3（嵌套预览取消误伤外层合法写事务）**：
   - **修复前复现（`c4e97e0`）**：在兼容 `runDataWrite` 写事务内写入词本后调用带 `signal` 的 `previewImportDraft`，首键取消时内部 `onTxAbort` 对复用自外层的原生 `IDBTransaction` 调用 `tx.abort()`，触发 `PrematureCommitError` 并导致外层已授权写入丢失（`outerPersisted: false`）。
   - **正式修复**：进入事务前检测 `Dexie.currentTransaction` 与 `tx.parent` 严格区分独立自有只读事务与嵌套复用事务；独立事务保持 `tx.abort()` 快速释锁（`cancelToTxEnd 3–7 ms`）；嵌套事务绝不注册 `tx.abort()`，并在子事务回调内捕获错误返回 `{ ok: false, error }` 使 Dexie 正常 resolve 子事务而非触发 `parent._reject(e)`，随后在子事务外重抛给调用方——外层捕获 `AbortError` 后可继续合法写入并成功提交，未捕获或外层主动抛出仍照常完整回滚，不兼容外层事务保留既有 Dexie 安全报错。

#### 2. 复杂度与数据分布口径修正（撤回未经证明的 `O(min(2K, D))` 通用宣称）

- 设未决 ASCII 规范化键数为 `K`、最大词长为 `L`、单表不同 `WordId` 数为 `D`、总历史行数为 `N`、游标实际返回键数为 `R`：
  - ASCII 大小写字典树构造 `O(sum(len))`（空间 `O(sum(len))`），单步后继查询 `O(L · log(branching))`（`branching <= 128`），消除原 `O(R · K · L)` 二次方计算退化。
  - **数据分布差异**：未命中/稀疏场景（如 `P-1` 21k 仅 22 键）无需批读；高命中/密集分布经自适应切换将 WebKit 往返次数从 `O(R)`（如 `2,018` 次 × `15.3 ms` = `30.8 s`）压缩至 `O(R_probe + ceil(span / 2048))`（如 `12` 游标键 + `4` 批读 = `306 ms`）。
  - **最坏情况**：在极端多大小写变体（如单词 `1,023` 种合法变体全部命中）或同前缀非 ASCII 密集桶（如 `1,024` 个同前缀无关键）下，所有命中或前缀区间内记录仍须按既有 `WordId` 契约完整核对，空间与总扫描工作量与该区间实际条目数成正比；混合 ASCII 与非 ASCII 输入时单张引用表分别运行 ASCII 与非 ASCII 两条扫描路径（最多 2 条/表，不再泛称「每表单游标」）。

#### 3. 三环境性能与并发对照（第二轮修复后，每组 3 轮原值与中位数）

##### A. Windows WebKit 生产 PWA（`e2e/import-draft-history-benchmark.mjs`，1,000 输入，全部 `snapshotDiffs = []`、`unhandled = []`）

| 场景编号与工作负载 | 历史规模（背诵+拼写 / 不同词） | 空闲改名中位 | 并发改名中位 [三轮原值] | 预览 UI 中位 | 历史游标键 / 批读次数 (行数) / 总请求 | 最大帧间隔 | 取消并发改名 [原值] / 取消后键 / 释锁耗时 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 历史 · `unmatched` / `astra-hits` | 0 (0+0 / 0) | 18 / 17 ms | **301 ms** `[301,304,301]` / **243 ms** `[243,247,241]` | 882 / 369.5 ms | 0 / 0 / 15 req | 32 / 31 ms | — |
| **P-12** 真实 CSV 1k 高命中（原 `12,609 ms`） | 1,000 (1,000+0 / 1,000) | 31 ms | **148 ms** `[135,149,148]` | 447.8 ms | 6 / 1 (994) / 16 req | 33 ms | — |
| **P-6** 审查原高命中（原 **`30,803 ms`**） | 21,000 (10,500×2 / 10,500) | 63 ms | **306 ms** `[306,308,263]` | 554.0 ms | 12 / 4 (4,432) / 19 req | 31 ms | **P-13 首键**：**28 ms** `[28,30,26]` / 1 键 / `3–6 ms`（`aborted: true`） |
| **P-1** 0% 命中 (`unmatched`) | 21,000 (10,500×2 / 10,500) | 22 ms | **457 ms** `[457,458,457]` | 1,054.0 ms | 22 / **0** (0) / 15 req | 32 ms | **P-14 第 10 键**：**28 ms** `[28,30,28]` / 1 键 / `4–7 ms`（`aborted: true`） |
| **P-2** 10% 分散命中 (`hit10`) | 21,000 (10,500×2 / 10,500) | 21 ms | **1,285 ms** `[1290,1279,1285]` | 1,573.1 ms | 60 / 18 (20,374) / 33 req | 33 ms | — |
| **P-3** 50% 分散命中 (`hit50`) | 21,000 (10,500×2 / 10,500) | 23 ms | **1,187 ms** `[1189,1187,1186]` | 1,569.1 ms | 60 / 12 (20,598) / 27 req | 33 ms | — |
| **P-4** 90% 分散命中 (`hit90`) | 21,000 (10,500×2 / 10,500) | 23 ms | **1,188 ms** `[1188,1188,1183]` | 1,558.6 ms | 60 / 12 (20,598) / 27 req | 31 ms | — |
| **P-5** 100% 分散命中 (`hit100`) | 21,000 (10,500×2 / 10,500) | 22 ms | **1,157 ms** `[1162,1157,1152]` | 1,568.0 ms | 60 / 10 (20,020) / 25 req | 33 ms | — |
| **P-9** 同 ASCII 前缀 (`same-prefix`) | 21,000 (10,500×2 / 10,500) | 22 ms | **244 ms** `[245,242,244]` | 550.3 ms | 12 / 2 (3,420) / 17 req | 35 ms | — |
| **P-10** 密集大小写变体 (`case-variants`) | 21,000 (10,500×2 / 10,500) | 21 ms | **273 ms** `[274,273,272]` | 548.9 ms | 12 / 4 (4,280) / 19 req | 32 ms | — |
| **P-11** Unicode 与非 ASCII 前缀 (`unicode`) | 21,000 (10,500×2 / 10,500) | 22 ms | **1,872 ms** `[1873,1872,1870]` | 2,664.7 ms | 108 / 10 (13,274) / 31 req | 47 ms | — |
| **P-7** 重复评分集中 500 词 (`astra-hits` / `unmatched` / `hit50`) | 21,000 (10,500×2 / **500**) | 19–31 ms | **395** `[395,395,397]` / **238** `[238,241,238]` / **457 ms** `[457,456,460]` | 1,063 / 554 / 1,072 ms | 12/6/12 键，12/0/12 批 | 31–33 ms | — |

##### B. Chromium 生产 PWA（0 / 1k / 21k / 50k / 100k，1,000 输入，全部 `maxFrameGap <= 16.8 ms`、`snapshotDiffs = []`）

| 历史规模（总行数 / 不同词） | `astra-hits` 改名中位 | `unmatched` 改名中位 | `hit10` / `hit50` / `hit90` / `hit100` 改名中位 | `same-prefix` / `case-variants` / `unicode` | 首键取消改名（取消后键 / `aborted`） |
| --- | --- | --- | --- | --- | --- |
| 0 (0 / 0) | 1.3 ms `[0.8,1.3,1.3]` | 3.0 ms `[4,3,2.4]` | — | — | — |
| 1,000 (1k+0 / 1k, P-12) | **3.5 ms** `[3.5,3.5,4.0]` | — | — | — | — |
| 21,000 不同词 (10.5k×2 / 10.5k) | **48.5 ms** `[48.2,48.5,49.1]`（原 `289.3 ms`） | **5.9 ms** `[5.8,6.3,5.9]` | `391.9 / 400.2 / 397.9 / 387.3 ms` | `36.2 / 44.9 / 256.8 ms` | 41.0 ms (`0` 键 / `true`) |
| 21,000 集中 (10.5k×2 / 500) | 365.1 ms `[369.5,356.1,365.1]` | 1.5 ms `[1.4,1.6,1.5]` | `hit50`: 363.4 ms | — | — |
| 50,000 不同词 (25k×2 / 25k) | **79.0 ms** `[79,78.2,79.7]` | 105.8 ms `[104.7,108.4,105.8]` | `hit50`: 942.6 ms | — | 39.1 ms (`0` 键 / `true`) |
| 50,000 集中 (25k×2 / 500) | 903.6 ms `[903.6,910.7,900.7]` | 3.1 ms `[3.6,3.1,3.1]` | — | — | — |
| 100,000 不同词 (50k×2 / 50k) | **79.4 ms** `[79.4,82.9,76.1]` | 134.9 ms `[136,134.9,132.2]` | `hit50`: 1,848.9 ms | — | 39.5 ms (`0` 键 / `true`) |

##### C. Node + `fake-indexeddb` 与原混合集 100–10,000 PERF-1 复核（3 轮中位数，零写入）

- **Node 历史矩阵**（预览 / 并发改名中位）：0 历史 `unmatched` `4.11 / 3.58 ms`、`astra-hits` `3.88 / 4.02 ms`；1k P-12 `7.87 / 7.47 ms`；21k 不同词 `astra-hits` **`21.97 / 21.82 ms`**（较 `c4e97e0` `2,275.2 ms` 加速约 **103×**）、`unmatched` `61.75 / 60.74 ms`（`0` `getAll`）、`hit10/50/90/100` `79.33 / 86.00 / 83.16 / 79.59 ms`、`same-prefix` `15.99 ms`、`case-variants` `20.73 ms`、`unicode` `66.13 ms`；21k 集中 500 词 `astra-hits` `85.02 ms` / `unmatched` `16.02 ms` / `hit50` `84.40 ms`；50k 不同词 `astra-hits` `30.49 ms` / `unmatched` `269.01 ms` / `hit50` `230.60 ms`；50k 集中 `astra-hits` `255.73 ms` / `unmatched` `50.68 ms`；100k 不同词 `astra-hits` **`33.67 ms`** / `unmatched` `986.56 ms` / `hit50` `434.39 ms`。
- **原混合集 100 / 1,000 / 5,000 / 10,000（PERF-1 零退化复核）**：
  - Node + `fake-indexeddb`：**`33.34 / 30.74 / 40.24 / 45.02 ms`**（较 `c4e97e0` `106.5 / 118.2 / 98.5 / 102.7 ms` 提升约 2.3–3.8×，恢复至首轮 `d9ade21` 水平）。
  - Chromium 生产 PWA：**`127.4 / 128.7 / 133.1 / 134.1 ms`**（3 tx / 20 req，最大帧间隔 `17.2–17.9 ms`，`zeroWrites: true`）。
  - Windows WebKit 生产 PWA（稳态复用配置）：**`1,389.9` `[1375.9–5510.4]` / `871.9` `[871.1–873.2]` / `860.1` `[859.4–875.4]` / `1,383.4 ms` `[874.6–1891.9]`**（注：刚建数后冷态首跑 100–5,000 出现约 3s 前序写入相关延迟，10,000 档稳态单独实测 `872.9 ms` `[870.8–874.4]`，全部 `zeroWrites: true`）。

### 永久回归与验证结果（第二轮定向修复后全量更新）

- **新增与加固专项**：新增 [src/services/import-draft-round2-fixes.test.ts](../src/services/import-draft-round2-fixes.test.ts)（+8 项，覆盖 `nextAsciiCasingInTrie` 5,000+ 随机对照、半开 UTF-16 范围代数、**U-1..U-15** 双库与官方 `importWords` 逐项目标身份与计数一致、**TX-1..TX-20** 独立/嵌套事务所有权与真实提交/回滚验证、210 组种子 `20260412` 随机差异对照含跨本与单 ID 区分探针及双库 `invalid-selection`）；加固 `import-draft-history-concurrency.test.ts`（C-16/17/18/19/31 全部 16 表逐值比对、C-22 实证拼写游标在途取消与必抛 `AbortError`、双库 `invalid-selection`）与 `e2e/import-draft-recovery.spec.ts`（Phase B 绑定预览事务并断言 `abortedAtCount !== null && oldTxAborted === true`，新增 Phase C 生产 PWA 高命中自适应批读与 `AB\uFFFFZ` Unicode 端到端回归）。
- **专项 3 轮与双时区**：4 套导入草稿专项连续 3 轮均 **40/40**（`4.76s` / `4.6s` / `4.6s`）；10 文件直接相关套件（含 `backup.test.ts`）在 `TZ=UTC`（`12.37s`）与 `TZ=Asia/Shanghai`（`12.20s`）均 **210/210** 通过。
- **默认并行全量 `npm test` 连续五轮**：81 文件 **740/740** 全部一次通过（较 732 基线净增 8 项，0 失败、0 跳过），五轮耗时 `18.00s`、`17.35s`、`17.55s`、`17.46s`、`17.57s`。
- **构建与普通 E2E**：`npm run build`（4 套 tsconfig + Vite + SW 预缓存 13 项）通过；`npm run test:e2e`（WebKit + Edge 全量 38,243 词典）**6/6 通过**（1.9m）。
- **双端生产 PWA（Chromium + WebKit）**：直接相关 4 套（`import-draft-recovery.spec.ts`、`pwa-audit.spec.ts`、`wordbook-refinement.spec.ts`、`study-readonly-interfaces.spec.ts`）首次联合运行 **55/56**（WebKit **28/28** 全通过；Chromium 27/28，仅第 4 项 Phase B 新增的 `oldTxAborted` 强断言因新版 `O(L)` 字典树在 Chromium 上约 2ms 即完成 260 词扫描、早于 Playwright IPC 投递替换文件而收到 `false`，属测试夹具竞态，零业务缺陷）。为测试探针 Phase B 补充只读保活门控后，双端重跑 `import-draft-recovery.spec.ts` **8/8 全部通过**（Chromium 4/4 `2.0/1.8/1.6/2.1s`、WebKit 4/4 `16.9/15.7/14.7/35.7s`，Phase B `abortedAtCount !== null && oldTxAborted === true` 与 Phase C 高命中 + `AB\uFFFFZ` 均通过，0 失败、0 跳过）。
- **尚存限制与透明说明**：① `recallReviews`/`spellingReviews` 在触发高命中批读后使用 `IDBIndex.getAll` 仅提取 `wordId`（未命中/稀疏场景仍为 100% 仅键 `openKeyCursor`），源于 IndexedDB 规范中复合索引 `getAllKeys` 仅返回 UUID 主键且 Windows WebKit 单步游标存在约 `15.3 ms` IPC 往返下限；`wordNotes`、词典、自定义词、成员与双卡全程保持 100% 仅键读取。② Windows WebKit 50k/100k 扩展历史受限于单次 `put` 约 15ms 的建数耗时，本轮在 Node 与 Chromium 全量实测至 100,000 行，WebKit 完整实测 0 / 1,000 / 21,000（不同词 + 集中 500 词）全部核心档位。③ 既有 WebKit SW 启动及离线导航偶发风险仍需后续独立跟踪（本批未修改正式 SW），iPhone / iPad 真机验收、8D-3 全应用综合验收与主题设计尚未开始。

### PR #32 第三轮最小定向修复（P2-A / P2-B / 异常优先级）

> 基线与范围：沿用分支 `ag/import-draft-recovery-performance` 与原 Draft PR #32，修复前 HEAD `4b7b6cbb4354df38ffba13990ac14308e5aa268a`（远端 CI `52517288137`），`main` 基线 `0eb409e23182bcbabd14950961c2c98cf1238531`。仅改动授权文件：`src/lib/prefix-ranges.ts`（新增纯 UTF-16 前缀区间辅助模块）、`src/services/dictionary-data.ts`（仅修正 `readWordCandidates` 非 ASCII 前缀读取范围）、`src/lib/word-case-prefixes.ts`、`src/services/import-draft-preview-helpers.ts`、`src/services/import-draft-preview.ts` 及直接相关测试与文档。未修改 `src/services/word-import.ts` 写事务语义、`src/lib/word-identity.ts` 身份规则、Dexie v4/原生 40、索引、13 表、`runtimeState4.generation`、Backup v5、`runDataWrite`/`trackAppWrite`、FSRS-6、8A/8B/8C 服务、SW、依赖、CI 或全局测试配置。

#### 1. 两项 P2 与异常优先级根因、修复前复现与正式修复

1. **P2-A（Unicode 预览与正式导入 `importWords` 身份不一致）**：
   - **修复前复现（`4b7b6cb`）**：在隔离双库重放独立审查 `audit32-4b7b6cb/u.log` 全部 24 组用例，确认 **10/24 失败**（`A\uFFFFb`、`A\uFFFF`、`A\uFFFF\uFFFFZ`、`\uFFFF\uFFFFZ`、`😀\uFFFFZ` × `{member, history}`）：例如仅成员存在 `word:v1:A\uFFFFb` 时输入 `a\uFFFFb`，预览返回 `{ existing: 1, addable: 0 }`，而正式 `importWords` 遗漏 `A\uFFFFb` 并新建 `word:v1:a\uFFFFb` 及空白自定义占位词。
   - **根因**：`src/services/dictionary-data.ts` 的 `readWordCandidates` 对非 ASCII 前缀调用 Dexie 4.4.7 `table.where('wordId').startsWithAnyOf(prefixes)`，其内部实现等价于 `inAnyRange(prefixes.map(s => [s, s + '\uffff']))` 且默认 `includeUppers: false`（排他上界 `prefix + '\uffff'`），从而漏掉 `prefix + '\uffff'` 及所有 `prefix + '\uffff' + suffix`。
   - **正式修复**：抽取纯字符串区间模块 [src/lib/prefix-ranges.ts](../src/lib/prefix-ranges.ts)（`computeStrictPrefixUpperBound`、`buildMergedPrefixRanges`），供 `dictionary-data.ts` 与 `import-draft-preview-helpers.ts` 共同复用（避免业务查询反向依赖预览服务）。`readWordCandidates` 改用 `table.where('wordId').inAnyRange(finiteRanges, { includeLowers: true, includeUppers: false })`（全 `0xFFFF` 无有限上界时用 `aboveOrEqual`），不改变既有 `matchWordId` 业务契约，修复后 `u.log` **24/24 全部一致**，`lookupWord`、`previewImportDraft` 与 `importWords` 三方完全对齐。
2. **P2-B（Unicode 冷启动导致嵌套外层写事务部分提交）**：
   - **修复前复现（`4b7b6cb`）**：在独立冷进程中，未预热 `word-case-prefixes.ts` 缓存，外层兼容 `runDataWrite` 先写入 `pre` 再嵌套调用 `previewImportDraft('book-a', ['éclair'], { signal })`：微任务取消被捕获时第二笔 `post` 抛 `TransactionInactiveError` 且 `pre` 已落库；未捕获取消时同样保留 `pre`（发生部分提交）；即使无取消也触发 `TransactionInactiveError` 且 `pre` 提前提交。
   - **根因**：`previewImportDraft` 在识别 `Dexie.currentTransaction` 之前 `await prepareCaseKeySearch`，而 `word-case-prefixes.ts` 冷启动每 65,536 码位执行 `setTimeout(0)` 宏任务让出，使外层无待决请求的原生 `IDBTransaction` 提前自动提交。
   - **正式修复**：
     - 在 [src/lib/word-case-prefixes.ts](../src/lib/word-case-prefixes.ts) 将首字符映射构建优化为精确的 BMP（`0x0000–0x33FF`、`0xA000–0xABFF`、`0xF900–0xFFFF`）+ SMP（`0x10000–0x1FFFF`）+ Unicode 3.12 解析法韩文音节（`0xAC00–0xD7A3`），经 Node/Chromium/WebKit 全码位（`0..0x10FFFF`）穷举对照证实与全量扫描 **0 差异**，耗时由 ~108–136 ms 降至 ~16–24 ms；提供零让出 `prepareCaseKeySearchSync` 与保留分段异步且支持按调用方独立取消（`options?.signal`）与异常自愈清理的 `prepareCaseKeySearch`。
     - 在 [src/services/import-draft-preview.ts](../src/services/import-draft-preview.ts) 于任何异步等待前先行检测 `Dexie.currentTransaction`：处于活跃外层事务（含冷启动或共享异步初始化在途 `UB-13`）时直接走 `prepareCaseKeySearchSync` 保持零宏任务让出与完整外层事务原子性；独立调用继续使用异步可取消的 `prepareCaseKeySearch`。
3. **异常优先级与 P3 修正**：
   - 调整前置 `Promise.allSettled` 判定顺序及底层 `onerror`/外层 `catch` 规整逻辑，仅当 `signal?.aborted` 且底层错误属于取消派生（`AbortError` / `TransactionInactiveError` / `InvalidStateError`）时规整为 `AbortError`；已确定的 `DataGenerationError`（`generation-unavailable` / `generation-changed`）、`WordbookError`、`WordImportError` 与真实原生 `DataError` 即使随后发生 `signal.abort()` 亦完整保留。同步修正 `import-draft-preview.ts` 过时的 `>= 16` 步注释，并加固 `import-draft-round2-fixes.test.ts` 的 `TX-16`（改为原生非法键 `DataError`）、`TX-17`（补充嵌套校验）与 210 组差异单 ID 区分探针。

#### 2. 真实浏览器冷启动（Chromium + WebKit 各 3 轮）与 WebKit 性能保护

- **Chromium + WebKit 独立冷上下文实证（每组全新 `browser.newContext()`，零预热，共 30/30 全通过）**：
  - Chromium（每项 3 轮）：`UB-1` 正常冷嵌套 `16.7 / 16.4 / 16.3 ms`（预热后 `1.1–1.4 ms`，`complete`，仅 `wordbooks` 含 `pre+post`）；`UB-6` 冷取消捕获 `15.0 / 15.0 / 15.2 ms`（`complete`，`pre+post`）；`UB-7` 冷取消未捕获 `14.6 / 15.1 / 14.6 ms`（`abort`，16 存储与事务前完全一致）；`UB-8` 捕获后外层自抛 `14.7 / 14.7 / 16.6 ms`（`abort`，16 存储完全一致）；`UB-13` 共享异步初始化在途嵌套 `15.3 / 15.3 / 15.6 ms`（`complete`，`pre+post` 且独立调用返回 `existing: 1`）。
  - WebKit（每项 3 轮）：`UB-1` `280 / 275 / 280 ms`（预热后 `229–230 ms`，`complete`，`pre+post`）；`UB-6` `63 / 62 / 61 ms`（`complete`，`pre+post`）；`UB-7` `44 / 45 / 45 ms`（`abort`，16 存储零变更）；`UB-8` `45 / 45 / 44 ms`（`abort`，16 存储零变更）；`UB-13` `288 / 276 / 273 ms`（`complete`，`pre+post` 且独立调用返回 `existing: 1`）。
- **Windows WebKit 生产 PWA 性能保护复核（`e2e/import-draft-history-benchmark.mjs`，全部 `snapshotDiffs = []`、`unhandled = []`）**：
  - `P-1` 21,000 历史 1,000 未命中：并发改名 **`455 ms`** `[454,455,456]`（22 游标键 / 0 批读 / 15 req）。
  - `P-6` 21,000 历史 1,000 高命中：并发改名 **`277 ms`** `[275,277,277]`（12 游标键 / 4 批读 4,432 行 / 19 req，最大帧间隔 `31–32 ms`）。
  - `P-12` 1,000 背诵真实 CSV：并发改名 **`150 ms`** `[151,150,150]`（6 游标键 / 1 批读 994 行 / 16 req；注：首次在深路径新建冷 WebKit 配置时出现 1 次 `#/settings` 15s 初始化超时，换用短配置路径与端口 `4398` 后 3/3 完成）。
  - `P-11` 21,000 历史 Unicode 混合：并发改名 **`1,878 ms`** `[1878,1881,1873]`（首轮冷 Unicode 缓存 UI `2,795.7 ms` / 最大帧间隔 `31 ms`，第 2/3 轮预热后 UI `2,644.7 / 2,633.4 ms` / 最大帧间隔 `32–33 ms`，与 `4b7b6cb` 中位 `1,872 ms` 一致无退化）。
  - `P-7` 21,000 集中 500 词：并发改名 **`398 ms`** `[398,397,398]`（12 游标键 / 12 批读 / 27 req）。
  - `P-13` 首键取消：`26 / 29 / 29 ms`（中位 **`29 ms`**，`cancelToTxEnd 4–7 ms`，`oldTxAborted: true`，取消后仅 `1` 键）；`P-14` 第 10 键取消：`63 ms`（空闲 `63 ms` / `writeWait 16 ms`，`cancelToTxEnd 5 ms`，`oldTxAborted: true`，取消后 `1` 键）。

#### 3. 第三轮正式验证结果

- **新增永久测试**：新增 [src/services/import-draft-round3-fixes.test.ts](../src/services/import-draft-round3-fixes.test.ts)（+8 项：纯区间与全码位 `0..0x10FFFF` 零差异等价校验、完整重放 `u.log` 24 组、`UA-1..UA-18` 覆盖全引用表与 Backup v5、`UB-1..UB-20` 真模块隔离冷启动、`actual.log` 全部 8 组代次与原生 `DataError` 异常优先级矩阵）；在 `e2e/import-draft-recovery.spec.ts` 新增真实生产 PWA `P2-A PM7` 端到端回归（覆盖 `a\uFFFFb`、`a\uFFFF`、`😀\uFFFFz` 恢复草稿预览与正式 `开始导入`）。
- **定向与双时区**：4 套核心专项连续 3 轮均 **36/36**（`2.77s / 2.75s / 2.68s`）；10 文件直接相关套件在 `TZ=UTC`（`5.23s`）与 `TZ=Asia/Shanghai`（`4.79s`）均 **173/173** 通过。
- **默认并行全量 `npm test` 连续五轮**：82 文件 **748/748** 全部一次通过（较 `4b7b6cb` 740 项净增 8 项，0 失败、0 跳过），五轮耗时 `17.27s`、`17.34s`、`17.75s`、`17.72s`、`17.78s`。
- **构建与普通 E2E**：`npm run build`（4 套 tsconfig + Vite + SW 预缓存 13 项）通过；`npm run test:e2e`（WebKit + Edge 全量 38,243 词典）**6/6 通过**（`1.8m`）。
- **双端生产 PWA（Chromium + WebKit）**：4 套联合（`import-draft-recovery.spec.ts`、`pwa-audit.spec.ts`、`wordbook-refinement.spec.ts`、`study-readonly-interfaces.spec.ts`）原有 56 项 **56/56 首次全部通过（0 失败、0 跳过）**；新增第 5 项 PM7 端到端用例在开发期经两处夹具修正（清理 `createBook` 默认示例词、切换至「文件」标签并进入恢复草稿态）后，双端重跑 `import-draft-recovery.spec.ts` **10/10 全部通过**（Chromium 5/5 `2.1/1.8/1.6/2.1/1.5s`，WebKit 5/5 `18.0/16.1/13.9/36.2/11.5s`）。既有 WebKit SW 启动/冷配置初始化偶发超时问题仍未宣称关闭，iPhone/iPad 真机验收仍待执行。

---

## <a id="phase5-8d3a-fix1"></a>阶段五第八批 8D-3a-Fix-1：每日默认计划、导入离页保护、异常优先级修复与测试稳定性

> 基线与分支：基于已合并 PR #32 后的 `main` `60e98eeb4af4d6766950668bf88fd14c75ba4623`（CI `52651151559` / Pages `52651151562` 均成功）新建独立任务分支 `ag/phase5-default-plan-import-guard`。严格遵守工程边界：未修改 Dexie v4/原生 40、索引、Backup v5 格式与恢复事务、FSRS-6、`runDataWrite`/持久代次、SW 更新与切换逻辑、第三方依赖、全局 CI/测试配置及全局导航/主题，未提前实施 DEC-02（8D-3a-Fix-2），界面层零 Dexie 直接导入。

### 1. 实现摘要

- **A. 每日默认计划（`AUDIT-P2-1` / `DEC-01`）**：
  - 新增原子公共服务 [src/services/default-daily-plan.ts](../src/services/default-daily-plan.ts)（`getDefaultDailyPlan`、`saveDefaultDailyPlan`、`createDefaultDailyPlanService`、`DefaultDailyPlanError`、`systemDefaultDailyTargets`），复用 `readAppSettings`、`runDataWrite`、`studyDateAt` 与 `trackAppWrite`，在同一 `runDataWrite([settings, dailyPlans])` 写事务内完成默认目标与今日计划的原子提交或整笔回滚。
  - **已有当日计划 vs 无当日计划语义**：未勾选「同时应用到今天」时，若当日已有 `dailyPlans` 记录则仅修改 `settings.defaultDailyTargets`（完整保留他页最新今日计划）；若当日尚无 `dailyPlans` 记录且默认有效值变化，则同事务内落库保留今日原有有效目标；无有效变化时零写入不创建多余记录。勾选「同时应用到今天」时同事务同步提交新默认值与今日三项计划并保留既有已完成量与学习历史。恢复系统默认持久化为 `defaultDailyTargets = null`（展示 `20 / 100 / 0`）。
  - 新增 [src/components/DefaultDailyPlanEditor.tsx](../src/components/DefaultDailyPlanEditor.tsx) 接入 [src/pages/SettingsPage.tsx](../src/pages/SettingsPage.tsx) 学习分组，明确区分「每日计划（仅今天）」与「每日默认计划」；「同时应用到今天」每次打开及保存后均默认不勾选；覆盖 A4 10 类输入校验、同事件循环双击/回车防重提、双页冲突提示、跨学习日重确认、`generation-changed` / `generation-unavailable` 明确区分及提交后读失败只读「重新核对」零重复写入。
- **B. 导入草稿离页保护（`AUDIT-P3-2` / `DEC-03`）**：
  - 新增兼容 `HashRouter` / `MemoryRouter` 的 [src/hooks/useNavigationGuard.ts](../src/hooks/useNavigationGuard.ts)（未重构全应用路由），拦截 `navigator.push/replace/go`、在模块加载阶段早于 `<HashRouter>` 注册 `window` `popstate` 拦截并维护单调 `history.state.idx` 以精确区分前进/后退且取消时不新增任何历史记录，并仅在有效草稿存在时按需注册/清理 `beforeunload`；草稿始终仅留内存零落库。
  - 在 [src/pages/ImportPage.tsx](../src/pages/ImportPage.tsx) 统一覆盖五种导入方式、解析中文件、CSV 参数预览、未处理/已选歧义、失败草稿与删目标原地恢复态；通过共享危险 `ConfirmDialog`（「尚有未导入的内容」，默认聚焦「继续编辑」，Escape 等同继续编辑，「放弃并离开」仅执行一次原离页意图且零额外写入），合法在途导入/建本写事务绝不被取消，目标词本切换保留草稿且不误拦截，数据恢复终态不被弹层阻断或绕过。
- **C. 异常优先级（`8D3-P3-1`）**：修复 [src/services/import-draft-preview.ts](../src/services/import-draft-preview.ts) 并行扫描阶段，以联动内部 `scanController` 与受控 `allSettled` 跟踪及外层非取消错误锁定取代 `Dexie.Promise.all(scanTasks)`，确保 `recallReviews`/`spellingReviews` 后发原生 `DataError` 绝不被晚到微任务 `signal.abort()` 或 `tx.abort()` 覆盖为 `AbortError`，同时立即停止其余扫描。
- **D. 测试稳定性（`8D3-P3-2`）**：移除 `import-draft-round2-fixes.test.ts` `TX-19` 固定 20ms 与 `import-draft-round3-fixes.test.ts` `UB-20` 固定 10ms `setTimeout`，改用确定性事务队列排空与 `setImmediate` 宏任务排空；补齐 `TX-16` 完整并行后发 `DataError` / 先取消后事务失活 / 嵌套捕获与回滚回归及 `TX-17` 真实 `signal` 迟到取消覆盖。

### 2. 生产构建截图（21 张，`docs/screenshots/default-plan-import-guard/`）

执行 `npm run build` 后运行 `node e2e/default-plan-import-guard-screenshots.mjs`（0 页面报错、全视口 0px 横向溢出）：

| 场景 | 320 × 568 | 390 × 844 | 820 × 1180 | 1180 × 820 | 1440 × 900 |
| --- | --- | --- | --- | --- | --- |
| 设置页双入口区分 | — | [390x844](screenshots/default-plan-import-guard/390x844-settings-entries.png) | — | — | [1440x900](screenshots/default-plan-import-guard/1440x900-settings-entries.png) |
| 每日默认计划编辑器 | [320x568](screenshots/default-plan-import-guard/320x568-default-plan-editor.png) | [390x844](screenshots/default-plan-import-guard/390x844-default-plan-editor.png) | [820x1180](screenshots/default-plan-import-guard/820x1180-default-plan-editor.png) | [1180x820](screenshots/default-plan-import-guard/1180x820-default-plan-editor.png) | [1440x900](screenshots/default-plan-import-guard/1440x900-default-plan-editor.png) |
| 默认计划状态（错误 / 应用今天 / 保存 / 恢复默认） | — | [错误](screenshots/default-plan-import-guard/390x844-default-plan-error.png) / [应用今天](screenshots/default-plan-import-guard/390x844-default-plan-apply-today.png) / [已保存](screenshots/default-plan-import-guard/390x844-default-plan-saved.png) / [恢复默认](screenshots/default-plan-import-guard/390x844-default-plan-reset.png) | — | — | — |
| 导入草稿离页确认 | [320x568](screenshots/default-plan-import-guard/320x568-import-leave-guard.png) | [390x844](screenshots/default-plan-import-guard/390x844-import-leave-guard.png) | [820x1180](screenshots/default-plan-import-guard/820x1180-import-leave-guard.png) | [1180x820](screenshots/default-plan-import-guard/1180x820-import-leave-guard.png) | [1440x900](screenshots/default-plan-import-guard/1440x900-import-leave-guard.png) |
| 继续编辑保留 CSV | — | [390x844](screenshots/default-plan-import-guard/390x844-import-continue-editing.png) | — | — | — |
| 深色模式（默认计划 / 导入离页） | — | [默认计划](screenshots/default-plan-import-guard/390x844-dark-default-plan-editor.png) / [导入离页](screenshots/default-plan-import-guard/390x844-dark-import-leave-guard.png) | — | — | [默认计划](screenshots/default-plan-import-guard/1440x900-dark-default-plan-editor.png) / [导入离页](screenshots/default-plan-import-guard/1440x900-dark-import-leave-guard.png) |

### 3. 正式自动化验证记录

- **新增专项 3 轮**（5 文件：`default-daily-plan.test.ts`、`default-daily-plan.test.tsx`、`import-leave-guard.test.tsx`、`import-draft-round2-fixes.test.ts`、`import-draft-round3-fixes.test.ts`）：连续 3 轮均 **34/34**（`4.01s / 3.97s / 4.06s`）。
- **双时区联合**（10 文件）：`TZ=UTC` **72/72**（`6.47s`）、`TZ=Asia/Shanghai` **72/72**（`6.34s`）。
- **默认并行全量 `npm test` 连续 3 轮**：85 文件 **766/766 × 3**（较 748 基线净增 18 项，耗时 `18.15s / 18.41s / 18.38s`，0 失败、0 跳过）。
- **PR #32 定向抽查**：`import-draft-history-concurrency.test.ts` **10/10**（含 21,000 历史高低命中与取消隔离），`round2/round3` Unicode 与嵌套事务全通过。
- **构建与标准 E2E**：`npm run build`（4 套 tsconfig + Vite + SW 预缓存 13 项 `1318.66 KiB`）通过；`npm run test:e2e`（适配 `phase1-ui.spec.ts` 未提交 CSV 离页确认后）**6/6** 通过（`1.8m`）。
- **生产 PWA 回归**：
  - **Chromium 9 套**：`backup`（11 通过 / 6 历史跳过）、`home-plan-refinement`（7/7）、`import-draft-recovery`（6/6）、`phase5-ui`（10/10）、`pwa-audit`（13/13）、`settings-data-management-refinement`（5/5）、`spelling-ui`（20/20）、`statistics`（25/25）、`wordbook-refinement`（8/8），合计 **105 通过 / 0 失败 / 6 项历史构建跳过**（`3.6m`）。
  - **WebKit 6 套核心 + 3 套定向**：`home-plan-refinement`（7/7）、`import-draft-recovery`（6/6）、`phase5-ui`（10/10）、`pwa-audit`（13/13）、`settings-data-management-refinement`（5/5）、`wordbook-refinement`（8/8）联合首次 **49/49**（`15.6m`），加定向 `spelling-ui`（2/2）、`statistics`（2/2）、`backup`（3/3）首次 **7/7**（`2m25s`），合计 **56/56 首次全部通过（0 失败、0 跳过）**。
- **开发期首次失败与修正记录（全部如实披露）**：① `default-daily-plan.test.tsx` DP-24 mock 曾因异步门控在 `await realSave` 后才赋值导致首次失败 1 次，已改为前置门控 Promise 后连续 3 轮全通；② `import-draft-recovery.spec.ts` 新增浏览器历史专项开发期首次在 Chromium/WebKit 暴露了 `window` 目标阶段 `popstate` 监听器注册顺序与未索引 hash 条目 `idx` 缺失导致 `HashRouter` 算出 `NaN` 的两处真实浏览器缺陷，改为模块级预注册 `popstate` 分发器并统一维护 `history.state.idx` 后双端首次通过；③ `phase1-ui.spec.ts:400` 因加载未提交 CSV 后直接 `page.goto('#/settings?panel=all')` 触发获批的新离页确认，已按授权适配为显式点击「放弃并离开」后继续原断言，6/6 通过。

### <a id="pr-33-first-review-fixes"></a>4. PR #33 首次独立审查最小定向修复（AUDIT33-P1-1 / P1-2 / P2-1 / P2-2 / P3-1）

> 基线与范围：沿用分支 `ag/phase5-default-plan-import-guard` 与原 Draft PR #33，修复前 HEAD `71e4e77aefd65658407757e9b62fa798bf9ac705`（远端 CI `52677892128`），`main` 基线 `60e98eeb4af4d6766950668bf88fd14c75ba4623`。产品代码严格限定于 `src/hooks/useNavigationGuard.ts`、`src/pages/ImportPage.tsx` 与 `src/components/DefaultDailyPlanEditor.tsx`；未修改公共服务接口（`INTERFACES.md` 无需变动）、Dexie v4/原生 40、索引、Backup v5、`runDataWrite`/`trackAppWrite`、FSRS-6、SW、依赖、CI 或全局导航/主题，未实施 8D-3a-Fix-2（DEC-02）或 8D-3b。

#### 4.1 五项实证缺陷根因与修复策略

1. **AUDIT33-P1-1（连续双后退导致 URL 与 React 页面永久错位）与 AUDIT33-P1-2（无 `idx` 历史条目错误识别方向）**：
   - **修复前复现（`71e4e77`）**：在独立 scratch 副本复现双端原探针——Chromium 连续两次 `window.history.back()` 后地址落至 `#/`（`idx=2`）而界面仍为导入页、再次后退 `dialogCount=0`（`revertingRef` 永久未归零，根因为 Chromium 队列中的第 2 次 `back()` 取消了第 1 次 `popstate` 中发出的 `history.go(+1)`，原代码遇到 `!matched` 仅吞掉事件不做再次恢复）；双端无 `idx` 前置条目 `{ customKey: 'keep-me' }` 后退时被旧 `ensureHistoryEntryIndexed()` 误赋 `idx=6`，算出 `delta=+1` 反向执行 `history.go(-1)` 跳回 `#/books`（`idx=0`）并永久锁死。
   - **方向识别与恢复状态机（`src/hooks/useNavigationGuard.ts`）**：
     - 彻底移除给未索引条目编造 `lastObservedHistoryIdx + 1` 的逻辑。
     - **Tier 1（具备 Navigation API 的现代 Chromium / WebKit）**：直接以 `window.navigation.currentEntry.key` 精确标识受保护条目和目标条目，恢复统一调用幂等 `navigation.traverseTo(guardKey)`、确认离开调用 `navigation.traverseTo(targetKey)`；零篡改 `history.state`（完整保留原业务字段），连续多后退/交错前进后退/无 `idx` 前后条目/混合与重复 URL 均精确收敛且不产生额外历史记录。
     - **Tier 2（无 Navigation API 降级，如 jsdom / Firefox / 旧版 Safari）**：仅在受保护条目写入私有 `__wfGuardToken`（保留原字段、不编造 `idx`）；双方均有合理有限 `idx` 时走步数恢复，否则采用有界双向探测（`+1/-1/+2/-2`，`history.length` 增长优先 `-1`）并配安全退出兜底（目标条目不可达或达到上限时通过 `history.pushState` 对齐 URL 并转为显式 hash 导航，绝不永久停留在恢复态）。
     - **生命周期与浏览器边界**：`when` 变为 `false`（清空草稿或进入恢复终态）同步清除 `blocked`/`pendingRef`/`queuedProceedRef`；组件卸载与 React StrictMode 清理注销 `activePopStateGuards`、定时器与 navigator 包装，屏蔽过期异步回调。受限于浏览器同源文档安全模型，跨站离开或无站内上一页的深链接离开仅依赖 `beforeunload`，不宣称对跨站与 iOS 全场景具有完全可控性。
2. **AUDIT33-P2-1（默认计划写后核对挂起期他页修改仍报绿字已保存）**：
   - 在 `src/components/DefaultDailyPlanEditor.tsx` 新增 `CommittedDefaultPlan` 记录真实事务返回（`mode`、`studyDate`、`generation`、区分 `null` 与显式 `20/100/0` 的 `defaultTargets`、`applyToToday`、`appliedTodayTargets`、`changedDefault`/`changedToday`）与纯函数 `evaluatePostCommitFeedback`，统一覆盖首次写后核对、手动「重新核对」与核对后前台刷新 8 类结果；在 `src/services/default-daily-plan.test.ts` 补齐 `DF-15`（`settings.put` 故障注入整笔回滚）。
3. **AUDIT33-P2-2（目标加载中/失败/不存在期间的离页保护空窗）与 AUDIT33-P3-1（多导入页签草稿丢失）**：
   - `ImportPage.tsx` 的 `hasProtectableDraft` 不再依赖 `targetBook && targetBook.id === bookId`，加载中/读取失败/目标不存在/原目标丢失全部挂载 `leaveGuardDialog` 并记录 `lastValidBook`，有草稿遇失效或读失败时提供「重新读取」（只读校验代次）、「返回原目标并保留草稿」、「重新选择目标词本」（原地 `WordbookPicker`）及受保护的「返回单词本列表」，避免死路且在无广播完整恢复时转入恢复终态不阻断退出。
   - 一次成功导入仅清空本次提交且内容未在途变化的单个页签，保留其余页签未提交草稿与 CSV 解析参数；「继续导入」不再清空剩余页签并自动切至剩余草稿页签，结果页明确提示仍有未提交内容，防止已提交内容重复导入。

#### 4.2 定向修复验证记录（全部首跑与复跑如实披露）

- **新增永久回归**：Vitest 新增 6 项（`DF-1..DF-15`、`DG-1..DG-15`、`MT-1..MT-12`、`NG-24/25/27/28`）；PWA E2E 新增 3 项（`home-plan-refinement.spec.ts` `DF-1` 双页实测、`import-draft-recovery.spec.ts` `NG-1..NG-19/22/23/25/30` 含双端各 5 轮双后退与无 `idx` 前置条目回归、以及 `AUDIT33-P2-2 & P3-1` 真实浏览器回归）。
- **专项 3 轮与双时区**：3 文件专项连续 3 轮均 **24/24 × 3**（`7.70s / 7.70s / 7.77s`；首跑 2 处新增测试定位调整：`describeError` 文案与激活词本选项名 `/丙本/`，零产品缺陷）；10 文件 `TZ=UTC` 与 `TZ=Asia/Shanghai` 均 **114/114**（`13.53s`）。
- **默认并行全量 `npm test` 连续 3 轮**：85 文件 **772/772 × 3**（较 766 基线净增 6 项，0 失败、0 跳过，末轮 `19.97s`）；`npm run build`（4 套 tsconfig + Vite + SW 预缓存 13 项 `1329.44 KiB`）与 `npm run test:e2e`（**6/6**，`1.9m`）全部首次通过。
- **双端生产 PWA 与原审查探针复核**：
  - `home-plan-refinement`（8+8）与 `import-draft-recovery`（8+8）：首跑 **29/32**（`home-plan-refinement` 双端 **16/16** 首次全过；`import-draft-recovery` 2 处新增测试定位问题——`继续导入` 非精确匹配撞到目标按钮 `aria-label`、以及窄屏 WebKit 导入页隐藏底栏导致 `getByRole('link', { name: '统计' })` 不可见），修正 2 处测试定位后重跑 2 项新增 PR #33 专项双端 **4/4** 全部通过（Chromium `4.9s / 1.4s`，WebKit `16.9s / 7.3s`）。
  - 其余 4 套核心全量（`phase5-ui`、`pwa-audit`、`settings-data-management-refinement`、`wordbook-refinement`）：Chromium **36/36**（`1.8m`）、WebKit **36/36**（分两批 `18/18` `8.0m` + `18/18` `4.2m`），均 **100% 首次通过（0 失败、0 跳过）**。
  - 3 套定向回归（`statistics` 历史导航 3 项、`spelling-ui` 日计划/跨日 2 项、`backup` 恢复保护 2 项）：Chromium **7/7** 首次全通过；WebKit 首跑 **6/7**（既有未改动用例 `statistics.spec.ts:642` 在窄屏 `390×844` 媒体查询切换前点击 `详细记录` 偶发超时，单独复跑 **1/1** `21.6s` 通过）。
  - 独立 scratch 复跑 Neon 全部 10 组浏览器 NAV 探针（双端合计 20 组）：**20/20 全部通过**，`NAV-2` 与 `NAV-9_NAV-10` 均 `suspectedBug: false`、全 13 表 `dbEqual: true`、`preservedCustomField: true`、`errors: []`。

### <a id="pr-33-second-review-fixes"></a>5. PR #33 第二轮最小定向修复（REVERIFY-P2-1 / REVERIFY-P3-1）

> 基线与范围：沿用分支 `ag/phase5-default-plan-import-guard` 与原 Draft PR #33，修复前 HEAD `8691b438f07df55173a056d17b60ac560a254bc9`（原远端 CI `52710043888`），`main` 基线 `60e98eeb4af4d6766950668bf88fd14c75ba4623`。正式生产代码仅修改 `src/hooks/useNavigationGuard.ts`；未修改 `ImportPage.tsx`、`DefaultDailyPlanEditor.tsx`、任何业务服务、`INTERFACES.md`、Dexie v4/原生 40、Backup v5、FSRS-6、`runDataWrite`/`trackAppWrite`、SW、依赖、CI 或全局测试配置。

#### 5.1 两项缺陷根因、已删除不安全逻辑与最终状态机

1. **REVERIFY-P2-1（无 Navigation API 降级盲目探测导致跨文档回退 `about:blank` / 外部站丢草稿）**：
   - **修复前复现（`8691b43`）**：在独立 scratch 副本复现 `nav-dual-path-audit.mjs`——`chromium_noNavApi` 的 `P1-1_5rounds`（`SecurityError: localStorage`，已退回 `about:blank`）、`NB-1` 与 `NB-2_NB-3` 及 `webkit_noNavApi` 的 `NB-2_NB-3` 均失败，根因为 `history-probe` 的 `probeOrder=[1,-1,2,-2]` 在缺乏方向证明时向后盲步（如 `history.go(-2)` / `history.go(-4)`），从邻近文档边界的无 `idx` 条目直接退离当前 SPA 文档。
   - **已删除的不安全探测逻辑**：彻底删除 `history-probe` 模式、`advanceHistoryProbe`、`remainingOffsets`/`offsetFromUserEntry`/`inFlightOffset`、`probeOrder` 以及依赖不可信 `history.state.idx` 的 `history-delta` 恢复分支。
   - **最终双路径可信判定与状态机（仅保留 `nav-api` 与 `history-slot` 两种有界恢复态）**：
     - **Tier 1（Navigation API 可用，默认 Chromium / WebKit）**：直接按 `window.navigation.currentEntry.key` 识别条目并以幂等 `navigation.traverseTo(guardKey/targetKey)` 恢复与离开，零改写 `history.state`，完整保留前进/后退历史与业务字段（含重载前无 `idx` 条目与 `NB-2_NB-3` 前进目标 `#/settings`）。
     - **Tier 2a（无 Navigation API + 已证实同文档会话带 `__wfNav: { sid, slot }`）**：仅当 `hasNavigationApiSupport() === false` 时安装轻量会话带，随同文档 `pushState`/`replaceState` 与已证实 `history.length` 增长的新 hash 推送维护严格连续槽位（不编造 `idx`、绝不写入草稿或 CSV 内容、在页面重载/BFCache `pageshow.persisted` 或无守卫落入未证实条目时自动轮换 `sid`）。同一 `sid` 下 `guardSlot - entrySlot` 数学上必为站内精确有符号步数，执行 `history.go(guardSlot - entrySlot)`，完整保留前进历史（实证 `A-13` `#/settings` 仍可达）与自定义 `state`。
     - **Tier 2b（无 Navigation API + 未证实条目，如重载前无 `idx` 条目或邻近 `about:blank`/外部源条目）**：**零 `history.go` 调用**，杜绝应用恢复逻辑触发跨文档卸载；改用 `restoreViaConservativePushState` 在当前被拦截条目 `U` 之上压回受保护 URL（不修改 `U` 的 `history.state`），连续取消替换同一前方条目保持 `history.length` 有界，确认离开执行 `history.go(-1)` 准确回到 `U` 并保留其自定义业务 `state`。
     - **平台边界透明声明**：在缺乏 Navigation API 且用户从重载前/未追踪历史条目触发 `popstate` 时，浏览器标准 History API 无法在不跨步的情况下同时判定任意历史方向与跨文档边界；本方案优先保障零跨文档卸载与零草稿丢失，在此特定边界下 `pushState` 会不可避免截断 `U` 之后的前进历史（正常同会话路径与 Navigation API 路径均不受影响，不将普通取消退化为历史截断）。`RECOVERY_DEADMAN_MS = 500ms` 看门狗仅作兜底退出，绝不将慢事件视作越界继续探测。
2. **REVERIFY-P3-1（确认离开 `traverseTo` 失败后 `confirmedLeaveRef` 卡死与 `beforeunload` 丢失）**：
   - **修复前复现（`8691b43`）**：双端默认 `NB-5_navApiReject` 均复现 `stuckBypassed: true` 且因未捕获 `transition.committed` 产生 `pageerror: Superseded`。
   - **正式修复**：引入单调 `locationEpochRef` 与 `leaveAttemptRef` 令牌及幂等 `syncBeforeUnload()`；`executePending` 对 `transition.committed` 挂 `.catch(() => {})` 消除未捕获拒绝，并在 `transition.finished` 异步 reject、同步 throw、`traverseTo` 结算后仍停留在原页或 `push/replace/go` 同步异常时调用 `restoreGuardAfterFailedLeave(attemptId, epoch)`——严格校验仍处于同一挂载实例、同一 `locationEpoch` 与同一 `leaveAttempt` 后复位 `confirmedLeaveRef`/`bypassingPopRef`/`bypassingRef` 并幂等重挂 `beforeunload`；目标 key 消失时若目标 hash 与当前不同则平滑回退导航，否则恢复保护；迟到失败在新导航成功、`A→B→A` 重入、清空草稿、完整恢复终态或卸载后全部静默忽略零泄漏。

#### 5.2 第二轮验证记录（首跑与复跑全量披露）

- **独立 scratch 4 模式复核（Neon 原 `nav-dual-path-audit.mjs` 副本）**：`chromium_default`（6/6）、`chromium_noNavApi`（5/5）、`webkit_default`（6/6）、`webkit_noNavApi`（5/5）合计 **22/22 全部通过**，全部 `all16Equal: true`、`NB-5 stuckBypassed: false`、`errors: []`（默认双端 `NB-2_NB-3 forwardSurvived: true`，无 Nav API 降级 `NB-2_NB-3` 零卸载保草稿且如实记录 `forwardSurvived: false`）。
- **Vitest 回归**：新增 2 项（`B-1..B-12` 与 `A-14`）：`import-leave-guard.test.tsx` 首跑 8/9（新增 `A-14` 测试中误调用被包装的 `window.history.replaceState` 覆盖了模拟回退槽位，改用 `History.prototype.replaceState` 后连续 3 轮 **9/9 × 3** `7.64s / 7.50s / 7.64s`）；3 文件双时区 `TZ=UTC`（**26/26**）与 `TZ=Asia/Shanghai`（**26/26**）均首次通过；默认并行全量 `npm test` 连续 3 轮均 **85 文件 774/774**（较 772 净增 2 项，0 失败、0 跳过，末轮 `18.09s`）；`npm run build`（precache 13 项 `1330.70 KiB`）与 `npm run test:e2e`（**6/6** `1.8m`）首次通过。
- **双端生产 PWA（Chromium + WebKit）**：
  - 新增 2 项第二轮专项首跑 2/4（`B-1..B-7` 双端首次通过；`A-1..A-18` 测试脚本在完成 `A-1/A-2` 5 轮双后退后未离开当前草稿即 `page.goto('#/')`，被正常生效的离页保护拦下导致超时），在测试中补齐显式「放弃并离开」后双端重跑 **4/4** 全部通过（Chromium `3.4s / 1.0s`，WebKit `23.4s / 5.7s`）。
  - 最终完整双端生产 PWA 回归（6 套核心全量 `import-draft-recovery` / `home-plan-refinement` / `phase5-ui` / `pwa-audit` / `settings-data-management-refinement` / `wordbook-refinement` + `statistics` 导航与窄屏切换定向 3 项）：**Chromium 57/57**（`54 + 3`，`2m19s`）、**WebKit 57/57**（分 3 批 `18/18` `4.2m` + `18/18` `8.2m` + `18/18 + 3/3` `5.0m`），合计 **114/114 全部一次通过（0 失败、0 跳过）**。

## 8D-3a-Fix-2 · DEC-02 单词详情页独立重置背诵状态

共享 WordDetail 的背诵学习状态区域按当前背诵卡提供操作。没有卡时展示无可重置状态，历史评分仍可翻页。危险确认展示词形、规范 WordId、有效共享词本或无归属说明、会话数和未评分项数。取消默认获得焦点，Tab 可到达确认，Escape 关闭后归还焦点。长列表在 Sheet 内滚动，确认弹层置于之前的提示上方。

只读预览独立于激活词本，旧预览失效时重新核对并等待新的明确确认。保存期间禁止重复提交，背诵和拼写危险操作互斥。保存后在读取历史前后核对持久代次，读取失败仅提供只读核对，已恢复时终止旧操作。核对期间隐藏旧背诵排程。未变的流水保留已加载页，新增流水从首屏重读。复用词本双栏已有的词表及统计刷新回调。学习中的旧题继续由正式评分服务判定失效。

### 永久反例索引

核心用例位于 `src/services/single-recall-reset.test.ts`，界面用例位于 `src/pages/__tests__/single-recall-reset.test.tsx`，生产用例位于 `e2e/backup.spec.ts` 的 DEC-02 组。

| 编号 | 检查内容 |
| --- | --- |
| R-1 至 R-5 | 当前本、非当前本、跨本共享、移出全部成员、删除来源本后精确重置 |
| R-6 至 R-10 | 自定义 Apple 与 apple 隔离、历史无卡、仅拼写、双卡共存 |
| R-11 至 R-15 | wordbook 与 allWordbooks 同时活跃、已评前缀、剩余顺序、最后待办完成时间 |
| R-16 至 R-18 | 活跃拼写、巩固轮次及评分、历史和有效时长逐值保留 |
| R-19 至 R-21 | 重新学习、同日完成量不重复、重新加入后正常评分 |
| R-22 至 R-26 | 他页评分与重置、成员增删与改名、队列变化、同毫秒相同卡片重建 |
| R-27 至 R-29 | 双连接仅一次成功、评分先提交、重置先提交拒绝旧评分、已评分操作幂等 |
| R-30 至 R-32 | 无广播原值恢复使旧确认过期、代次缺失、写后只读重查 |
| R-33 至 R-36 | 非法参数、伪造或跨来源确认、多目标、删卡后与断点写入后真实事务回滚 |
| R-37 至 R-40 | 安全焦点、取消、重复事件、写后读取失败、恢复与重新学习、切词和卸载 |
| R-41 至 R-44 | 双侧分页在途、成功和失败乱序、已展开页、笔记冲突、后续独立拼写重置 |
| R-45 至 R-48 | 原词本成员筛选与既有批量测试、Backup v5 往返、统计与学习记录导出、离页写保护 |

逐值检查读取 13 张当前用户表以及 runtimeState4、dictionary、dictionaryImports。合法重置只允许删除目标 recallCards 行，及修改受影响活跃背诵 learningSessions 的队尾、更新时间和必要的完成状态与完成时间。取消、拒绝、只读核对和回滚以各自操作前的实际快照比较。
