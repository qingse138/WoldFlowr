# WordFlow 第一轮界面与信息架构

基于 `b99b0280d27148a79142e3c611d28eb13466af18` 的体验版。以用户确认的 Astra 七页方案、补充说明和随附 HTML 为参考，取其信息顺序、字号层级和布局。沿用绿色和现有浅色、深色、跟随系统选项。所有数量和日期均由当前设备上的学习记录计算。

## 如何使用

- 底部依次为学习、拼写、单词本、统计。查词和设置移到页首。宽度从 960 CSS 像素起，四个入口移到左侧。窄分屏恢复单栏。原有散列路由继续可用。
- 首页从当前词本开始。点击「调整计划」、新词数、可复习数，或从拼写和设置进入同一个计划编辑器。三个字段各自显示已完成量和目标。一次只保存所选项目，仍按学习日、跨词本共享。跨日保留草稿并要求再次确认。独立巩固、指定词和提前复习断点仍有各自入口。
- 首页「新词可学」按当前词本未学数、剩余额度及服务可用任务数取小值。当日已经学过又到期的短时重复单列为到期巩固。这些任务属于普通背诵，与「今日巩固」的独立轮次分开。
- 「当前可复习」来自实际背诵队列，受计划和已完成记录约束。「已到期」和「今天稍后」是卡片排程。当前词本复用首页进度，按到期时间分页读取已学词表，使用设置中的学习日边界。跨本复用统计快照中现存成员去重后的背诵预测。拼写卡片不参与。预测单独异步读取，不阻塞开始背词。多页读取期间若另一页改动数据，以下次前台刷新或 30 秒轮询结果为准。
- 拼写先展示当前词本的未完成轮次。继续按钮只恢复选中的原断点。新练习可展开两种题型、五种范围、数量和手动选词，支持显式沿用最近可读的未完成轮次配置。总结页再练沿用原配置。旧轮次缺少选词范围时直接说明，避免把当前选项误当成旧配置。未新增历史偏好存储。
- 单词本显示当前词表，按书名进入其他词本仅浏览。导入页显示目标，切换浏览目标时先撤下原词本的操作区。保留编码、选列、预览、重复项、成员批量操作、选词训练、重置及自定义词。保留原筛选、排序和搜索。打开词条使用同一路径上的 `word` 参数，词表保持挂载，窄屏覆盖、宽屏并排。独立词条链接仍可打开。
- 设置按学习、数据、软件分组。详情使用 `panel` 参数，宽屏可边看分类边改设置。「展开全部设置」保留同时查看更新保护和备份进度的途径。关于、备份及离线词典页支持复制显示的信息。应用更新、保护文件、确认保存和最终替换继续使用原流程。
- 正式背诵、巩固及拼写隐藏全局导航。背诵词表只列当前和已答过的词，避免提前展示后续题目。窄屏使用抽屉，宽屏使用可收起的右栏。翻面后长释义独立滚动，保留英美音、笔记和详情。评分失败可在当前题重试，已保存后的读失败只重读。发音组件继续按展示操作隔离。
- 拼写保留提示、反馈后显式继续、发音错误和 15 秒超时恢复。输入时依据可视视口调整滚动，优先保留输入框和提交按钮，旋转和分屏不会重建题目。巩固沿用专注布局，使用独立断点、评分、重现和总结。

## 统计口径

首屏显示选定区间、新学、复习、拼写、有效时长、连续学习和趋势。支持 7 天、30 天、90 天、全部。区间词数直接取服务的区间去重结果。趋势图用可聚焦的日期按钮和 CSS 柱形，每次显示一个指标。点击日期可读同一天的四项数据。长区间保留原来的 14 天分页，与下方数据表使用同一组日期。小屏可横向查看完整表格。

详细统计保留每日数量与时长、巩固次数和评分、累计历史、当前成员、区间历史、各词本进度。部分时长缺失时标注已知部分，无法按日归属的历史用时不摊到各天。未来预测可在前 7 天、完整 30 天间切换。订阅、失败重读、范围往返和恢复期间的过期结果隔离均沿用原机制。

## 范围与暂缓事项

未改动核心服务、公共类型、数据库、调度器、备份格式、Service Worker 或项目依赖。保留 FSRS-6、ts-fsrs 6.0.1、Dexie v3、原生版本 30、备份 v4、13 张用户逻辑表和代次检查。评分和轮次沿用原 operationId 和 requestId。没有增加考试资源、真题、倒计时或演示数据。最终主题、图标、全局性能重构和正式发布留待后续确认。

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
