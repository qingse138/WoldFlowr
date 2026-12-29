# WordFlow 开发进度

## 当前进度

### 阶段五 8D-2b 导入目标恢复安全、CSV 预览一致性与大批量草稿核对性能

- **[PR #31](https://github.com/qingse138/WoldFlowr/pull/31) 已正式合并，8D-2a 验收结束**。已核实 `main` 基线 `0eb409e23182bcbabd14950961c2c98cf1238531`（[CI 52425355619](https://github.com/qingse138/WoldFlowr/actions/runs/52425355619) 与 [Pages 52425355416](https://github.com/qingse138/WoldFlowr/actions/runs/52425355416) 均成功）。本批任务分支 `ag/import-draft-recovery-performance`，提交 Draft PR 等待独立审查，未合并，未进入 8D-3 或主题设计。
- **FINAL-P3-1（无草稿创建目标旧代次导航）**：移除 `src/pages/ImportPage.tsx` `enterTarget` 中 `created && !hasDraft ? generation : getDataGeneration()` 特殊分支，无草稿与有草稿统一在目标加载阶段并发复核实时 `getDataGeneration()` 与 `target.generation`；代次变化阻止旧授权导航并呈现准确恢复提示与新页面重新打开入口，`generation-unavailable` 与普通读故障分别反馈且不误报恢复，保留只读重核与原创建写保护。
- **FINAL-P3-2（CSV 预览旧成员数量闪烁）**：在文件替换、CSV 分隔符/表头/英文列/编码切换及新增只读「清除文件」操作时同步失效 `fileWords`/`csvPreview` 并推进单调解析序号与草稿请求键；新解析在途期间立即卸载/中止旧草稿核对，杜绝「正在解析文件…」下短暂显示旧成员计数，隔离迟到 `resolve`/`reject`/`finally`、同名同字节同词数换文件及快速 `A→B→A`，解析完成后按新真实输入重核并与正式导入保持一致。
- **PERF-1（批量只读草稿核对服务）与 PR #32 首次独立审查定向修复（P2-1）**：新增只读公共服务 [src/services/import-draft-preview.ts](src/services/import-draft-preview.ts)（`previewImportDraft` / `createImportDraftPreviewService`，同步 [INTERFACES.md](INTERFACES.md)），复用 `word-import.ts` 导出的 `cleanImportSpellings` 与既有 `matchWordId` 顺序规则；在单个只读事务快照内并行读取并按既定优先级校验持久代次、目标词本存在性、激活词典版本。首次交付（`d9ade21`）后独立审查确认 FINAL-P3-1、FINAL-P3-2 关闭且原混合样本 PERF-1 成立，同时发现 **P2-1**：未精确命中阶段对 `recallReviews`/`spellingReviews` 使用单字符范围 `between` + `eachUniqueKey` 线性扫游标且回调内不检查 `signal`，在 10,500+10,500 条历史评分与 1,000 未匹配输入下遍历 21,000 个历史键，阻塞同库他页词本改名（独立审查 WebKit 中位数 `7,120 ms`，首键取消后仍推进至 `310` 键）。定向修复（`c9eb573`）将未决候选查询改为每表单个 B-tree 跳扫仅键游标（ASCII 精确 `nextAsciiCasing` 跳过无关键与重复时间戳/跨本重复 `wordId`；非 ASCII 区分安全 ASCII 前缀与 `prepareCaseKeySearch` 跳扫并用 `[wordId, maxKey]` 跳重；移除 8 次多余判空探针；使用 `Dexie.Promise` 保持单事务微任务一致），并在事务上挂接 `signal` 触发 `tx.abort()` + 每步回调检查实现实时停扫与锁释放；最终目标成员归属严格基于 `[wordbookId+wordId]` 目标本核对（未决候选解析依既有 `WordId` 契约仍跨表查历史/他本有效标识，不加载词典、笔记或评分正文）。
- **性能与口径校正（不混算不同批次，仅报告可证下界）**：
  - **原混合样本 PERF-1（10,507 条测试词典 = 10,500 条规范化去重真实 ECDICT 词条 + 7 条人工补造大小写测试词条，200 自定义词，7,550 成员）**：`main` 1,000 词 Windows WebKit 开发者基线在 `35,064.9 ms` 超时，首轮 `d9ade21` 中位数 `857.8 ms`（仅直接支持 **> ~40.8×** 加速下界，移除无依据的 >150× 推算）；独立审查批次同入口 `35,069.0 ms` 超时 vs `710.7 ms`（**> ~49.3×**，单列不混算）；前序写后偶现的约 3.1s 停顿表述更正为「前序写入相关延迟，具体根因未确认」。P2-1 修复后（`c9eb573`）混合集（原始输入 100 / 1,000 / 5,000 / 10,000，去重目标 76 / 760 / 3,600 / 6,500）：Node 中位数 `106.5 / 118.2 / 98.5 / 102.7 ms`；Chromium 中位数 `134.1 / 126.3 / 129.5 / 125.5 ms`（19 原生请求，较 38 减半）；WebKit 中位数 `1,377.0 / 1,381.3 / 1,379.2 / 1,392.8 ms`（19 请求，全档均在 1.4s 内、零截断零写入）。
  - **P2-1 历史评分并发与取消对照（1,000 未匹配 `a..z` 输入 + 他页并发 `renameWordbook`）**：
    - Windows WebKit（空闲改名中位 `31–62 ms`）：0 历史从 `1,411 ms`（92 req，独立审查 `1,443 ms`）降至 **`338 ms`**（15 req）；21,000 条不同 `WordId` 历史（10,500×2）从独立审查 `7,120 ms`（196 req / 21,000 游标键；本地持久化库 15s 超时仅走 1,034 键）降至 **`462 ms`**（`[452–492 ms]`，15 req / 2 游标 / **22** 游标键，远低于 2s 目标）；1,000 与 10,000 历史分别 **`214 ms`**（6 键）与 **`330 ms`**（14 键）；首键后取消并发改名中位 **`27 ms`**（`22/27/28 ms`，取消后仅 `0–1` 键，`oldTxAborted: true`，`unhandled: []`）。
    - Chromium（空闲 `0.4–0.9 ms`）：21,000 历史并发改名从 `2,465.1 ms`（21,000 键）降至 **`15.2 ms`**（22 键，取消后 `0` 键、`4.7 ms`）；50,000 历史不同词 **`64.7 ms`**（66 键）；50,000 历史集中 500 词 **`6.2 ms`**（6 键）；100,000 历史不同词（38,243 真实 ECDICT + 11,757 合成词） **`99.3 ms`**（102 键，取消后 `0` 键、`3.7 ms`）。
    - Node + fake-indexeddb：0 / 1k / 10k / 21k / 50k / 50k集中500词 / 100k / 100k集中1000词 并发改名中位依次 `6.5 / 5.7 / 32.2 / 68.8 / 463.6 / 56.4 / 1,452.7 / 130.2 ms`，历史键步数 `0 / 6 / 14 / 22 / 66 / 6 / 102 / 6`。
- **本轮验证**：新增 [src/services/import-draft-history-concurrency.test.ts](src/services/import-draft-history-concurrency.test.ts)（+10 项覆盖 H-1..H-20、C-16..C-22/C-27/C-28/C-30/C-31、120 组固定种子 `322026` 差异对照与真实双连接并发）、扩展 `import-draft-recovery-performance.test.tsx`（+2 项覆盖 C-23..C-26/C-29/F-5 编码切换）与 `e2e/import-draft-recovery.spec.ts`（+1 项覆盖 P2-1/C-16/C-20 真实历史跳扫与首键取消 + E316 单事务断言）。专项 3 文件连续 3 轮均 **32/32**，8 文件 `TZ=UTC` 与 `TZ=Asia/Shanghai` 均 **131/131**，默认并行完整 `npm test` 连续 5 轮均 **80 文件 732/732**（较 720 基线净增 12 项，0 失败、0 跳过），`npm run build`（4 套 tsconfig + Vite + SW precache 13 项）与 `npm run test:e2e`（6/6）通过，双端生产 PWA 4 套直接相关回归（`import-draft-recovery`、`pwa-audit`、`wordbook-refinement`、`study-readonly-interfaces`）合计 **56/56**（Chromium 28/28、WebKit 28/28，0 失败、0 跳过）。详见 [8D-2b 复现、基准、P2-1 定向修复与矩阵记录](docs/phase5-ui.md#phase5-8d2b)。
- **工程边界与保留风险**：未修改 Dexie v4/原生 40、13 张用户逻辑表、`runtimeState4.generation`、`runDataWrite`、`trackAppWrite`、Backup v5、FSRS-6、评分/统计/导入写事务语义、第三方依赖、CI workflow、全局主题/导航或 Service Worker 正式逻辑，界面层零 Dexie 直接导入。既有 WebKit SW 启动及离线导航偶发风险仍需后续跟踪，iPhone/iPad 真机验收仍待执行。

### 阶段五 8D-2a 测试稳定性与 8B 覆盖

- **[Draft PR #31](https://github.com/qingse138/WoldFlowr/pull/31) 补充修复**。首次 [CI](https://github.com/qingse138/WoldFlowr/actions/runs/52117820618) 在 T-1 A 先完成分支失败（698/699，构建未执行），Chromium 163 通过、13 跳过。独立挂起上个用例词典清单复现跨用例写保护。现在逐例等待已启动的真实词典初始化，新增卸载后延续保护的永久回归。五文件五轮各 58/58，完整第 19 至 28 轮各 700/700（原 688 项，净增 12 项），构建通过。详见[首次 CI 与补充反例](docs/phase5-ui.md#pr-31-首次-ci-与-t-1-补充修复)。未手动重跑 CI。

- [PR #30](https://github.com/qingse138/WoldFlowr/pull/30) 已合并，8D-1 验收结束。已核实 main `2e77a4a135e0a839e3de354a2b3bc2bfbfbaa98c` 的 [CI](https://github.com/qingse138/WoldFlowr/actions/runs/52085701486) 与 [Pages](https://github.com/qingse138/WoldFlowr/actions/runs/52085701483) 成功。8D-2a 分支 `ag/phase5-test-stability` 待独立审查，不合并。
- `da57a51` 在真实服务外层控制异步结算，区分放弃事务与外围写保护、分享与按钮提交、重试旧提示与代次核验、复制成功与列表刷新、巩固翻面与释义就绪。五项旧判断受控反例均失败，修正后五文件双时区五轮各 57/57。
- `e206b5f` 等设置持久化检查完成再采样几何，保留滚动、焦点、历史与路由断言。WebKit SR-6/7/8 连续 5/5。候选更新只添加失败附件，保留首次超时。`7f76c55` 补充错词重练、提示和反馈、同词重复评分、切词乱序与前台刷新、NOTE_CHANGED 事务冲突、失败导入残留、离线新页、代次拒绝和局部重读。8B 最终三轮各 19/19。[CE-1 至 CE-16 逐项矩阵](docs/phase5-ui.md#t-8-逐项审计)列出用例名、文件与行号、原断言和本批补充。
- 首组默认并行 77 文件第 1 至 7 轮各 698/698，第 8 轮 697/698，DST 子进程 7071 ms 超时，无 DOM。未修改 src/lib，单文件 UTC 和上海时区各 5/5。补充笔记事务用例后第 9 至 18 轮各 699/699，保留 688 项、净增 11 项。构建通过，普通 E2E 6/6。详见[逐轮账本](docs/phase5-ui.md#8d-2a-本地验证账本)。
- Chromium 生产首组 52 通过、6 归档跳过。WebKit 备份、巩固、统计离页五轮分别通过 19、19、17、19、19 项，每轮 6 归档跳过。第三轮巩固离线重开报 SW 响应错误，跨学习日初始化超时。其余三文件首次联合 32 通过、2 失败，候选更新初始化超时、8B 断网新页响应错误。候选更新专项另有一次 Vite 项目构建争锁，未进入断言。[失败阶段](docs/phase5-ui.md#t-7-webkit-失败阶段和证据)与[分次结果](docs/phase5-ui.md#浏览器逐次结果)分开保留。尚未确认 WebKit 内部延迟和离线响应错误的根因，不能据复跑通过关闭。
- 只改测试和交接文档。未改正式代码、依赖、全局配置、CI 或 SPEC。8D-2b 保留 FINAL-P3-1 无草稿创建目标后旧代次导航、FINAL-P3-2 CSV 重新解析期间短暂显示旧成员计数、PERF-1 WebKit 大规模导入草稿成员核对。8D-3 综合审查、iPhone/iPad 真机与主题设计均未开始。

### PR #30 第二轮定向修复记录

- **[PR #30](https://github.com/qingse138/WoldFlowr/pull/30) 第二轮定向修复**。main 仍为 `098cf868c4e9be4ee2f8075d2f5c1e59edb8109e`，从 `86d611f93e56772c6e45144aa73fa3203c418eb8` 继续原草稿分支。保留已关闭的 NEW-P2-1、NEW-P3-1。RE-P2-1 在统计读取失败且收到新需求或成功快照跨日失效时补读，同日正常写入沿用订阅。RE-P3-1 在替换地址前加载目的词本，失效时原地保留草稿，允许返回原本或改选，并重新核对成员。RE-P3-2 等待真实焦点释放并用键鼠验证旧图表不可交互。
- **验证**。新增 22 项，原 666 项保留。7 文件双时区专项三轮各 104/104，默认并行完整两组三轮依次通过 688、688、687 和 688、687、688 项。两次历史失败及单文件复跑分开记录。生产构建通过，WebKit SR-10 独立连续 5/5。详见 [RF、DR、几何与测试记录](docs/phase5-ui.md#phase5-8d1-review2)，双端最终运行和远端 CI 结果在原 PR 汇总。仍待独立定向复验。未进入 8D-2、8D-3 或主题设计。

### PR #30 首次修复记录

- **[PR #30](https://github.com/qingse138/WoldFlowr/pull/30) 首次独立审查后定向修复**。从 `be5c06d4c08ed8b6d64e4f54d4c5bae6024b61de` 继续原分支，原四项已通过独立验证。NEW-P2-1 由导入页接管创建提交后的刷新、按 ID 查找和代次核对，避免将读取失败误报为创建失败。共用选择器仅新增可选的创建后回调。NEW-P3-1 在同页刷新期间保留不可交互的布局，失败移除旧内容并提供视口内重试。普通刷新不写窗口滚动位置。详见 [IR、SR 复现、矩阵与几何数据](docs/phase5-ui.md#phase5-8d1-review)。仍为草稿，等待独立定向复验。
- **待办边界**。原 8D-2 清单增加 `session-abandon-review-fixes.test.tsx:866`，B 关闭回调可能先于 A 外围写保护结算，未证实永久泄漏。本次不处理历史偶发、8B 既有覆盖缺口或真机待验。未改核心服务、算法、数据库、PWA 写保护、依赖、CI、导航及主题。

- **定向复验依据**。最终 9 文件 102 项连续三轮通过，覆盖 UTC 与 Asia/Shanghai。全量前两组依次通过 666、665、665 和 666、666、665 项。修正 CE-11 等待路由就绪的断言顺序，两次命中历史词本用例第 389 行。最终默认并行全量连续三轮均为 77 文件 666/666，生产构建通过。生产 PWA Chromium 42/42、WebKit 41/42，WebKit 离线初始化超时单独复跑 1/1。另跑拼写和巩固选择器双端各 2/2。首轮失败及原因见上方矩阵，未增加跳过或重试配置。

### 8D-1 首次送审记录

- **阶段五第八批 8D-1 · 已知问题与统计测试**（`ag/phase5-known-issue-fixes`）。PR #29 已合并，`main` 与 `origin/main` 均为 `098cf868c4e9be4ee2f8075d2f5c1e59edb8109e`，[CI 51916866917](https://github.com/qingse138/WoldFlowr/actions/runs/51916866917) 和 [Pages 51916866913](https://github.com/qingse138/WoldFlowr/actions/runs/51916866913) 均成功。8C-2b 未完成轮次管理及拼写重置联动已随该 PR 交付。
- **本轮边界**。计划核对按事务返回的日期、字段和值显示结果，导入页隔离迟到回调，趋势图只在需要时横向定位选中日期，统计测试区分真实失败与有效内容。未改共用选择器、服务、算法、持久化、依赖、工作流与公共契约。详见 [8D-1 复现和回归记录](docs/phase5-ui.md#phase5-8d1)。待独立审查，未合并，未进入后续批次。
- **8D-1 验证**。相关 7 文件 74 项连续 3 轮通过（UTC、Asia/Shanghai）。默认并行首次三轮 651/651、650/651、651/651，第二轮命中既有 `study-experience-refinement.test.tsx:627`，DOM 仍显示「正在加载释义…」时同步查找「熟练」。单文件复跑 7/7，后续独立三轮均为 77 文件 651/651，历史问题保留至 8D-2。生产构建通过，普通 E2E 6/6。生产 PWA 联合运行 Chromium 与 WebKit 各 68/68，补充双页计划专项各 1/1，含该专项的最终 Chromium 选集另跑 69/69，均无跳过。未替代真机验收。

- **PR #29（阶段五第八批 C-2b）第二轮最小定向修复（P1-NEW-1 / NB-13，分支 `ag/session-abandon-ui`，待修复基线 `2a08acd2753d1cb0fe267e8e056ee9c1b504062a`，原远端 CI `51901644259`，main 基线 `15b14a453059d24d1cd7cf17324e4ecfce9824ec`）**：首轮 P1-1、P2-1、P3-1 及 NB-11/NB-12/NB-14/NB-15 均已通过独立复验正式关闭；本轮严格限定产品代码仅修改 `src/components/UnfinishedSessionsSheet.tsx`，修复确认弹层打开期间前台事件被静默丢弃的问题（P1-NEW-1 / NB-13），未修改数据库 v4（原生 40）、Backup v5、13 张用户逻辑表、`runtimeState4.generation`、`runDataWrite`、核心服务、公共类型、FSRS-6、`AbandonSessionSheet`、`SpellingPage`、`ConsolidationPage`、`SpellingResetSheet`、项目依赖或全局导航/主题，前端零 Dexie 直接导入。
  1. **P1-NEW-1（NB-13，确认弹层期间前台刷新需求版本化保留与关闭同步护栏）**：在 `UnfinishedSessionsSheet.tsx` 引入单调刷新需求版本计数器 `refreshDemandSeqRef`、`attemptedDemandSeqRef` 与 `coveredDemandSeqRef`（并移除 `abandonTargetRef` 渲染期覆写）；`onForeground` 在 `focus`/`pageshow`/有效 `visibilitychange`（`!document.hidden`）触发时于判断 `abandonTargetRef` / `actionBusyRef` / `inFlightRef` 之前同步递增 `refreshDemandSeqRef`，使确认弹层开启期间或微任务调度后发现确认已开启的路径均永不丢弃刷新需求；`canInitiateRowAction()` 同步校验 `refreshDemandSeqRef <= coveredDemandSeqRef && !pendingRefreshRef`；`handleCloseAbandon` 在存在未覆盖刷新需求时立即同步发起 `loadSessions({ silent: true })`（首个 `await` 前即置位 `inFlightRef` 与 `refreshing`，同事件循环内关闭确认 + 点击旧切本/拼写续练/巩固续练/再次放弃严格拦截零写入），无前台事件正常取消零额外读取立即恢复合法操作；`loadSessions` 在启动前捕获 `myTargetDemandSeq` 仅于成功时推进 `coveredDemandSeqRef`，从而既避免 `handleAfterAbandon` 已覆盖需求时在关闭期重复读取，又确保读取在途新触发的前台变化在关闭后补读一次不丢失；读取失败保留错误态与只读重试不陷入自动循环，`enterRestoredTerminal`/关闭/切类型/卸载/StrictMode 完整复位。
  2. **验证结果**：在 `src/pages/__tests__/session-abandon-review-fixes.test.tsx` 新增 7 组确定性测试覆盖 **NB-13a 至 NB-13l**（合计 17 项），同步 1 处 `session-abandon-management.test.tsx:457` 等待确认期 `focus` 触发的关闭后补读完成，并在 `e2e/session-abandon-ui.spec.ts` 新增第 6 项真实浏览器 NB-13 回归；`session-abandon-review-fixes.test.tsx` 连续 3 次 **17/17 × 3**，5 套 Session-Abandon UI 联合 **35/35**（含 `TZ=UTC` **35/35**）；默认并行**连续 3 次全量 `npm test` 全部 76 文件 632/632 通过（0 失败、0 跳过）**；`npm run build` 通过；Chromium + WebKit 双端生产 PWA 回归合计 **88/88 通过（0 失败、0 跳过）**：`session-abandon-ui.spec.ts` **12/12**、`spelling-state-reset.spec.ts` **8/8**、`study-readonly-interfaces.spec.ts` **6/6**、`spelling-ui.spec.ts` **40/40**、`consolidation-ui.spec.ts` **14/14**、`phase5-ui.spec.ts` `UI-P1-1` **8/8**。详见 [docs/phase5-ui.md](docs/phase5-ui.md)。
- **PR #29（阶段五第八批 C-2b）首次独立审查最小定向修复（分支 `ag/session-abandon-ui`，待修复基线 `212a66f10215d60510434cdc291f4f3c115fc299`，原远端 CI `51813724315`，main 基线 `15b14a453059d24d1cd7cf17324e4ecfce9824ec`）**：按项目经理 Request Changes 裁决严格限定在授权产品范围（`UnfinishedSessionsSheet.tsx`、`AbandonSessionSheet.tsx`、`SpellingPage.tsx`）完成全部 3 项缺陷（P1-1、P2-1、P3-1）修复并补全确定性永久回归，未修改数据库 v4（原生 40）、Backup v5、13 张用户逻辑表、`runtimeState4.generation`、FSRS-6、`runDataWrite`、8C-2a 核心服务、8C-1 拼写重置、8A 笔记乐观锁、8B 只读服务、全局导航/主题或项目依赖，前端零 Dexie 直接导入。
  1. **P1-1（NB-3，未完成轮次管理列表前台刷新同步守卫）**：`src/components/UnfinishedSessionsSheet.tsx` 新增 `foregroundPendingRef`、`pendingPostActionRefreshRef`、`listVerifiedRef` 与统一同步入口校验 `canInitiateRowAction()`，在 `focus`/`pageshow`/有效 `visibilitychange` 触发时于 `queueMicrotask` 和首个 `await` 前同步建立刷新保护并置位 `refreshing`；`handleSwitchWordbook`、`handleResumeSpelling`、`handleResumeConsolidation` 与拼写/巩固「放弃此轮」均同步拦截挂载/打开失效、在途操作、在途刷新、已排队前台刷新、代次终态、列表未核实或失败及嵌套确认弹层打开态，实现打开确认与切本/续练的同事件循环双向互斥；刷新期间禁用全部行内操作按钮、刷新失败仅保留只读重试绝不重开旧操作且绝不自动重放被拦截点击；已有合法写事务先开始而前台刷新后到时不取消写事务，改为操作结算后补读一次收敛列表；安全处理关闭/切类型/卸载/重开/StrictMode 路径防永久刷新或永久禁用。
  2. **P2-1（危险确认弹层受控切换目标永久加载）**：`src/components/AbandonSessionSheet.tsx` 在 `[targetKind, targetSessionId]` 目标生命周期及卸载清理中同步复位 `submittingRef`、`activeOpSeqRef`、`verifyingRef`，保留 `sessionSeqRef`/`previewSeqRef`/`opSeqRef`/`verifySeqRef` 迟到隔离，并在 `handleConfirm` 与 `verifyPostCommit` 中双重核对 `openSessionSeq === sessionSeqRef.current` 与操作/核对序号，确保 A 在途提交受 `trackAppWrite` 保护不被取消、切至 B 正常预览、A 迟到 `resolve`/`reject`/`finally` 绝不污染 B 或提前释放 B 的锁、`A→B→A` 与置空重开干净收敛、普通父组件重渲染同目标不解除当前提交锁。
  3. **P3-1（放弃后父级拼写页刷新失败残留旧卡片）**：`src/pages/SpellingPage.tsx` 新增 `sessionsInvalidated` 与 `expiredModeRef`，在 `UnfinishedSessionsSheet` 触发 `onChanged`/`onSwitchWordbook` 时同步失效旧断点列表并在父页读取失败时隐藏未经核实的「未完成的练习」卡片与旧默认选项（绝不误报已放弃失败、绝不误称「当前没有未完成轮次」、绝不重复调用 `abandonSpellingSession`），保留错误提示与严格只读「重新读取」恢复剩余合法轮次；放弃后父级刷新期间遇完整恢复立即清除旧 `data` 与旧代次状态并进入最高优先级 `expired` 终态（「重新打开首页」）。
  4. **验证结果**：新增 `src/pages/__tests__/session-abandon-review-fixes.test.tsx`（10 项覆盖 **A1–A12**、**B1–B8**、**C1–C4** 及 13 表/代次逐值核验），同步更新 `session-abandon-management.test.tsx:423` 等待前台合并刷新结束后再进 CE-22（直接印证 P1-1 刷新期间拦截生效），并在 `e2e/session-abandon-ui.spec.ts` 新增第 5 项真浏览器 P1-1（NB-3）同事件循环拦截与 13 表零写入测试；5 套 session-abandon UI 专项连续 3 次 **28/28 × 3** 且 `TZ=UTC`（**28/28**）与 `TZ=Asia/Shanghai`（**28/28**）全通过；默认并行**连续 3 次全量 `npm test` 全部 76 文件 625/625 通过（0 失败、0 跳过；期间记录到未改动既有测试 `search-word-detail-review-fixes.test.tsx:696` 在 76 并发下偶发抖动，归入 8D 既有测试稳定性清单，未改动该文件）**；`npm run build` 通过；Chromium + WebKit 双端生产 PWA 回归合计 **102/102 通过（0 失败、0 跳过）**：`session-abandon-ui.spec.ts` **10/10**、`spelling-state-reset.spec.ts` **8/8**、`study-readonly-interfaces.spec.ts` **6/6**、`spelling-ui.spec.ts` **40/40**、`consolidation-ui.spec.ts` **14/14**、`word-note-conflict.spec.ts` **6/6**、`home-plan-refinement.spec.ts` **10/10**、`phase5-ui.spec.ts`（`UI-P1-1`）**8/8**。详见 [docs/phase5-ui.md](docs/phase5-ui.md)。
- **阶段五第八批 C-2b：未完成拼写与今日巩固轮次管理界面、放弃练习安全交互及拼写重置联动（分支 `ag/session-abandon-ui`，main 基线 `15b14a453059d24d1cd7cf17324e4ecfce9824ec`，PR #28 已正式合并，main CI `51804030339` 成功，Pages `51804030368` build 与 deploy 均成功）**：严格复用 8C-2a 已验收核心服务完成真实用户界面与端到端业务闭环；未修改数据库 v4 Schema / 索引 / 物理表、Dexie 版本与 Backup v5、数据库迁移与 SW 切换协议、`runDataWrite` 与持久代次、FSRS-6、8C-2a / 8C-1 / 8A / 8B / 导出核心服务、全局导航 / 主题 / 图标或项目依赖，界面层零 Dexie 直接导入，不实施背诵轮次放弃、不提供删除历史记录、未提前进入 8D。
  1. **共享危险确认与写后代次隔离（`src/components/AbandonSessionSheet.tsx`、`AbandonSessionSheet.module.css`）**：所有放弃入口统一经由 `previewAbandonSession` 预览并绑定同一预览返回的 `(kind, sessionId, confirmation, generation)` + `confirmed: true` 调用 `abandonSpellingSession` / `abandonConsolidationSession`（绝不替换为最新 Context `generation`，绝不拼接不同轮次/代次凭证）；完整覆盖 `loading-preview` / `ready` / `refreshing` / `submitting` / `preview-changed` / `already-completed` / `already-abandoned` / `session-not-found` / `generation-changed` / `generation-unavailable` / `preview-failed` / `submit-failed` / `committed-verifying` / `committed-reload-failed` / `committed-gen-unavailable` / `committed-restored` 状态机；默认聚焦安全「取消/关闭」、`busy` 防关闭、同事件循环双击与 `focus + click` 同步 ref 拦截、`preview-changed` 自动只读刷新重核不自动再提交、在途提交不因卸载中止并保持 `trackAppWrite` 覆盖、写后双阶段代次核对（`committed-reload-failed` 提示「本轮已放弃，但当前状态暂时无法重新读取。」仅提供只读「重新核对状态」零重复写入，`committed-restored` 保持最高终态优先级）。
  2. **共享未完成轮次管理抽屉与双入口接入（`src/components/UnfinishedSessionsSheet.tsx`、`UnfinishedSessionsSheet.module.css`、`src/pages/SpellingPage.tsx`、`src/pages/ConsolidationPage.tsx`）**：在 `SpellingPage` 与 `ConsolidationPage` 增加常驻可达的「管理未完成练习」入口（无当前词本、每日目标为 0、额度耗尽、无候选词、词典不可用或主候选读取失败时仍独立可达，管理读取失败不阻塞主入口）；按需只读调用 `listUnfinishedSpellingSessions` / `listUnfinishedConsolidationSessions`，覆盖当前本、非当前本（显式切换词本后重读再决定续练，绝不自动切本）、已删除词本（不提供无效续练、不建替代本）、往日、额度耗尽、无有效待办、`allWordbooks` 与无 `spelling` 字段旧轮次、`awaiting-continuation` 及重复待办；严格区分真实评分数 `scoredCount` / 唯一词数 / 剩余队列 / 当前有效待办，绝不用 `position` 或 `snapshotCount - remainingCount` 冒充真实评分数；大量轮次采用前端每批 20 条内存分批展示零静默截断，支持有界合并前台刷新且开关严格零写入。
  3. **练习页放弃入口与 CE-44 原地联动（`src/pages/SpellingPresentation.tsx`、`SpellingRoundPage.tsx`、`ConsolidationRoundPage.tsx`、`StudyPractice.module.css`）**：正常答题态在「已答」/「词表」`ResponsivePanel` 底部提供低干扰「放弃此轮练习」，暂停/受阻/额度耗尽/无有效待办/已删本活跃态在对应状态卡内提供放弃入口，普通「退出」继续保留断点，已完成/已放弃态隐藏放弃入口；打开及取消确认完整保留拼写输入草稿、提示、`operationId`、巩固翻面状态与断点，暂停计时不抢移动端焦点；存在在途评分/提示/续练写事务时同步阻断并发放弃；确认放弃后停止语音播放、清理失效反馈并转入已放弃只读页；从拼写已答词表嵌套 `WordDetail` → `SpellingResetSheet` 原地放弃当前活跃轮次时即时通知背景 `SpellingRoundPage` 收敛至已放弃只读态（CE-44）。
  4. **8C-1 拼写重置受阻原地联动（`src/components/SpellingResetSheet.tsx`、`SpellingResetSheet.module.css`、`WordDetailPage.tsx`、`WordbookDetailPage.tsx`）**：受阻活跃拼写轮次逐条提供独立「放弃此轮」入口（绝不批量放弃、绝不自动重置）；原地经 `AbandonSessionSheet` 确认放弃并核实后同步作废旧重置预览凭证并重调 `previewSpellingReset`；多轮次阻断须逐个放弃，最后一个阻断解除后仍须用户再次明确确认重置，取消重置保留已完成的放弃且不删除 `spellingCards`；放弃后重置预览重读失败仅提供只读「重新核对状态」零重复放弃、零自动重置。
  5. **已放弃轮次历史与错词重练（`SpellingRoundPage.tsx`、`ConsolidationRoundPage.tsx`）**：已放弃拼写页展示「本轮拼写已放弃」、真实评分数/错词数/正确率/有效用时、只读「查看已答单词」「查看本轮错词」（绝不泄露错误输入）、无庆祝提示及复用的 8B「重练本轮错词」（`selection: 'manual'`、无 `limit` 截断、切本/删本/部分排除/听写切换/同 `requestId` 失败重试，原轮次永久保持已放弃）；已放弃巩固页展示「本轮巩固已放弃」、真实评分次数/不同词数/四档分布/有效用时与已练习词表（彻底消除待办/重复标签、不调用 `startNewConsolidationRound`）；零评分放弃呈现简洁空态且不伪造 `0%`。
  6. **自动化验证与截图**：新增 3 套确定性 Vitest 界面/并发/全流程回归（`session-abandon-management.test.tsx` 5 项、`session-abandon-concurrency.test.tsx` 5 项、`session-abandon-flows.test.tsx` 7 项，合计 +17 项覆盖 **CE-1 至 CE-45** 与 13 表/代次逐值核对），专项连续 3 次 **17/17 × 3**；默认并行**连续 3 次全量 `npm test` 全部 75 文件 615/615 通过（0 失败、0 跳过；首跑记录到 2 次既有未改动测试并行抖动 `independent-data-export-review-fixes.test.tsx:153` 与 8D 既有清单项 `wordbook-review-fixes.test.tsx:389`，未修改既有测试与超时）**；`npm run build`（4 套 tsconfig + Vite + SW precache 13 项）通过；`npm run test:e2e`（WebKit + Edge 全量词典）**6/6 通过**；Chromium + WebKit 双端 14 套生产 PWA 回归合计 **182 通过、0 失败、12 项历史构建归档跳过**（新增 `e2e/session-abandon-ui.spec.ts` **8/8**、`spelling-ui.spec.ts` **40/40**、`consolidation-ui.spec.ts` **14/14**、`spelling-state-reset.spec.ts` **8/8**、`study-readonly-interfaces.spec.ts` **6/6**、`word-note-conflict.spec.ts` **6/6**、`study-experience-refinement.spec.ts` **8/8**、`phase5-ui.spec.ts` `UI-P1-1` **8/8**、`wordbook-refinement.spec.ts` **16/16**、`search-word-detail-refinement.spec.ts` **10/10**、`home-plan-refinement.spec.ts` **10/10**、`v4-migration-7906c4a.spec.ts`（`WORDFLOW_7906C4A_DIST`）**8/8 零跳过**、`pwa-audit.spec.ts` **18/18**、`backup.spec.ts` **22 通过 / 12 跳过**）；新增 27 张 5 视口与深色模式生产截图（`docs/screenshots/session-abandon-ui/`，0 报错、0 横向溢出、取消默认聚焦与 `>=44px` 触控校验通过）；保留 8D 全部历史技术债清单不变，详见 [docs/phase5-ui.md](docs/phase5-ui.md)。
- **PR #28（阶段五第八批 C-2a）正式合并状态**：PR #28 已正式合并至 `main`（`15b14a453059d24d1cd7cf17324e4ecfce9824ec`，main CI `51804030339` 成功，Pages `51804030368` build 与 deploy 均成功）。
- **PR #28（阶段五第八批 C-2a）首轮最小定向修复（分支 `ag/session-abandon-core`，待修复基线 `bc48bc192860c34b10569dc2546f16540def6edd`，远端初审 CI `51726458925`，main 基线 `7906c4a2a52aa999f874408f689e6783df640832`）**：按项目经理 Request Changes 裁决仅在允许范围内修复 P1-1、P2-1、P2-2、P2-3、P3-1 与 P3-2 测试/文档补全，未改动数据库 v4 Schema、`src/db/database.ts` 迁移实现、Service Worker 与切换协议、GitHub Actions workflow、FSRS-6、评分规则、每日计划、8A 笔记锁、8B/8C-1/独立导出契约、全局页面/主题或项目依赖。
  1. **P1-1（NB-21，确认凭证显式绑定持久代次）**：`src/services/session-abandon.ts` 中 `hashSpellingAbandonConfirmation` 与 `hashConsolidationAbandonConfirmation` 均显式纳入持久 `generation`（预览取只读事务实际读取的代次，写事务取经 `runDataWrite` 核实后的代次），保留 `generation` 必填与 `generation-changed` / `generation-unavailable` 最高优先级；同结构备份恢复至新代次后，旧 `confirmation + 旧代次` 报 `generation-changed`，旧 `confirmation + 新代次` 报 `preview-changed`，均严格零写入；同代次无关变更不误失效。
  2. **P2-1（NB-13，时间回拨防护与 Backup v5 时间戳校验双端同步）**：写服务新增 `resolveAbandonTimestamp` 取 `max(clock(), saved.startedAt, saved.updatedAt, 本轮已提交评分/巩固最大时间戳)` 并校验时钟返回值与已有时间戳均合法（`NaN`/`Infinity`/非 `Date` 拒写报 `invalid-input`）；`src/services/backup-format.ts` 同步为拼写与巩固放弃终态补齐 `abandonedAt === updatedAt && abandonedAt >= startedAt` 校验（不向历史 v1–v4 追加额外限制）；新增 `BK-9j`/`BK-9k`（FIX-2a）、`abandonedAt === updatedAt === startedAt`（FIX-2b）及回拨全链路 Backup v5 往返测试（FIX-2c–2h）。
  3. **P2-2（NB-25，待办有效资格事务内绑定）**：抽取 `readSpellingEligibility` 与 `readConsolidationEligibility` 供列表、预览与写事务复用，将 `wordbookMembers`/`spellingCards` 纳入拼写写事务、将 `wordbookMembers`/`recallCards` 纳入巩固写事务，在同一事务内按有序目标绑定实际成员资格（`wordbook` 核来源本、`allWordbooks` 核任一现存词本）、巩固 `recallCard.firstLearnedAt === snapshot.firstLearnedAt` 匹配及 `daily` 拼写剩余有效目标的持久化 `SpellingCard` 状态；明确排除 `activeWordbookId`、自然时钟推进、自然跨学习日、无关词条/词本/评分及 `dailyPlans` 目标变动，新增 FIX-3a–3j 与 `daily` 拼写边界验证。
  4. **P2-3（NB-27，统一 `allWordbooks` 轮次可练判断）**：`previewAbandonSession` 与 `abandonSpellingSession` 通过 `readLiveBooksForSpellingSession` 对 `allWordbooks` 加载全部现存词本，与 `listUnfinishedSpellingSessions` 及 `getSpellingSession` 保持语义一致（来源词本已删仍 `book-deleted`，全移出时管理接口保持持久活跃 + `no-pending-words` 零写入不自动完成），新增 FIX-4a–4h 交叉对比（含无 `spelling` 字段历史轮次）。
  5. **P3-1（文档与异步错误契约统一）**：三个只读公共函数（`listUnfinishedSpellingSessions`、`listUnfinishedConsolidationSessions`、`previewAbandonSession`）改为 `async function`，非法参数一律返回 rejected Promise（`.catch()` 与 `Promise.all` 可可靠捕获）；同步修正 `INTERFACES.md` 反映 `expectedGeneration?` 与写接口 `generation` 必填，新增 FIX-5a–5e。
  6. **P3-2（多批迁移永久回归与初审 CI 透明记录）**：`src/db/database.test.ts` 新增 2,001 条单主键（`customWords`）+ 4,001 条复合主键（`wordbookMembers`）真实跨批次迁移逐键逐值校验、重开校验及第 2 批次拷贝失败整笔回滚与重试恢复测试。如实补记 PR #28 初审远端 CI `51726458925` 实际执行为 `pwa-browser` **139 通过、13 跳过**（其中 **4 项**为远端 workflow 未配置 `WORDFLOW_7906C4A_DIST` 导致的 `v4-migration-7906c4a.spec.ts` 跳过；本地开发双端 **8/8 通过**、Carbon 独立审查双端 **8/8 通过**；其余 **9 项**历史构建跳过为 `backup.spec.ts` 6 项 + `pwa-worker-restart.spec.ts` 2 项 + `phase4-integration.spec.ts` 1 项）。
  7. **本轮验证结果**：新增定向回归 3 文件连续 3 次 **100/100 通过**（`1.80s` / `1.71s` / `1.69s`），4 套核心联合 **101/101 通过**；默认并行**连续 3 次全量 `npm test` 全部 72 文件 598/598 通过（`13.55s` / `13.88s` / `13.91s`，0 失败、0 跳过）**；`npm run build` 通过；Chromium + WebKit 双端生产 PWA 回归合计 **84 通过、0 失败、12 项历史归档跳过**（`v4-migration-7906c4a.spec.ts` **8/8 零跳过**、`backup.spec.ts` **22 通过 / 12 跳过**、`spelling-state-reset.spec.ts` **8/8**、`study-readonly-interfaces.spec.ts` **6/6**、`independent-data-export.spec.ts` **10/10**、`consolidation-ui.spec.ts` **14/14**、`spelling-ui.spec.ts` 定向 **16/16**）。
- **阶段五第八批 C-2a：未完成拼写与今日巩固轮次管理——数据基础设施与核心业务服务（分支 `ag/session-abandon-core`，main 基线 `7906c4a2a52aa999f874408f689e6783df640832`，PR #27 已合并，main CI `51618468440` 与 Pages `51618468448` 均成功）**：按项目经理与用户批准的方案 C-1 交付数据库结构 v4、完整备份格式 v5、拼写与巩固轮次不可逆 `abandoned` 终态、未完成轮次只读查询与原子放弃公共服务、关联消费者适配、CE-38 最小只读兜底及真实 `7906c4a` 跨构建 PWA 升级隔离验证；严格遵守 8C-2a 工程边界，未提前开发 8C-2b 正式管理入口与危险确认弹层，未修改 FSRS-6 算法、背诵轮次语义、拼写/巩固评分规则、每日计划统计口径、8A 笔记乐观锁、8C-1 重置保护、全局主题/导航或运行时依赖，前端零 Dexie 直接导入。
  1. **数据库 v4 迁移与旧存储封闭（`src/db/version.ts`、`src/db/database.ts`、`src/db/instance.ts`、`src/services/initialize-data.ts`）**：Dexie 结构版本 `v3 → v4`（原生 IndexedDB 版本 `30 → 40`），当前业务物理表切换至 `user4_*`、持久代次表切换至 `runtimeState4`，继续保持 13 张用户逻辑表与全部既有索引；同一升级事务内按 `2,000` 条分批复制 `user3_* → user4_*` 并逐表校验源/复制/目标行数与非零 `generation` 保真（不递增代次），随即封闭 `user3_*` 与 `runtimeState3` 的业务主键写入（内联主键写抛出 `DataError`），保留本地词典与导入状态及历史 v1/v2 隔离存储；支持全新安装直建 v4 及真实 v1/v2/v3 → v4 收敛至相同有效 Schema；检测到未知更高版本（`> 40`）或非法物理结构时安全拒绝且不自动清库；通过 `src/db/database.test.ts`（13 项，覆盖 **DB-1 至 DB-16** 含模拟 `QuotaExceededError` / 复制阶段 / 封闭阶段回滚及重试成功）。
  2. **完整备份格式 v5 与 v1–v4 兼容（`src/services/backup-format.ts`）**：固定旧版 v4 契约 `v4BackupVersion = { formatVersion: 4, databaseVersion: 3 }`，升级当前导出与验证为 `formatVersion: 5`、`databaseVersion: 4`，明确建立 `v1 → v2 → v3 → v4 → v5` 迁移链；严禁 v1–v4 文件借用 v5 放弃字段绕过旧格式校验；v5 严格校验已放弃拼写（仅 `mode === 'spelling'`、`status === 'abandoned'`、`completedAt === null`、`abandonedAt === updatedAt >= startedAt`、`position < queue.length`、存在 `spelling` 时 `hintsUsed` 为空数组且无 `spelling` 保持省略）与已放弃巩固（`completedAt === null`、`abandonedAt === updatedAt >= startedAt`、`pending.length > 0`、`continuedWordId === null`、`completedAt` 与 `abandonedAt` 严格互斥）全量跨表不变量；保留 13 张用户逻辑表、保护快照原子恢复及 8C-1 无拼写卡有历史兼容；通过 `src/services/backup.test.ts`（68 项，覆盖 **BK-1 至 BK-18**）。
  3. **统一终态判定、新增公共服务与并发快照保护（`src/lib/session-state.ts`、`src/types/index.ts`、`src/types/consolidation.ts`、`src/types/session-abandon.ts`、`src/services/session-abandon.ts`）**：统一活跃/自然完成/已放弃判定；新增 `listUnfinishedSpellingSessions`、`listUnfinishedConsolidationSessions`、`previewAbandonSession`、`abandonSpellingSession`、`abandonConsolidationSession`、`createSessionAbandonService` 与 `SessionAbandonError`；未完成查询基于真实持久化状态（索引 `[mode+scope+status]`、`[sessionId+reviewedAt]`、`[sessionId+position]`）覆盖当前本、非当前本、已删本、跨学习日、额度耗尽、临时移出成员及 `awaiting-continuation`/`no-pending-words`，零写入且绝不以 `position` 冒充真实评分数、绝不暴露用户原始拼写输入 `submission.answer`；确认快照 `confirmation` 采用 64 位无歧义结构化哈希覆盖 `sessionId`/`kind`、来源词本身份/存在/名称、完整有序 `queue` 或 `snapshot`/`pending`/`repeating` 目标集合、游标、提示/继续状态、用时及真实评分明细（排除 `activeWordbookId`、时钟/`currentStudyDate` 与无关表）；原子放弃包裹在 `trackAppWrite` + `runDataWrite` 单事务内按优先级核验参数 → 代次 → 存在/类型 → 自然完成 → 已放弃（返回 `SessionAbandonError('already-abandoned')` 零写入且保留首次 `abandonedAt`）→ 快照变化，正常放弃仅更新目标轮次单条记录（13 表逐值隔离，其余 12 表及 `runtimeState4.generation` 严格零变化）。
  4. **既有消费者适配与 CE-38 最小只读兜底（`spelling-sessions.ts`、`consolidation-sessions.ts`、`consolidation-candidates.ts`、`spelling-reset.ts`、`consolidation-ui.ts`、`SpellingRoundPage.tsx`、`ConsolidationRoundPage.tsx`）**：已放弃轮次从可续练列表排除，拒绝继续评分、获取提示、普通退出复活与 `startNewConsolidationRound`（`ConsolidationError('round-abandoned')`）；旧 `requestId` 同参重放返回 `state: 'abandoned'` 不重建、异参仍抛 `request-conflict`、新 `requestId` 可正常建新轮次；已合法提交 `operationId` 同参保留幂等重放零写入（异参仍抛 `stale-operation`），未提交 `operationId` 一律拒绝；已放弃拼写与巩固轮次的历史评分/错词/词表保持只读可读且不伪造自然完成，巩固历史词表不再标记待办/重复/当前词；8C-1 拼写重置改用 `isSpellingSessionActive` 精确解除已放弃轮次阻断并保留其余活跃轮次阻断；`SpellingRoundPage` 与 `ConsolidationRoundPage` 仅提供最小安全只读「本轮拼写已放弃 / 本轮巩固已放弃」卡片以防止恢复含已放弃轮次的 v5 备份后页面崩溃或恢复作答（CE-38），不提前添加 8C-2b 管理入口或确认弹层。
  5. **真实 `7906c4a` 跨构建 PWA 迁移与旧版隔离（`e2e/pwa-server.ts`、`e2e/v4-migration-7906c4a.spec.ts`、`playwright.pwa.config.ts`）**：基于隔离构建的真实 `7906c4a`（Dexie v3 / 原生 30）生产产物（`WORDFLOW_7906C4A_DIST`），复用 `WORDFLOW_DATA_CUTOVER`（`sealedVersion: 4`）与旧存储封闭协议，在 Chromium 与 WebKit 双端完整验证 **PWA-1 至 PWA-12**（**8/8 全通过，0 跳过**），实证覆盖：双页等待不触发 `request:40`、在途 v3 写事务完整落盘不丢失、刷新/重开保持等待、旧导航与旧壳离线回退被拦截、退出后自动原子迁移并保留 13 表/非零代次/词典、迁移后主动放弃轮次且真实 `7906c4a` 绕过 SW 尝试访问/复活评分/恢复均被阻断且零平行数据集、SW 通信故障安全暂停、许可授予后迁移发生 `QuotaExceededError` 完整回滚至 v30 且重载无死锁恢复、升级后离线冷启动及无旧客户端单页直升导出 v5 备份。
  6. **自动化验证与性能实测**：保留原全部 556 项并新增 33 项确定性回归（`database.test.ts` +5、`backup.test.ts` +17、`session-abandon.test.ts` +10 覆盖 CE-1..CE-37/13 表/性能、`session-abandon-readonly.test.tsx` +1 覆盖 CE-38），**默认并行连续 3 次全量 `npm test` 全部通过（均 72 文件 589/589 通过，耗时 16.57s / 16.21s / 16.32s，0 失败、0 跳过）**；`npm run build`（4 套 tsconfig + Vite + SW precache 13 项）通过；`npm run test:e2e`（WebKit + Edge 全量词典）**6/6 通过**；Chromium + WebKit 双端 10 套核心生产 PWA 回归合计 **148 通过、0 失败、12 项历史归档跳过**（`v4-migration-7906c4a.spec.ts` **8/8 零跳过**、`backup.spec.ts` **22/12 跳过**、`pwa.spec.ts` **12/12**、`pwa-audit.spec.ts` **18/18**、`spelling-ui.spec.ts` **40/40**、`consolidation-ui.spec.ts` **14/14**、`spelling-state-reset.spec.ts` **8/8**、`study-readonly-interfaces.spec.ts` **6/6**、`independent-data-export.spec.ts` **10/10**、`settings-data-management-refinement.spec.ts` **10/10**），另补跑 `playwright.pwa.config.ts` 其余全部 13 套 Chromium 回归 **69 通过、0 失败、3 项历史归档跳过**。性能实测（Windows / Node v24.16.0 + fake-indexeddb，10,000 词成员 + 10,000 条混合历史评分 + 100/500/1,000 混合轮次与多本共享目标，单跑 ~ 并发负载区间）：`v3→v4` 升级 `343.2–895.1 ms`，1,000 轮次未完成查询拼写 `1.0–3.9 ms` / 巩固 `6.7–19.6 ms`，500 轮次双查 `5.1–18.3 ms`，100 轮次双查 `2.8–8.7 ms`，放弃预览 `0.3–0.8 ms`，原子放弃 `0.4–0.8 ms`，Backup v5 导出 `126.6–306.4 ms` / 校验 `73.0–184.7 ms` / 原子恢复 `200.3–499.1 ms`（零截断，13 表完整保留；不替代真机 iPhone/iPad Safari 内存与磁盘实测）。
  7. **升级风险与 8C-2b 交接**：v3→v4 升级事务期间需保持约双倍用户数据量临时存储空间（不含词典，词典原地不动）直至旧 `user3_*` 清空提交；采用 `2,000` 条分批复制降低 JS 内存峰值，发生 `QuotaExceededError` 时整笔原子回滚保原 v30 完整且 `WordFlowSchemaCutover` 无死锁，清理空间后重载即可恢复；已将完整 8C-2b 正式管理入口与危险确认弹层交接清单登记至 [docs/phase5-ui.md](docs/phase5-ui.md)。
- **PR #27（阶段五第八批 C-1）第二轮最小定向修复（分支 `ag/spelling-state-reset`，待修复基线 `d5631971e42e08d031d00ffa08fb1255cca8f481`，远端 CI `51600612178`，main 基线 `7822f7f7e23a4dc031e65d4823be3c25fdf66a17`）**：第一轮全部 6 项缺陷及 NB-9 同步加固均已独立复验关闭；本轮严格限定前端界面状态层，仅修复复验新增的 2 项实证 P2 缺陷，未修改任何核心服务、公共类型与契约、FSRS-6、Dexie v3 及 13 张用户逻辑表、备份 v4、持久代次机制、8A 笔记锁、8B 只读服务或第七批独立导出。① **NEW-P2-1（NB-16，词条详情历史分页在途执行重置导致加载更多永久 busy）**：`src/pages/WordDetailPage.tsx` 抽取统一辅助函数 `resetHistoryPaginationState` / `advanceHistorySeq` 并补充按类型分页序号 `historyMoreSeqRef`，在全部递增 `historySeqRef` 的路径（`loadHistory` 含静默刷新、词条访问变化、重置后历史核对与手动 `handleRecheckSpellingAfterReset`）同步复位 `historyMoreLocksRef`、`historyLoadingMore`、`historyMoreError` 与 `latestCardPageRef`，彻底消除旧分页因 `seq` 不匹配跳过 `finally` 导致的永久 `disabled`/`aria-busy`；同时保证旧分页迟到 `resolve`/`reject`/`finally` 绝不覆盖新拼写卡、绝不写入旧记录或注入旧错误、绝不提前释放新分页锁，双侧（背诵+拼写）并发分页与 61+ 条完整翻页零重复零遗漏。② **NEW-P2-2（NB-18，词本批量重置后 `verifying` 期间改变查询导致重置按钮永久禁用）**：`src/pages/WordbookDetailPage.tsx` 新增 `spellingResetVerifySeqRef` 与只读 `runPostCommitVerifyForQuery`，当 `spellingResetPostCommit` 处于 `verifying` 期间用户在同词本修改搜索/清空搜索/筛选/排序/升降序或连续切查询（含 `A→B→A`）时，将代次 + 统计 + 词表核对责任安全转交给最新查询而非无条件清空 `verifying` 提前开放写入口；同代次最新查询核对完成后恢复合法重置入口且绝不弹旧成功 Toast，期间遇 `generation-changed` 仍保持最高终态优先级，遇 `generation-unavailable` 或普通读失败进入明确只读「重新核对状态」入口且普通切查询绝不清除 `generation-unavailable`，切本返回同样干净收敛。③ **验证**：在 `src/pages/__tests__/spelling-reset-review-fixes.test.tsx` 新增 4 组确定性测试（覆盖 NB-16a–g 与 NB-18a–i，13 表零额外写入与二次合法重置逐表核验）；UI 修复文件连续 3 次 **11/11**、本批 4 文件联合 **31/31**、默认并行**连续 3 次全量 `npm test` 全部 70 文件 556/556 通过（0 失败、0 跳过）**，`npm run build` 通过；Chromium + WebKit 双端生产 PWA 回归合计 **54/54 通过（0 失败、0 跳过）**：`spelling-state-reset.spec.ts` **8/8**、`study-readonly-interfaces.spec.ts` **6/6**、`word-note-conflict.spec.ts` **6/6**、`wordbook-refinement.spec.ts` **16/16**、`search-word-detail-refinement.spec.ts` **10/10**、`spelling-ui.spec.ts` 定向 **8/8**。
- **PR #27（阶段五第八批 C-1）首次独立审查定向修复（分支 `ag/spelling-state-reset`，审查前 HEAD `2ac09f7339d9501d35720e3d41aa4a24c2227ab6`，CI `51583503945`，main 基线 `7822f7f7e23a4dc031e65d4823be3c25fdf66a17`）**：严格按项目经理 Request Changes 裁决定向修复全部 6 项缺陷（1 项 P0、1 项 P1、2 项 P2、2 项 P3）与 1 项防御性加固（NB-9），未改动 FSRS-6、Dexie v3（原生版本 30）、13 张用户逻辑表与索引、备份格式 v4 与校验规则、`runDataWrite` 与持久代次、既有 `operationId` 与队列结构、8A 笔记锁、8B 四个核心只读服务、第七批独立导出或项目依赖，未提前实施 8C-2/8D/主题设计。① **P0-1（NB-1：活跃轮次未推进的持久待答位置保守阻断）**：`src/services/spelling-reset.ts` 移除对当前成员关系的临时过滤，改为只要 `session.mode === 'spelling' && session.status === 'active'`、起始词本仍真实存在且目标可重置 `WordId` 仍在持久化 `queue.slice(Math.max(0, session.position))` 中即阻断重置（预览与写事务双重实施，混合批量整批原子拒绝，零写入）；新增 `removedFromSessionWordbookIds` 并在 `SpellingResetSheet.tsx` 中准确说明「即使单词已经移出原词本，也需要先处理该轮次，才能安全重置拼写状态」与「来源词本：…」，避免误导成员归属；已完成轮次、已删原词本及持久游标推进越过目标的轮次正常放行，验证受阻期间与推进重置后 Backup v4 均保持合法。② **P1-1（NB-5：提交后全量恢复双阶段代次核实与五态隔离）**：`WordDetailPage.tsx` 与 `WordbookDetailPage.tsx`（含嵌入 `MemberDetail` `onSpellingReset`）新增 `readVerifiedWordHistory` 与 `readVerifiedWordbookAfterReset`，在写事务提交后、任何成功 Toast/父视图联动/React 状态更新前后均核实持久 `getDataGeneration()`；严格区分 A（写前恢复）、B（写后恢复终态最高优先级：`数据已恢复，刚才提交的重置可能已被恢复覆盖。请重新打开页面并核对当前数据。`，绝不弹出成功 Toast 或将 `G+1` 数据写入 `G` 页，且不可被迟到回调/聚焦覆盖）、C（写后 `generation-unavailable` 只读重核不误报恢复）、D（写后普通读失败保留已提交语义与只读重核）与 E（同代次确认成功，支持如实呈现同代次他页新练卡片且不重复删除）。③ **P2-1（NB-6：词条详情 `A→B→A` 迟到重读隔离）**：`WordDetailPage.tsx` 将 `loadHistory`、`handleLoadMoreHistory`、重置后重读及 `handleRecheckSpellingAfterReset` 统一纳入 `wordVisitSeqRef` + `historySeqRef` + `spellingResetOpSeqRef` 隔离，切词时同步清理旧 `activeOpSeq`/`busyRef`，同词刷新保留用户已展开的拼写 FSRS 面板，零干扰 8A 笔记草稿与 8B 归属尾随补读。④ **P2-2（NB-7：批量重置跨本与变查询迟到污染隔离）**：`WordbookDetailPage.tsx` 绑定 `sourceBookId`、`query`、`bookVisitSeq`、`queryVisitSeq`、`opSeq` 与 `generation`，切本时同步退出选择态并重置新访问的 `activeOpSeq`/`busyRef`，彻底隔离迟到 `showToast`、`clearSelection`、`setSelectMode`、错误清理、列表更新与锁释放。⑤ **P3-1**：`previewSpellingReset` 与 `resetSpellingState` 统一限定 `source.kind === 'word'` 去重规范化后 `wordIds.length === 1`，非法输入统一抛 `SpellingResetError('invalid-input')`。⑥ **P3-2**：预览 `expectedGeneration` 与重置 `generation` 统一校验非负安全整数，非法值（`-1`/`NaN`/`Infinity`/小数/超安全整数/字符串/`null`）统一抛 `SpellingResetError('invalid-input')`，绝不误报 `generation-changed`，保留 `0`/正整数/省略/真实旧代次/缺失代次语义。⑦ **NB-9（同步防御性加固）**：两页在预览/重读首个 `await` 前同步置位 `spellingResetPreviewLoadingRef` 并清空 `spellingResetPreviewRef`，于 `handleConfirmSpellingReset` 入口同步拦截预览在途、重读失败、代次异常、已恢复、写事务在途及等待重核状态，同事件循环内重读 + 点击旧确认严格 0 次调用 `resetSpellingState`。⑧ **NB-14 规模实测与验证**：不重构核心查询架构；补充实测 Windows / Node + fake-indexeddb 下 `50,000` 条历史 `spellingReviews` 单目标预览 `3.7 ms` / 100 词批量预览 `358.3 ms` / 重置 `333.3 ms`，`100,000` 条历史 `spellingReviews` 单目标预览 `2.5 ms` / 100 词批量预览 `688.0 ms` / 重置 `674.7 ms`（零超时、零截断、历史流水 100% 保留），真机内存与延迟评估登记至后续真机验收；新增 `src/services/spelling-reset-review-fixes.test.ts`（6 项）与 `src/pages/__tests__/spelling-reset-review-fixes.test.tsx`（7 项），新增修复测试连续 3 次 **13/13**、本批联合 4 文件 **27/27**、默认并行**连续 3 次全量 `npm test` 全部 70 文件 552/552 通过**，`npm run build` 通过；Chromium + WebKit 双端生产 PWA 回归合计 **126 通过、0 失败、12 项历史归档跳过**（`spelling-state-reset.spec.ts` 含新增 NB-1 实景用例 **8/8**、`study-readonly-interfaces.spec.ts` **6/6**、`word-note-conflict.spec.ts` **6/6**、`independent-data-export.spec.ts` **10/10**、`spelling-ui.spec.ts` + `wordbook-refinement.spec.ts` + `search-word-detail-refinement.spec.ts` + `backup.spec.ts` **88 通过 / 12 历史归档跳过**、`phase5-ui.spec.ts` `UI-P1-1` **8/8**）；更新受阻截图并补充已移出成员阻断亮暗截图（共 25 张，0 溢出、0 报错）。
- **阶段五第八批 C-1：拼写学习状态重置与安全交互（分支 `ag/spelling-state-reset`，main 基线 `7822f7f7e23a4dc031e65d4823be3c25fdf66a17`，PR #26 已合并且 `SPELLING-P3-1` 已通过独立复验正式关闭，main CI `51315641588` 与 Pages `51315641515` 均成功）**：在既有架构内完成全局 `WordId` 维度拼写学习状态重置的只读预览服务、原子写服务、共享安全确认弹层及单词本批量/词条详情双入口接入；严格遵守本批工程边界，未修改 FSRS-6、Dexie v3（原生版本 30）、13 张用户逻辑表及索引、备份格式 v4 与恢复事务、`runDataWrite` 与持久代次机制、8A 笔记乐观锁、8B 四个只读服务、第七批独立导出或项目依赖，前端零 Dexie 直接导入，未提前实施 8C-2（放弃/删除轮次）、8D 或主题设计。① **核心服务与公共契约（`src/types/spelling.ts`、`src/services/spelling-reset.ts`、`INTERFACES.md`）**：新增 `previewSpellingReset`、`resetSpellingState`、`createSpellingResetService` 与 `SpellingResetError`；只读预览采用单一只读事务零写入，精确计算选择数、可重置卡数、无卡数、缺失成员、真实受影响与共享词本、阻断活跃拼写轮次、持久代次及 64 位结构化快照摘要 `confirmation`（覆盖目标 `SpellingCard` 全字段、目标词 `spellingReviews` 计数防同毫秒重置再练 ABA 竞态、成员归属及活跃轮次上下文，排除 `activeWordbookId`/时钟/无关词避免过度失效）；写服务接入 `trackAppWrite` 与 `runDataWrite`，在同一原子事务内依次校验持久代次（最高优先级）→ 来源词本 → 活跃拼写轮次阻断 → 快照一致性 → 有效目标，按 1,000 条分块仅删除明确目标 `spellingCards`，任何异常整笔回滚。② **活跃拼写轮次安全限制策略与 8C-2 衔接**：经核查 `learningSessions` 固定非空 `queue`、`operationId` 稳定性、手动队列有序子序列及备份 v4 严格校验，强行裁剪活跃拼写队列将破坏既有不变量与备份兼容性；本批对仍在现存词本活跃拼写轮次待答队列（`queue.slice(position)` 且成员有效）中的可重置词实施提交前明确提示与事务内阻断（`active-session-conflict`，零写入），引导用户先完成练习或留待 **8C-2 轮次管理**处理；已完成轮次、已删除词本的失效轮次及活跃轮次中已答且不再待答词条均正常允许重置。③ **界面接入与并发安全（`SpellingResetSheet.tsx`、`WordbookDetailPage.tsx`、`WordDetailPage.tsx`、`format.ts`）**：词表批量工具栏新增「重置拼写」（与「重置背诵」明确区分，保留已加载范围约束与 320px 响应式布局）；共用 `WordDetail` 拼写状态区新增「重置拼写状态」（覆盖查词、词本窄/宽屏双栏、背诵翻面弹层、拼写已答词表弹层及深链接，不扰动背景答题输入/提示/翻面/断点）；确认弹层持久挂载安全取消/关闭按钮并设为默认初始焦点，支持嵌套模态焦点隔离、同事件循环双击单次提交、`busy` 保护、冲突自动重读提示、离页在途写保护、`A→B→A` 迟到隔离、无广播恢复 `generation-changed` 最高优先级锁定、`generation-unavailable` 精准区分，以及「重置已提交但重读失败」与只读「重新核对状态」分离（绝不诱导重复重置）；重置后前台返回自动同步且不触碰 8A 笔记草稿。④ **验证、性能与 13 表核对**：新增 `src/services/spelling-reset.test.ts`（9 项）与 `src/pages/__tests__/spelling-state-reset.test.tsx`（5 项）完整覆盖 CE-1 至 CE-25、13 表逐值对比、Backup v4 往返、独立导出快照联动、8A/8B 回归及大批量性能（Windows / Node + fake-indexeddb 实测：`100 词` 预览 `10.8–18.5 ms` / 重置 `11.1–22.6 ms`，`1,000 词` 预览 `22.4–58.2 ms` / 重置 `30.3–67.7 ms`，`5,000 词` 预览 `77.5–190.0 ms` / 重置 `131.3–293.8 ms`，零截断）；默认并行**连续 3 次全量 `npm test` 全部通过（均 68 文件 539/539，0 失败、0 跳过）**，`npm run build` 通过，`npm run test:e2e` **6/6 通过**；Chromium + WebKit 双端生产 PWA 回归合计 **124 通过、0 失败、12 项历史构建归档按既有条件跳过**（`spelling-state-reset.spec.ts` **6/6**、`spelling-ui.spec.ts` **40/40**、`wordbook-refinement.spec.ts` **16/16**、`study-readonly-interfaces.spec.ts` **6/6**、`independent-data-export.spec.ts` **10/10**、`word-note-conflict.spec.ts` **6/6**、`search-word-detail-refinement.spec.ts` **10/10**、`backup.spec.ts` **22 通过 / 12 跳过**、`phase5-ui.spec.ts` `UI-P1-1` **8/8**）；23 张 5 视口与深色模式生产截图（`docs/screenshots/spelling-state-reset/`）0 报错、0 横向溢出、0 遮挡。
- **PR #26（阶段五第八批 B）正式合并状态**：PR #26 已合并至 `main`（`7822f7f7e23a4dc031e65d4823be3c25fdf66a17`，main CI `51315641588` 成功，Pages `51315641515` 成功），`SPELLING-P3-1` 已通过独立复验并正式关闭。

- **PR #26 首次独立审查定向修复（分支 `ag/study-readonly-interfaces`，修复前 HEAD `980500b2b46bd01e9b16a51bc0bd2940b902533c`，main 基线 `01d579d3b8a08ff867b954300189b14292ec7559`）**：严格按项目经理 Request Changes 裁决定向修复全部 7 项实证缺陷（P1-1、P1-2、P2-1、P2-2、P2-3、P3-1、P3-2）并同步收口 `SPELLING-P3-1`（待独立复验后正式关闭），未修改四个已通过审查的核心只读服务契约、共享 `useStudyRefresh`、FSRS-6、Dexie v3（原生版本 30）、13 张用户逻辑表与索引、备份格式 v4 与恢复事务、`runDataWrite` 与持久代次机制、8A 笔记事务乐观锁、第七批独立导出或项目依赖。① **P1-1（NB-1：错词重练首次启动在途后切本迟到回调污染）**：`SpellingRoundPage.tsx` 新增 `inFlightMistakeRetryRef`、`mistakeRetryPendingRef`、`mistakeRetryRunSeq` 与独立 `invalidateMistakeRetry()`（移除 React state updater 内副作用），对首次在途意图与失败后可重试意图统一绑定 `sessionId`/`wordbookId`/`studyDate`/`generation`/`prompt`/`wordIds`/`requestId`/`epoch`/`runSeq`；切本、删本、跨日、恢复或可重练集合变化时同步废弃原上下文，隔离迟到 `resolve`/`reject`/`finally`（不跳转、不显旧错与取消重试、不误释新锁），同上下文普通刷新保留原 `requestId` 幂等性。② **P1-2（NB-2：刷新期间旧重练按钮仍可提交）**：`SpellingRoundPage.tsx` 在 `read()` 首个 `await` 前同步置位 `readingRef`，在快照完成且进入总结/词表时于释放 `readingRef` 前同步递增 `reviewSequence` 并无缝衔接 `loadRoundReview`（消除主快照完成至错词查询发起间空窗）；`startMistakeRetry` 入口同步守卫与按钮禁用条件双层拦截主快照在途、错词查询在途、同事件循环 `focus + click`、并发交错刷新与读取失败，所有非法点击 `startSpellingSession` 调用严格为 0。③ **P2-1（NB-4）+ 收口 `SPELLING-P3-1`**：`SpellingRoundPage.tsx` 为 `view.state === 'completed'` 的 `refreshState` 补齐 `wordbookId: view.session.wordbookId`，确保延迟 `SettingsProvider` 首次水合期间切本/删本/跨日自动触发一次必要补刷并同步清除已失效重练资格与最后一题旧反馈（同本完成零冗余补刷、切回原词本不复活已清除反馈）。④ **P2-2（NB-5：所属词本在途去重吞掉真实刷新）**：`WordDetailPage.tsx` 移除 150ms 静默节流，改用微任务合并同 tick 同步连发前台事件 + `membershipPendingRefreshWordRef` 有界尾随补读，在途期间发生真实他页变更与 `focus` 时于当前请求 `finally` 自动执行一次补读收敛至最新数据，A→B→A 与卸载严格隔离且零触碰 8A 笔记草稿与 `expected` 快照。⑤ **P2-3（NB-7：离线词典统计卡加载与重复查询）**：`useDictionaryStatus.tsx` 同步维护 `localEntryCountRef` 实现 `v1→v2` 同版本并发去重（单次计数）；当返回 `stats.activeVersion !== targetVersion` 时允许最多 1 次有限自动补读，持续不一致退出加载并进入可重试错误态（绝不永久「正在统计…」或错标版本数），补充 `.catch` 异常处理与往返隔离。⑥ **P3-1（巩固已练习词表英文断行）**：`ConsolidationPage.module.css` 与 `ConsolidationRoundPage.tsx`/`ConsolidationSummary.tsx` 引入 `.practicedItemHead`/`.practicedWord`/`.practicedBadges` 允许双标签自然换行，确保 `abandon` 等常规英文单词单行完整可读，更新 320/390/820/1180/1440px 与深色截图并保留其余已通过截图。⑦ **P3-2（NB-10：巩固列表代次变化旧状态残留）**：`ConsolidationRoundPage.tsx` 与 `ConsolidationSummary.tsx` 精确区分 `generation-changed`（终态清除旧计数/详情按钮/旧列表与重试按钮并展示「重新打开首页」，迟到回调不可覆盖）、`generation-unavailable` 与普通读取失败（保留只读重试）。⑧ **验证**：新增 `src/pages/__tests__/study-readonly-review-fixes.test.tsx`（10 项覆盖 NB-1a–e / NB-2a–e / NB-4a–d / NB-5a–d / NB-7a–d / NB-10a–c）；3 次专项（3 文件 21/21）全通过，`TZ=UTC`（15/15）与 `TZ=Asia/Shanghai`（15/15）全通过，**默认并行连续 5 次全量 `npm test`（66 文件 525/525）全部通过（0 失败、0 抖动）**，`npm run build` 通过；双端生产 PWA（Chromium + WebKit 合计 **62/62 通过、0 失败、0 跳过**）：`study-readonly-interfaces.spec.ts` **6/6**（含新增 P3-1 单行高度与 P3-2 无广播恢复断言）、`study-experience-refinement.spec.ts` **8/8**、`word-note-conflict.spec.ts` **6/6**、`search-word-detail-refinement.spec.ts` **10/10**、`settings-data-management-refinement.spec.ts` **10/10**、`phase5-ui.spec.ts`（`UI-P1-1`）**8/8**、`spelling-ui.spec.ts` + `consolidation-ui.spec.ts` 直接回归 **14/14**。
- **阶段五第八批 B：核心只读接口补全与真实业务数据接入（分支 `ag/study-readonly-interfaces`，main 基线 `01d579d3b8a08ff867b954300189b14292ec7559`，PR #25 已合并，main CI `51260490882` 成功，Pages `51260490828` 成功）**：补全此前第四、第五、第六批登记的五项核心只读接口缺口并接入正式界面；严格遵守本批工程授权，未修改 Dexie v3（原生版本 30）、13 张用户逻辑表与索引、FSRS-6、评分算法、熟练标准、既有选词/调度/评分语义、完整备份 v4 与恢复事务、`runDataWrite` 与持久代次机制、已验收的 8A 笔记事务保护、独立导出业务规则或项目依赖，前端零 Dexie 直接导入，未提前实现拼写重置/放弃轮次或进入 8C/8D/主题设计。① **功能 A & B — 拼写轮次真实只读回顾与已答词表（`src/services/spelling-sessions.ts`、`src/pages/SpellingRoundPage.tsx`）**：新增 `getSpellingRoundReview(id, expectedGeneration?)`，在单一只读事务中利用 `[sessionId+reviewedAt]` 复合索引读取真实 `spellingReviews`（绝不依赖 `spellingCards` 最新状态、全局错词集合或 `queue.slice(0, position)`，绝不返回错误拼写输入 `submission.answer`，缺失词典/无法解析词条返回 `resolved: false, word: null` 不猜测拼写）；准确区分 `Again`（含显式空答案）、`Hard`（提示后拼对不计错词）、`Good`（无提示拼对不计错词）及同词多次 `Again` / 先错后对；拼写练习页新增顶部「已答」词表（`ResponsivePanel` 隔离背景快捷键、保留输入草稿/提示/`operationId`/断点/焦点、零已答空态、不泄露当前待答词与后续队列、支持打开 `WordDetail` Sheet）；拼写总结接入本轮错词数、查看本轮错词（零错误输入泄露）、零错词简洁完成态及「重练本轮错词」（复用现有 `startSpellingSession` + `selection: 'manual'`、不传 `limit` 防截断、绑定 `requestId`/`wordbookId`/`currentStudyDate`/`generation`、切本/删本保留历史禁启、部分移出/无法解析/缺释义明确排除说明且支持显式改用听写重练）。② **功能 C — 今日巩固真实已评分词表（`src/services/consolidation-sessions.ts`、`src/pages/ConsolidationRoundPage.tsx`、`src/pages/ConsolidationSummary.tsx`）**：新增 `getConsolidationRoundReview(id, expectedGeneration?)`，在单一只读事务中基于 `[sessionId+position]` 复合索引返回真实 `scoredCount`、`uniqueWordCount`、每词评分次数/最近评分/待办与重复双态；完善练习页「本轮巩固词表」新增「已练习」区域（保留同词多次合法重复评分、标注「已练过 · 仍需重复」、当前未翻面卡片隐藏释义防泄密）与总结页真实巩固词表展开及独立只读重试，严格隔离背诵/拼写卡片与流水。③ **功能 D — 按 `WordId` 查询所属单词本（`src/services/wordbooks.ts`、`src/pages/WordDetailPage.tsx`）**：新增 `listWordbooksForWord(wordId, expectedGeneration?)`，在单一只读事务中直接使用 `wordbookMembers.wordId` 索引精确查询全部真实所属词本（不遍历词本、不依赖学习卡、严格区分大小写 `WordId`、当前学习本优先稳定排序）；在共用 `WordDetail` 中新增「所属单词本」卡片（覆盖查词、词本窄/宽屏、背诵与拼写弹层、自定义词条与无卡词条），支持当前页加入刷新、前台返回去重合并刷新、A→B 迟到隔离与独立重试，且归属刷新完全不触碰 8A 笔记草稿、`expected` 快照与冲突保护。④ **功能 E — 离线词典本地真实词条数量（`src/services/dictionary-local-stats.ts`、`src/services/dictionary-init.ts`、`src/hooks/useDictionaryStatus.tsx`、`src/pages/SettingsPage.tsx`）**：新增 `getLocalDictionaryStats()`，在单一只读事务中使用 `[version+id]` 范围 `.count()` 精确统计当前 `activeVersion` 的本地真实词条数（不加载词条对象、绝不计入旧版/新版导入中残留、绝不硬编码 38,243、绝不套用远端新版 manifest、绝不触发下载导入）；在 `DictionaryProvider` 按 `activeVersion` 按需缓存并在设置「离线词典」接入，准确区分检查中、未激活、读取失败（附独立只读重试）、真实零条与数量未知，零拖慢学习首页首屏可用时间。⑤ **验证与性能**：同步 `INTERFACES.md`、`docs/phase5-ui.md`；保留原 504 项 Vitest 并新增 `src/services/study-readonly-interfaces.test.ts`（5 项含性能基准与 13 表/代次/词典存储零写入核验：`dict-38243+2000: 25.5ms`、`wordbooks-5x200: 0.4ms`、`spelling-review(+2k noise): 0.4ms`、`consolidation-review(+2k noise): 0.3ms`）与 `src/pages/__tests__/study-readonly-interfaces.test.tsx`（6 项覆盖 CE-1 至 CE-16）；**连续三次全量 `npm test` 全部通过（均 65 文件 515/515 通过）**，`npm run build`（4 套 tsconfig + Vite + SW precache 13 项）通过，`npm run test:e2e`（WebKit + Edge 全量词典）**6/6 通过**；双端生产 PWA（Chromium + WebKit 串行，合计 **84 通过 / 0 失败 / 0 跳过**）：新增 `e2e/study-readonly-interfaces.spec.ts` **6/6**、`study-experience-refinement.spec.ts` **8/8**、`search-word-detail-refinement.spec.ts` **10/10**、`word-note-conflict.spec.ts` **6/6**、`settings-data-management-refinement.spec.ts` **10/10**、`phase5-ui.spec.ts`（`UI-P1-1`）**8/8**、`wordbook-refinement.spec.ts`（详情与成员）**2/2**、`spelling-ui.spec.ts` + `consolidation-ui.spec.ts`（直接相关回归）**34/34**；23 张 5 视口及深色模式生产截图（`docs/screenshots/study-readonly-interfaces/`）0 报错、0 横向溢出。
- **阶段五第八批 A：核心接口补全与数据安全——个人笔记事务内并发保护（分支 `ag/note-transaction-conflict-protection`，main 基线 `87e472a5a45a2355a602778ee45d72dcbd201229`，PR #25 已独立审查通过并合并至 `01d579d3b8a08ff867b954300189b14292ec7559`，main CI `51260490882` 成功）**：`NOTE-P1-1` 已正式关闭。
- **PR #24 第二轮最小定向修复（分支 `ag/independent-data-export`，待修复基线 `a73902b9a9b598745aeb7d08f099f99b7a0a2469`，main 基线 `b6d81f33049f602a2914a90bace4b3fc786afdf5`）**：严格按复验裁决仅修复 NEW-P1-1、NEW-P1-2 与 NEW-P3-1，未修改 `src/services/export.ts`、`src/lib/export-format.ts`、`src/types/export.ts`、`e2e/statistics.spec.ts`、数据库表结构、FSRS-6、持久代次、完整备份或项目依赖，前端零 Dexie 导入且零数据写入，继续保留 `NOTE-P1-1`、`SPELLING-P3-1`、`PLAN-P3-1`、`IMPORT-P3-1` 与既有第八批接口缺口。① **NEW-P1-1（NB-1：生成结果迟于新快照复核返回）**：在 `WordbookExportSheet.tsx` 与 `LearningRecordsExportPanel.tsx` 新增 `latestPreviewRef`、`previewRevisionRef`、`optionsKeyRef` 与 `generatingContextRef` 绑定在途生成任务的快照签名、预览修订号与筛选上下文；`applyResolvedPreview` 同步检测并作废被新快照取代的在途生成（复用 `invalidateGenerated`，递增 `generateSeqRef` 且不依赖 `AbortController`；同快照普通复核不误伤在途任务）；同步加固「取消生成」按钮、预览失败及词本删除路径立即递增 `generateSeqRef` 并清理 `generatingContextRef`；`handleGenerate` 返回后写入前二次核验会话/词本/筛选/`generateSeqRef`/`previewRevisionRef`（且在途 `verifyForeground` 期间不重复调用 `loadPreview(true)` 防冲突），`catch`/`finally` 严格按序号隔离防旧请求污染新请求，同时完整保留「预览 A → 生成前变 B → 直接返回最新 B 并同步刷新预览」合法路径及 `navigator.share` 同步点击手势。② **NEW-P1-2（NB-5：部分导出授权撤销后迟到文件仍可交付）**：`WordbookExportSheet.tsx` 为每次部分导出勾选分配单调递增 `token`（`authTokenSeqRef`）并与 `generatingContextRef` 绑定；`applyResolvedPreview` 解除 `hadGenerated` 前提，缺失集合变更或全量恢复时同步作废在途部分生成任务，`handleGenerate` 展示前同步复核 `token`、`wordbookId`、`unresolvedSignature` 与 `generateSeqRef`，彻底阻断同数量换词、A→B→A、取消重勾、关闭重开、切本与切格式场景下旧任务复活，重新授权后可正常生成。③ **NEW-P3-1（并行测试异步等待不足）**：修复 `independent-data-export-review-fixes.test.tsx` L234 及同类预览刷新断言改为显式 `waitFor` 等待最新真实预览内容，不增任意 sleep、不改超时或并行度。④ **验证**：新增 NB-1a–e 与 NB-5a–e 确定性回归测试（4 项，全量 61 文件 488 项 Vitest），**默认并行配置下连续 5 次全量 `npm test` 全部 488/488 通过（0 失败、0 抖动）**，`npm run build` 通过；Chromium + WebKit 串行生产 PWA：`independent-data-export.spec.ts` **10/10**、`settings-data-management-refinement.spec.ts` **10/10**、`wordbook-refinement.spec.ts` **16/16**（合计 **36/36 通过、0 失败、0 跳过**），13 张用户逻辑表与持久代次严格零写入。
- **PR #24 首次独立审查定向修复（分支 `ag/independent-data-export`，审查基线 `5819111268afc0b9b125b542c4ba1b2cfc205094`，main 基线 `b6d81f33049f602a2914a90bace4b3fc786afdf5`）**：严格按项目经理裁决定向修复 5 项审查缺陷（P1-1、P2-1、P2-2、P2-3、P3-1）及 1 项额外授权的历史 WebKit 统计测试导航修正（独立提交），未修改 FSRS-6、Dexie v3（原生版本 30）、数据库结构与 13 张用户逻辑表、完整备份格式 v4 与恢复事务、`runDataWrite` 与持久代次机制、既有核心业务服务契约、`AppLayout` 或项目依赖，前端零 Dexie 直接导入，全流程零写入且继续保留 `NOTE-P1-1`、`SPELLING-P3-1`、`PLAN-P3-1`、`IMPORT-P3-1` 与前六批登记项。① **P1-1（CE-1a/b/c：单词本导出快照覆盖完整成员与已选字段）**：升级 `createSignatureHasher()` 为长度前缀、类型标注的 64 位无歧义结构化哈希；重构 `readWordbookSnapshot` 使 `previewLimit` 仅裁剪返回预览行数，单只读事务内按需分块读取全部可解析成员的 `wordNotes`/`recallCards`/`spellingCards`（未选私人字段零读取、去除全局 `table.count()` 噪声），对全部成员顺序、缺失集合及全部已选输出字段计算完整 `snapshotSignature`（不含 `previewLimit` 与调用时刻 `at`）；预览与生成间数据变更时同步更新预览并明确提示，不再将旧预览与新文件视作同一快照。② **P2-3（CE-1e：学习记录快照按格式覆盖全部实际输出字段）**：`materializeLearningRecords` 按格式分别计算结构化签名，CSV 覆盖全部实际表头与输出列（含 `taskLabel`、`outcome`、`wordbookLabel` 等），JSON 覆盖全部实际输出结构化字段（含 `sessionId`、`sessionScope`、`sessionStudyDate`、`selection`、`order`、`prompt`、`legacyMode`、`source`、`hintsUsed`、`position` 等，不含 `exportedAt`），仅影响 JSON 的元数据变更不误失效无关 CSV 文件。③ **P2-1（CE-7a–h：前台复核在途交付保护）**：`WordbookExportSheet`、`LearningRecordsExportPanel` 与 `ExportFileActions` 统一在 `focus`/`pageshow`/`visibilitychange` 首个 `await` 前同步置位 `verifyingRef` 并禁用下载、分享、降级下载及生成操作，由 `canDeliver` 在点击回调内同步校验阻断同事件循环竞态；复核涵盖持久代次与完整业务快照，重叠复核以递增序号隔离防旧请求提前解锁，普通读取失败暂停旧文件交付并提供只读「重新核对最新数据」重试，同代次同快照复核通过保留原文件可交付资格，合法点击保持在用户激活事件内同步调用 `navigator.share`。④ **P2-2（CE-9a–h：部分导出授权精确绑定缺失成员集合）**：新增只读 `unresolvedSignature`（覆盖全部无法解析成员 `(position, wordId)`，不受 5 条样本上限限制）及 `expectedUnresolvedSignature` / `ExportError('unresolved-changed')`；UI 授权绑定 `{ wordbookId, signature }`，缺失增减、同数量换词、超样本修改、切本、关闭重开、改条件或恢复均自动失效旧授权，生成前竞态由服务端拒绝交付并刷新预览要求重新确认，相同缺失集合的普通重渲染与前台复核保留有效授权。⑤ **P3-1（私人字段勾选跨会话与切本重置）**：关闭重开（按钮/Escape/遮罩）、切换 `wordbookId` 及同会话内 `CSV→TXT→CSV` 均重置格式为 `TXT` 并恢复默认字段 `DEFAULT_WORDBOOK_CSV_FIELDS`（私人字段全部关闭），普通父组件重渲染与同本后台刷新保留当前选择，零 `localStorage`/`sessionStorage`/IndexedDB 持久化。⑥ **额外授权历史测试修正（独立提交）**：最小调整 `e2e/statistics.spec.ts` 中 9 处窄屏 `/settings?panel=all` 退出路径（通过顶部「返回」按钮退至主导航可见后再进入目标页），未修改 `AppLayout`、统计业务或删减任何业务断言，双端全量 `statistics.spec.ts` 24/24 通过。⑦ **验证与性能**：同步更新 `INTERFACES.md` 与 `docs/phase5-ui.md`；新增 `src/services/export-review-fixes.test.ts`（6 项）与 `src/pages/__tests__/independent-data-export-review-fixes.test.tsx`（5 项），**连续三次全量 `npm test` 全部通过（均 61 文件 484/484 通过）**、`npm run build` 通过、`npm run test:e2e` **6/6 通过**；完整快照核对性能实测（Windows / Node + fake-indexeddb）：2,000 词本 CSV `42.1–82.9ms`、10,000 词本含笔记与背诵/拼写状态全 10 字段 CSV 预览 `358.5–779.5ms` / 前台复核 `337.5–672.1ms` / 导出 `387.4–722.4ms`、10,500 条混合学习记录预览 `94.5–188.3ms` / CSV `127.4–242.7ms` / JSON `108.9–213.5ms`（13 表及代次零写入）；双端生产 PWA（Chromium + WebKit，串行执行，合计 **102 通过 / 0 失败 / 12 历史构建归档跳过**）：`independent-data-export.spec.ts` **10/10**（含新增 100 词第 80 词笔记失效、缺失集合变更重授权、关闭重开零隐私泄漏及无广播恢复同事件循环阻断真实下载核验）、`statistics.spec.ts` **24/24**、`settings-data-management-refinement.spec.ts` **10/10**、`wordbook-refinement.spec.ts` **16/16**、`backup.spec.ts` **22 通过 / 12 历史归档跳过**、`phase5-ui.spec.ts` **20/20**。
- **阶段五第七批：独立数据导出——单词本导出与学习记录导出（分支 `ag/independent-data-export`，main 基线 `b6d81f33049f602a2914a90bace4b3fc786afdf5`，PR #23 已合并，main CI `51035744343` 与 Pages `51035744499` 均成功）**：按 `SPEC.md` 第 10 节与产品盘点 §4.9 交付独立只读导出服务、纯格式化安全工具、只读浏览器文件交付组件及完整前端入口（单词本管理菜单、设置数据管理面板、统计页快捷入口与 `/export/records` 路由），全程未修改 Dexie v3（原生版本 30）表结构与索引、FSRS-6、背诵/拼写/巩固评分调度逻辑、完整备份格式 v4 与恢复事务、`runDataWrite` 与持久代次机制、既有核心服务公共契约或项目依赖，前端零 Dexie 直接导入，继续保留既有技术债 `NOTE-P1-1`、`SPELLING-P3-1`、`PLAN-P3-1`、`IMPORT-P3-1` 与前六批登记项。① **新增公共只读导出服务与类型（`src/types/export.ts`、`src/lib/export-format.ts`、`src/services/export.ts`，已同步 `INTERFACES.md`）**：提供 `previewWordbookExport`、`exportWordbook`、`previewLearningRecordsExport`、`exportLearningRecords` 及 `createExportService`；全部查询使用单一只读事务（`r!`）配合 `studyDate` 索引与 1,000 条分块 `bulkGet` 消除 N+1，事务外完成格式化并按 2,500 行分片让出主线程支持取消（`AbortSignal`）。② **单独导出单词本（`WordbookExportSheet.tsx`）**：从单词本管理菜单进入，严格绑定目标 `wordbookId`，支持当前与非当前词本且绝不修改 `activeWordbookId`；支持 **TXT 纯单词**（UTF-8 无 BOM，按成员 `position` 升序保留原始拼写/大小写/连字符/空格/合法 Unicode，不合并不同 `WordId` 大小写变体，验证与既有 TXT 导入基本兼容）与 **CSV 表格**（UTF-8 BOM + CRLF，默认仅勾选单词/音标/中文释义，个人笔记、例句与背诵/拼写状态和下次复习时间默认关闭且勾选时显示克制隐私提醒；音标与中文释义遵循自定义优先规则，背诵与拼写状态及到期时间完全独立）；缺失词条与词典不可用时绝不联网下载、绝不从 `WordId` 猜测拼写、绝不静默遗漏并宣称全量成功，必须由用户明确勾选「仅导出可解析词条」方可导出有效子集并标注部分导出。③ **独立导出学习记录（`LearningRecordsExportPanel.tsx`、`LearningRecordsExportPage.tsx`）**：在设置「数据」区新增独立「导出学习记录」面板（与完整备份明确区隔），在统计页提供轻量快捷入口跳转 `/export/records` 复用同一流程；支持背诵/拼写/今日巩固单选或多选及全部/近 7 天/近 30 天/自定义学习日闭区间筛选（按已保存 `studyDate` 过滤，不以当前日界线改写历史归属，拦截非法或倒序日期）；完整保留已删除词本、已移出成员、已重置背诵卡、缺失会话、无法解析历史 `WordId`、多本共享及同日/同时间戳多次真实评分，按确定性顺序输出且绝不按词去重；背诵单题用时留空绝不均摊伪造，所属词本仅取可靠会话来源绝不反推，严格排除用户拼写输入与个人笔记；**JSON 格式**使用独立标识 `wordflow-learning-records` v1，实测被 `validateBackup` 与恢复界面以 `BackupError('invalid-format')` 明确拒绝。④ **安全、代次隔离与只读文件交付（`ExportFileActions.tsx`）**：CSV 文本列按 RFC 4180 转义并对以 `=`、`+`、`-`、`@`、制表符、换行或前导空白后危险字符开头的内容前置单引号 `'` 防范公式注入（合法数值用时列保持纯数值），文件名净化非法字符、路径穿越、控制字符、Windows 保留名及 Emoji 截断；预览上限 5 条且与最终导出字段/顺序/转义规则严格一致，变更参数或前台检测快照变化立即失效旧文件；点击分享同步调用 `navigator.share` 保留瞬时用户激活，取消分享（`AbortError`）不误报失败或已保存，失败保留文件并降级 Blob 下载，以单调递增 `attemptId` 隔离同名不同内容文件的迟到回调；全程零备份记账，绝不调用 `confirmBackupSaved` 或修改 `lastBackupAt`；前台返回与无广播恢复均复核 `getDataGeneration()`，代次变化或读取失败立即锁定并清除旧预览与旧文件。⑤ **性能、零写入与验证**：合成数据实测 2,000 词本 CSV 约 37.6–41.8ms、10,500 条学习记录 CSV 约 102.0–113.4ms、JSON 约 77.2–79.8ms，全部记录无截断且 13 张用户逻辑表及持久代次零写入；新增 3 个测试文件 17 项 Vitest（`export-format.test.ts` 5 项、`export.test.ts` 6 项、`independent-data-export.test.tsx` 6 项），**连续三次全量 `npm test` 全部通过（均 59 文件 473/473 通过）**、`npm run build` 通过、普通 Playwright `npm run test:e2e` **6/6 通过**；双端生产 PWA（Chromium + WebKit）`independent-data-export.spec.ts` **6/6**、`settings-data-management-refinement.spec.ts` **10/10**、`backup.spec.ts` **22 通过 / 12 历史归档跳过**、`pwa.spec.ts` **12/12**、`phase5-ui.spec.ts` **20/20**、`wordbook-refinement.spec.ts` **16/16** 及 Chromium `statistics.spec.ts` **12/12** 全部通过（合计 98 通过、0 本批失败、12 历史归档跳过）；24 张 5 视口与深色模式生产截图 0 报错、0 横向溢出，详见 [docs/phase5-ui.md](docs/phase5-ui.md#阶段五第七批独立数据导出验收)。
- **PR #23 首次独立审查定向修复（分支 `ag/settings-data-management-refinement`，审查基线 `cf89195c18f22661080ecabea99298d9499b5de6`，main 基线 `98c65acb62017095b468eded7bef45f71964c1bc`）**：严格按项目经理裁决定向修复 3 项已复现实证缺陷（P2-1、P3-1、P3-2）与 1 项防御性加固（P3-3），未修改 FSRS-6、Dexie v3（原生版本 30）、备份格式 v4、13 张用户逻辑表、`runDataWrite` 持久代次、`src/db/`、`src/services/`、`src/lib/`、`src/types/`、`src/pwa/`、公共接口、项目依赖或无关已验收模块，继续保留既有技术债 `NOTE-P1-1`、`SPELLING-P3-1`、`PLAN-P3-1`、`IMPORT-P3-1` 及第八批离线词典词条数只读接口缺口。① **P2-1（CE-1，实证缺陷：备份提醒间隔恢复原值后覆盖他页修改）**：`src/pages/DataBackupSettings.tsx` 参照 `DailyPlanEditor` 语义引入 `parsePositiveReminderDays` 按数值语义判定合法正整数（消除前导零虚假修改），在无未解决跨页冲突且输入恢复至当前持久化值（或跨页冲突时主动输入匹配最新持久化值）后立即退出脏草稿状态并清除 `reminderInput`/`reminderBaseDays`，后续他页修改自动跟随最新值且零写入；保留真实有效草稿、空值与非法输入不被后台刷新静默覆写，保留跨页冲突提示与持久代次保护。② **P3-1（CE-7，实证缺陷：更新确认框打开后新增在途写操作）**：为 `src/components/ConfirmDialog.tsx` 增加向后兼容、默认不变的可选 `confirmDisabled` 与 `notice` 属性（仅控制确认按钮与状态提示，不改变 `busy` 对取消/遮罩/Escape 的语义）；`src/components/AppUpdateCard.tsx` 实时将 `writesPending || updates.applying` 绑定至 `confirmDisabled` 并在弹窗内展示等待提示，等待期间仍可安全点击「返回」/Escape/遮罩取消，`onConfirm` 入口增加同步 `hasAppWrites() || updates.applying || applyingRef.current` 守卫阻断同事件循环竞态与重复安装，写操作结算后恢复确认能力，底层 `applyAppUpdate` 二次校验保持原样。③ **P3-2（CE-6b，实证缺陷：代次不可读取与代次失效提示混淆）**：`src/pages/DataBackupSettings.tsx` 按 `DataGenerationError.code` 精确区分 `'generation-changed'`（旧代次已失效，需重新加载并核对当前数据，终态不可被普通错误或 `generation-unavailable` 覆盖）、`'generation-unavailable'`（无法确认本地数据代次，引导关闭旧页/更新后重试，绝不断言已执行恢复或显示「旧数据代次已失效」）与普通存储故障（沿用业务错误处理不误报代次变化）；两类代次异常均严格禁止危险写入，保留 `restored + syncWarning` 正确语义。④ **P3-3（CE-2，防御性加固：普通备份文件身份与异步回调隔离）**：`src/pages/DataBackupSettings.tsx` 为每次普通备份导出与每次保护备份生成分配独立单调递增序号 `attemptId` / `protectionAttemptId` 作为 React key（不依赖文件名或时间戳唯一性，普通父组件重渲染保持原 key 与交付状态）；`src/components/BackupFileActions.tsx` 增加组件存活与 `saveSeqRef` / `backupRef` 校验，丢弃已替换或卸载备份的迟到分享成功/取消/失败回调，且不中断已明确确认并正常发起的 `confirmBackupSaved`（`trackAppWrite`）合法写事务。验证：新增 [settings-data-management-review-fixes.test.tsx](src/pages/__tests__/settings-data-management-review-fixes.test.tsx)（11 项确定性测试，覆盖 CE-1a–e、CE-7a–e、CE-6a–e、CE-2a–g），**连续三次全量 `npm test` 全部通过（均 56 文件 456/456 通过，耗时 10.55s / 10.24s / 10.47s）**、`npm run build` 通过；双端生产 PWA（Chromium + WebKit，串行执行，合计 **70 通过、0 失败、12 历史构建归档跳过**）：`settings-data-management-refinement.spec.ts` **10/10**（含新增 PR #23 真实 IndexedDB CE-1/CE-6b/CE-7 复验）、`phase5-ui.spec.ts` `UI-P1-1` **8/8**（`ConfirmDialog` 回归）、`backup.spec.ts` **22 通过 / 12 跳过**、`pwa.spec.ts` **12/12**、`pwa-audit.spec.ts` **18/18**，逐值核对 13 张用户逻辑表与持久代次完全符合预期。
- **阶段五第六批：设置与数据管理体验完善（分支 `ag/settings-data-management-refinement`，main 基线 `98c65acb62017095b468eded7bef45f71964c1bc`，PR #22 已合并，main CI `50994750010` 与 Pages `50994749769` 均成功）**：按产品盘点 §4.10–§4.12 及设计交接 §3、§4.5 完善设置页导航与布局、信息层级、学习设置、完整备份与恢复、存储管理、离线词典、关于 WordFlow、软件更新与结构化诊断体验，全程未修改 FSRS-6、Dexie v3（原生版本 30）、备份格式 v4、13 张用户逻辑表、`runDataWrite` 持久代次机制、核心业务服务、公共业务接口、Service Worker 或项目依赖，前端无任何 Dexie 直接导入，继续保留既有技术债 `NOTE-P1-1`（第八批优先处理）、`SPELLING-P3-1`、`PLAN-P3-1`、`IMPORT-P3-1`。① **导航与响应式布局（`AppLayout.tsx`、`SettingsPage.tsx`）**：将 `/settings` 从手机端一级底栏集合移除，进入设置首页及各子面板隐藏手机底栏并保留明确顶部返回入口，不影响学习/拼写/单词本/统计四个一级底栏与底部安全区；宽屏（`>=960px`）保留左侧全局导航，打开 `/settings` 无 `panel` 参数时默认双栏展示分类列表与右侧「学习规则」（高亮当前分类、零多余 history replace、消除右侧空白）；完整保留既有 `?panel=` 与 `panel=all` 路由，二级深链接返回安全回到应用内设置首页（再返回安全回首页，不形成返回循环或跳出应用），兼容窄宽屏动态切换、浏览器前进后退与非法 `panel` 兜底。② **首页信息层级与学习设置**：沿用「学习（每日计划、学习规则、发音、外观）/ 数据（备份与恢复、离线词典）/ 软件（关于 WordFlow）」三分组；明确区分读取中、读取失败、未设置、有效值与不可用（绝不把读取失败伪装成默认值已生效）；每日计划复用既有 `DailyPlanEditor` 不改保存语义，准确区分 0 与未设；统一「学习规则」入口与面板标题，补充输入范围校验与单字段部分 patch 提交防覆盖并发修改；独立 `SoundSettingsPanel` 支持试听并处理无语音/播放失败/连点/切面板与卸载自动取消；外观实时反映系统深浅变化且不覆盖用户明确选择。③ **完整备份与恢复及存储管理（`DataBackupSettings.tsx`、`BackupFileActions.tsx`、`StoragePersistence.tsx`、`useStoragePersistence.ts`）**：清晰区分快照生成时间、下载/分享与用户明确确认保存（分享取消或失败绝不记录备份时间）；设置首页与详情准确展示 `lastBackupAt` 日期及 `isBackupReminderDue` 提醒状态；恢复流程拆分为「选择文件 → 校验预览 → 保存保护备份 → 确认替换 → 恢复结果」五步轻量引导，预览完整展示版本信息、缺失旧巩固提示与全部 13 张逻辑表逐表数量；严格处理错误文件、文件读取失败、预览重选、`confirmation-expired`（强制保存并重新确认新保护快照、绝不沿用旧确认）、`generation-changed`（锁定旧页面写操作并引导重载）及 `restored + syncWarning`（明确数据已提交、不诱导重复恢复）；提醒间隔补充无修改零写入、非法值校验、取消草稿与跨页变化提示；存储管理整合入备份面板，准确区分五态且仅由用户主动点击申请 `persist()`，明确提示仍需完整备份。④ **离线词典、关于 WordFlow、更新横幅与结构化诊断（`AppUpdateCard.tsx`、`diagnostics.ts`）**：离线词典准确分离本地可用性与更新状态，仅在 `progress.version === activeVersion && progress.totalEntries > 0` 时展示词条数（绝不硬编码 38,243，绝不把远端新版本词条数套用到旧本地版本），完整展示来源/版权/MIT 许可；统一「关于 WordFlow」面板标题，清晰区分 WordFlow 应用 MIT 许可（`Copyright (c) 2026 qingse138`）与 ECDICT 词典数据 MIT 许可（`Copyright (c) 2025 Linwei`），提供可展开/复制的完整构建 SHA；非专注学习页面的软件更新横幅新增纯导航「前往更新设置」链接（不自动安装/刷新、不跳过确认），专注学习路由保持隐藏以保护退出与断点；废除 `innerText` 复制，改用 `buildDiagnosticsText` 生成不含个人笔记/词本/学习记录/备份/URL 参数/按钮文案的结构化纯文本诊断，支持主动复制及剪贴板失败时的可手动选择文本域降级。验证：Vitest **55 文件 445/445 通过**（保留原 435 项 + 新增 10 项第六批回归）、`npm run build` 通过、普通 Playwright `npm run test:e2e` **6/6 通过**；生产 PWA 双端（Chromium + WebKit）`settings-data-management-refinement.spec.ts` **8/8**、`backup.spec.ts` **22/22**（12 历史归档跳过）、`pwa.spec.ts` **12/12**、`pwa-audit.spec.ts` **18/18**、`home-plan-refinement.spec.ts` **10/10**（含 WebKit 偶发离线超时用例单跑复验通过）、`phase5-ui.spec.ts` **20/20** 及 Chromium `statistics.spec.ts` **12/12** 全部通过；真实 IndexedDB 逐表核对 13 张用户逻辑表与持久代次；24 张 5 视口及深色模式生产截图 0 报错、0 横向溢出，详见 [docs/phase5-ui.md](docs/phase5-ui.md#阶段五第六批设置与数据管理体验完善验收)。
- **PR #22 独立审查四项定向修复（分支 `ag/search-word-detail-refinement`，审查基线 `0bd3560d6177dbf4728c595e97bac29614a41ca3`，main 基线 `20e6b8b4b37645c6f48837c8e1bf96f395aa217e`）**：严格按项目经理裁决定向修复 1 项 P2 与 3 项 P3 缺陷，不扩大修改范围、不触碰已验收模块，未修改 FSRS-6、Dexie v3（原生版本 30）、备份格式 v4、13 张用户逻辑表、`runDataWrite` 持久代次机制、核心业务服务、公共接口或项目依赖，继续保留既有技术债 `NOTE-P1-1`、`SPELLING-P3-1`、`PLAN-P3-1`、`IMPORT-P3-1`。① **P2-1（CE-9，笔记冲突后代次复核失败被吞掉）**：`src/pages/WordDetailPage.tsx` 删除 `getDataGeneration().catch(() => null)`，普通保存冲突与删除冲突统一复用 `readVerifiedLatestNote`（先完成 `getWordDetails` 业务读取，再顺序复核 `getDataGeneration()`）；代次读取失败时保留原笔记展示与用户草稿、不发布未经确认的新笔记快照、不显示「加载最新笔记」、禁止继续写入，仅提供严格只读「重新读取最新笔记」入口（不重复调用 `saveWordNote`/`deleteWordNote`）；只读重试确认同代次后才允许主动加载最新笔记，若确认代次变化立即进入旧代次锁定态，并按 `noteSessionSeqRef` + `currentWordIdRef` + `aliveRef` 隔离组件卸载、关闭详情与切词时的迟到回调。② **P3-1（CE-4，搜索页前进后退产生旧 URL 覆写）**：`src/pages/SearchPage.tsx` 移除盲目响应 `[trimmedQuery, urlQuery]` 的写入副作用，改为明确区分外部 URL 导航（`POP` / 同路由 `?q=` 变更）与用户主动输入/清空，仅在用户主动清空或 200ms 防抖完成时以 `replace: true` 同步 URL（保留无关查询参数）；外部 URL 变更或 `location.key` 切换时同步取消在途防抖并更新输入框与查询结果，彻底消除浏览器后退/前进时的多余旧值 `REPLACE`，同时完整保留 `location.key` 滚动位置恢复与深链接。③ **P3-2（CE-14，自定义词条已删除后仍保留无效重试）**：`src/pages/CustomWordEditorPage.tsx` 统一首次加入与部分成功重试的错误分类，在优先校验持久代次（完整恢复的 `reload` 锁定语义优先于普通删词）后，遇到 `WordbookError('word-not-found')` 时关闭选择器并进入明确不可继续加入的 `word-missing` 终态，提示词条可能已在其他页面被删除、不再宣称词条已保存、隐藏「重试加入原词本」「选择其他单词本加入…」「查看已保存词条」，仅提供「返回查词」「返回单词本」安全退出入口，绝不自动重建词条或产生孤立成员；目标词本被删（`wordbook-not-found`）但词条仍存在时继续允许选择其他有效词本。④ **P3-3（词条详情卸载后仍出现 Toast）**：`src/pages/WordDetailPage.tsx` 的 `handleAddToBook` 保持在 `trackAppWrite` 下完成已发起的 `addWordbookWords` 写事务（`hasAppWrites()` 在真实操作结束前持续为 `true`），并在结算后校验 `aliveRef.current && currentWordIdRef.current === targetDetails.wordId`，卸载、关闭弹层或切词时禁止发送过期 Toast（覆盖加入成功、重复加入与失败回调）。验证：保留原 424 项并新增 11 项确定性单元测试（[search-word-detail-review-fixes.test.tsx](src/pages/__tests__/search-word-detail-review-fixes.test.tsx)，覆盖 CE-9a–e、CE-4 导航事件日志、CE-14 原词本/他本/首加/恢复优先与 P3-3 离页/关弹层），另修复 `handleSaveNote` 核验无冲突后在离页卸载时不中断已确认 `saveWordNote` 写入（仅屏蔽卸载后 UI 状态/Toast），并修正 `e2e/phase4-integration.spec.ts` 与 `e2e/pwa.spec.ts` 中 `getByText` 在异步写前校验完成前命中 `<textarea>` 的等待竞态（显式等待「删除笔记」按钮显示）；**连续三次全量 `npm test` 全部通过（均 54 文件 435/435 通过，耗时 10.79s / 10.85s / 10.90s）**、`npm run build` 通过、双端生产 PWA（Chromium + WebKit）`e2e/search-word-detail-refinement.spec.ts` **10/10**（含新增 PR #22 真实 PWA 复验）、`e2e/pwa-audit.spec.ts` 查词离页保护 **2/2**、`e2e/custom-word-save.spec.ts` **28/28**、`e2e/phase5-ui.spec.ts` **20/20**、`e2e/study-experience-refinement.spec.ts` **8/8** 以及 Chromium `e2e/pwa.spec.ts` **6/6** + `e2e/phase4-integration.spec.ts` **2/2**（历史产物归档 1 跳过），真实 IndexedDB 逐表核对 13 张用户逻辑表与持久代次完全符合预期。
- **阶段五第五批：查词与词条详情体验完善（分支 `ag/search-word-detail-refinement`，main 基线 `20e6b8b4b37645c6f48837c8e1bf96f395aa217e`，PR #21 已合并，main CI `50472038811` 与 Pages `50472038735` 均成功）**：按产品盘点 §4.7、§4.8 与设计交接方案完成全局查词、词条详情、自定义词条与个人笔记体验完善，全程未修改 FSRS-6、Dexie v3（原生版本 30）、备份格式 v4、13 张用户逻辑表、`runDataWrite` 持久代次机制、核心服务、公共业务接口、项目依赖或无关已验收模块。① **全局查词（`SearchPage`）**：优化首屏与全部 9 类状态（空查询、正在查找、精确匹配、大小写歧义、前缀结果、模糊匹配、无匹配、词典不可用、主/模糊查询失败与独立重试）；保留原有搜索范围、前缀上限（20）与模糊上限（3–48 码点、10），严格按 `WordId` 去重且不合并大小写不同词条；接入 `?q=` URL 上下文与按 `location.key` + 持久代次隔离的纯内存滚动/条目位置恢复（零用户表写入、不恢复旧代次快照、支持浏览器前进后退与深链接，返回不抢焦点）；修复卸载 teardown 回调、URL 同步回环及清空后 200ms 内重输复活旧关键词的竞态；模糊搜索失败不阻断精确/前缀并支持局部重试；快捷加入词本补齐前台词本同步、提交前顺序核对 `getActiveWordbook()` 与 `getDataGeneration()`，防重复点击、防他页切本/删本误写、不自动创建词本，无当前词本时提供克制「前往单词本」入口。② **词条详情与多入口兼容（`WordDetailPage`、`RecallStudyPage`）**：重整为 6 层清晰信息架构（单词/音标/发音 → 合并去冗余的核心释义卡且自定义释义优先 → 变形与词典标签补充区 → 我的笔记与例句 → 背诵与拼写宽屏并列/窄屏紧凑状态区 → 折叠 FSRS 参数与详细学习记录）；**完整补齐拼写卡片详情**（直接使用 `getWordLearningHistory` 返回的 `spellingCard` 与 `spellingMasteryStreak = 3`，覆盖从未拼写、拼写错误、提示后拼对、未熟练进度如 `1 / 3`、已熟练、已到期、无有效排程与缺卡有历史全部 7 类状态，新增默认折叠的拼写 FSRS 参数，绝不混淆拼写正确率与连续无提示拼对次数、绝不混用背诵与拼写熟练标准）；学习历史新增 `全部 / 背诵 / 拼写` 分段筛选、初始读失败重试与各侧翻页失败局部重试（保留独立数据源、独立分页与真实记录数）；个人笔记无修改零写入、写前快照校验与冲突保留草稿、取消恢复阅读态，不扩大 `NOTE-P1-1`；背诵页翻面后「查看完整词条与历史」复用既有 `Sheet` 弹层并隐藏嵌套 `NavBar`，关闭后保留当前题目、翻面状态、断点与 `operationId` 且隔离评分快捷键。③ **自定义词条（`CustomWordEditorPage`）**：新建时支持「暂不加入单词本 / 加入当前单词本 / 复用 `WordbookPicker` 选择其他已有单词本（`allowCreate={false}`，绝不改变当前学习本）」，提交前锁定目标 `WordbookId` 防异步切本漂移；部分成功（词条已保存但加入目标本失败）明确提示已保存范围，提供**仅重试 `addWordbookWords`** 的安全重试与「选择其他单词本加入…」入口（绝不重复调用 `saveCustomWord`、不覆盖他页词条编辑、不重复添加成员、不回滚已成功词条，目标删本自动隐藏死本重试，完整恢复后拒绝旧代次重试）。④ **登记技术债与只读接口可行性**：在「待完成」中补充登记 `SPELLING-P3-1`（PR #21 NB-6 非阻塞体验债，本批未修改第四批代码），继续保留 `NOTE-P1-1`（第八批优先处理）、`PLAN-P3-1`、`IMPORT-P3-1`；核实既有已批准只读服务（`previewRecallReset` 仅查单本成员且仅对有背诵卡词条展开共享词本）无法低成本按任意 `WordId` 反查全部所属词本，登记为后续只读接口缺口（如 `listWordbooksForWord`），本批不逐本扫描、不直访 Dexie、不扩接口。验证：Vitest **连续三次全量运行均 53 文件 424/424 通过**（保留原 414 项 + 新增 10 项第五批确定性回归）、`npm run build`（4 套 tsconfig + Vite + SW precache 13 项）通过、`npm run test:e2e`（WebKit + Edge 全量词典）**6/6 通过**；生产 PWA 双端 `e2e/search-word-detail-refinement.spec.ts` **8/8**（Chromium 4/4 + WebKit 4/4）、Chromium 定向跨模块回归 **40/40**（`custom-word-save` 14/14、`phase5-ui` 10/10、`search-word-detail-refinement` 4/4、`study-experience-refinement` 4/4、`wordbook-refinement` 8/8）、WebKit 定向 `phase5-ui` `UI-P1-1|UI-P2-3` **5/5** + `custom-word-save` 关键边界 **4/4** 全部通过（0 失败、0 跳过）；真实 IndexedDB 逐表校验 13 张用户逻辑表与持久代次；19 张 5 视口及深色模式生产截图 0 报错、0 横向溢出，详见 [docs/phase5-ui.md](docs/phase5-ui.md#阶段五第五批查词与词条详情体验完善验收)。
- **PR #21 第二轮独立复验四项针对性修复（分支 `ag/study-experience-refinement`，前序审查提交 `2f821beeecbf8600d758f5b75f5fb9a73e1a7c37`，main 基线 `e3173719705af658cd75b50edffef25d31129a60`）**：严格按复验裁决仅处理实证发现的 4 项缺陷，不触碰已关闭项（P1-1、P2-1、P2-2、P3-2、P3-3、NB-1、NB-4），未修改 FSRS-6、Dexie v3（原生版本 30）、备份格式 v4、13 张用户逻辑表、持久代次机制、核心服务、公共业务接口、项目依赖及已验收的统计/单词本/每日计划模块，继续保留既有技术债 `NOTE-P1-1`（第八批优先处理）、`PLAN-P3-1`、`IMPORT-P3-1`。① **NEW-P2-1（共享刷新机制首次设置加载漏刷）**：`useStudyRefresh.ts` 不再在首次 `settings` 水合时无条件跳过，新增可选 `loaded?: StudyRefreshState` 上下文对账参数（`ConsolidationPage`、`ConsolidationRoundPage`、`SpellingPage`、`SpellingRoundPage` 传入当前已加载词本与学习日状态）；首次设置到达时仅在首读已完成且可证明 `wordbookId` 与 `studyDateAt(undefined, settings.dayBoundaryMinutes)` 与设置完全一致时跳过冗余刷新（兼顾 P3-1 不闪烁禁用按钮、不吞点击），否则（他页首读前切本 NB-2、改日界 NB-2b、首读异常或未传入对账上下文）立即执行一次必要补充刷新；挂载即首读确保 `settings` 初始化失败不永久卡死，后续真实设置变更及 `focus`/`pageshow`/`visibilitychange`/自然跨日刷新完整保留。② **NEW-P2-2（拼写词典首次激活漏刷）**：`SpellingPage.tsx` 与 `SpellingRoundPage.tsx` 移除 `settledDictVersionRef === undefined` 无条件跳过逻辑，改为每次业务查询开始前通过既有只读服务 `getActiveDictionaryVersion()` 记录该次查询对应的词典版本 `loadedDictVersion`，并在 `dictionary.checking === false` 且 `loadedDictVersion !== dictionary.activeVersion` 时按 `handledDictVersionRef` 去重触发一次必要补充刷新，完整覆盖 `checking -> available`、`checking -> unavailable -> available`、`unavailable -> available`、`v1 -> v2`、首次挂载已可用及激活早于/晚于首查返回，杜绝无限循环；`SpellingRoundPage.tsx` 新增 `pendingRefresh` 队列，词典在 `locked.current` 写锁期间激活时不丢失刷新，于 `write()` `finally` 解锁后自动补读恢复题型，同时保留用户输入、`operationId`、断点与移动端不抢焦点。③ **NEW-P2-3（拼写前台刷新期间仍可点击旧重试）**：`SpellingPage.tsx` 同步维护 `loadingRef` 与 `readErrorRef`，「重试保存」按钮禁用条件补齐 `expired || loading || Boolean(readError)`，`run()` 入口同步校验 `running.current || expired || loadingRef.current || readErrorRef.current !== null || !sameActionContext(...)` 阻断 React 状态提交前的同事件循环竞态；刷新失败时禁用旧重试并保留「重新读取」与「取消重试」，刷新确认同上下文后恢复重试并保留原 `requestId` 幂等保护，确认切本/删本/跨日/恢复后立即清除旧意图与错误。④ **NEW-P3-1（异步回归测试提前通过）**：修正 [study-experience-review-fixes.test.tsx](src/pages/__tests__/study-experience-review-fixes.test.tsx) 中 CE-4 与 CE-5 的 `focus` 刷新等待、迟到 `resolveLate` / `rejectLateSpelling` 结算等待（改用读取计数、操作锁释放及按钮恢复可交互断言，未用任意 sleep 或弱化断言），并新增 `NB-2`、`NB-2b`（含初始设置已就绪与设置初始化失败）、`NB-3`、`NB-3b`、`NB-5` 确定性回归测试与 13 表及持久代次零意外写入校验。验证：**连续五次全量 `npm test` 全部通过（均 52 文件 414/414 通过，耗时 9.98s–10.42s）**、`npm run build` 通过、生产 PWA 双端 `study-experience-refinement.spec.ts` + `home-plan-refinement.spec.ts` **18/18**（Chromium 9/9 + WebKit 9/9）、Chromium 跨模块 `spelling-ui.spec.ts` **20/20** + `consolidation-ui.spec.ts` **7/7**（合计 **27/27**）全部通过。
- **PR #21 独立审查七项定向修复（分支 `ag/study-experience-refinement`，审查基线 `c726a84c7741bfb39dfaee3ceb12a5a5bb4a02be`）**：完成独立审查发现的全部 7 项定向修复并登记 CE-6 实证技术债，未修改 FSRS-6、Dexie v3（原生版本 30）、备份格式 v4、13 张用户逻辑表、持久代次机制、核心服务、公共业务接口、项目依赖及已验收的统计/单词本/每日计划模块，继续保留既有 `PLAN-P3-1`、`IMPORT-P3-1` 等技术债。① **P1-1（今日巩固切本失败不可操作）**：`ConsolidationPage.tsx` 在 `selectActive` 成功前绝不清空 `setup`/`error`，切本失败后保留可操作界面并后台重读真实当前词本状态，覆盖目标词本被删、存储写失败、当前词本同时被删与重读失败等路径，彻底消除 `setup=null, loading=false, error=null` 死页；切本成功后立即失效旧请求与旧启动状态。② **P2-1（笔记删除冲突后重读失败伪造空笔记）**：`QuickNoteSheet.tsx` 移除 `getWordDetails().catch(() => null)`，明确区分读取失败、成功读取为空（他页已删除）与成功读取有笔记；重读失败时保留草稿、原快照与父卡片展示，绝不调用 `onConflictRefresh(wordId, null)`，提供严格只读「重新读取最新笔记」入口且不重复执行 `deleteWordNote`，重读成功后才允许主动加载最新笔记。③ **P2-2（无广播完整恢复后代次隔离）**：`QuickNoteSheet.tsx` 在保存前快照读取、删除冲突重读与冲突重试读取完成后顺序复核 `getDataGeneration()`（避免 `Promise.all` 过早读取），代次变化优先级高于普通笔记冲突（覆盖恢复后内容相同、不同与被删除），立即进入 `generationExpired` 锁定态并回调 `onGenerationExpired`，绝不将新代次笔记刷入旧卡片；代次读取失败中止写入且保留草稿。④ **P2-3（跨页切本残留旧启动与重试意图）**：`useConsolidationLaunch.ts`、`ConsolidationPage.tsx` 与 `SpellingPage.tsx` 将未提交/可重试意图绑定 `{ wordbookId, studyDate, generation }` 及递增代号，前台刷新发现切本、删本、跨日或恢复时立即失效旧重试与错误并隔离迟到旧请求（防错写错误或误跳转），同一有效上下文内重试完整保留原 `requestId` 幂等保护。⑤ **P3-1（并行测试不稳定与后台刷新吞点击）**：定位根因为 `useStudyRefresh.ts` 在 `useSettings()` 初始 `null -> loaded` 水合时触发冗余二次刷新，以及 `SpellingPage`/`SpellingRoundPage` 在 `DictionaryProvider` 初始 `checking (null) -> available` 水合时触发冗余二次刷新，短暂禁用按钮并吞掉点击；现跳过首次水合冗余刷新，仅在后续真实词本/日界/词典版本变化时刷新。⑥ **P3-2（巩固总结按钮样式统一）**：`ConsolidationSummary.tsx` 的「返回今日巩固」链接直接复用 `Button.module.css`（`button + secondary + fullWidth`），与「返回首页」视觉完全一致并保留 `role="link"` 导航语义。⑦ **P3-3（背诵总结异本文案）**：`RecallSummaryPage.tsx` 在原轮次已完成但当前词本已变化或属历史学习日时，主按钮改用「学习当前任务」并在上下文提示中明确主按钮与「今日巩固」「拼写练习」均指向当前词本与当前学习日，保留真实可恢复原轮次时的「继续学习」语义。⑧ **登记 P1 核心技术债（列入第八批优先处理）**：`NOTE-P1-1` — 笔记保存缺少事务内乐观锁，存在同代次并发覆盖风险（独立反例 CE-6 已实证 `getWordDetails` 与 `saveWordNote` 之间存在竞争窗口，写前快照校验并非完整的并发覆盖保护；本轮未修改 `saveWordNote` 公共接口，建议第八批评估 `expected?: WordNote | null` 事务内比较）。验证：新增 [study-experience-review-fixes.test.tsx](src/pages/__tests__/study-experience-review-fixes.test.tsx)（6 组 CE-1 至 CE-5、P3-2、P3-3 确定性回归），**连续三次全量 `npm test` 全部通过（均 52 文件 410/410 通过）**、`npm run build` 通过、生产 PWA 双端 `study-experience-refinement.spec.ts` **8/8** + `phase5-ui.spec.ts` `UI-P1-1` **8/8**（Chromium + WebKit 合计 **16/16**）、Chromium 跨模块 `spelling-ui.spec.ts` **20/20** + `consolidation-ui.spec.ts` **7/7** 全部通过，已更新 20 张生产截图（含统一按钮样式后的 `390x844-consolidation-summary.png`）。
- **阶段五第四批：背诵、拼写与今日巩固体验完善（分支 `ag/study-experience-refinement`，基线 `e3173719705af658cd75b50edffef25d31129a60`，PR #20 已合并，main CI `49726643855` 与 Pages `49726643761` 均成功）**：统一背诵、拼写、今日巩固三个练习模块的专注学习体验，保持三模块业务语义、评分体系、断点与统计完全独立，未修改 FSRS-6、Dexie v3（原生版本 30）、备份格式 v4、13 张用户逻辑表、持久代次机制、公共业务接口、核心服务、已验收统计/单词本/首页计划模块或项目依赖。① **背诵模块**：`RecallSummaryPage` 保留「继续学习」「返回首页」，新增纯导航零写入的「今日巩固」「拼写练习」入口，并对其他词本、已删除起始词本（含已完成会话通过 `getWordbook` 核实）及历史学习日明确上下文提示；`RecallWorkspace` 严格区分当前词、已答词与尚未作答词，按需分页（每批 20 词）读取已答词简短释义，重复当前词未翻面前严格隔离释义与词条入口，点击「查看词条」通过 `Sheet` + `WordDetail` 弹层查看且关闭后保留原题、翻面状态、断点与 `operationId`，读取失败仅局部提示重试不阻塞背诵；新增 `QuickNoteSheet` 在翻面后提供轻量笔记编辑（保留原文本与自定义例句、不推进队列、无修改零写入、失败保留草稿重试、写前校验他页笔记快照防覆盖未修改字段、恢复推进代次后拒绝旧草稿）；`RecallStudyPage` 新增桌面快捷键（空格翻面、`1`–`4` 调用既有 `handleRate`），严格屏蔽输入框/笔记编辑/顶层模态（`hasOpenModalLayer` + `[aria-modal="true"]`）/窄屏词表抽屉/提交中/保存后重读失败/代次失效/未翻面/组合输入/按键重复及按钮原生焦点重复触发。② **拼写模块**：`SpellingPage` 优化每日目标为 0 时的顶部表达（「未设每日目标」）并明确区分未设目标、每日目标已完成、范围无候选词与未完成轮次，统一词本下拉切换按钮并复用 `WordbookPicker` 与安全切本流程；`SpellingRoundPage` 统一左上角 `‹ 退出`（沿用 `leaveSpellingSession` 与断点保护）和居中真实进度，`SpellingPresentation` 在桌面细指针环境按 `operationId` 仅首次安全聚焦输入框（移动端粗指针不自动聚焦、普通重渲染/迟到读取/弹窗关闭不抢焦点）；总结页复用与统计页一致的一位小数百分比与样本量口径（如 `66.7%（答对 2 / 共 3 题）`），明确区分「无评分记录」。③ **今日巩固模块**：`ConsolidationPage` 新增统一词本切换入口，切本同步失效旧候选、旧断点与未提交启动意图（`useConsolidationLaunch.reset()`）且绝不自动恢复异本轮次；`ConsolidationRoundPage` 统一专注顶栏（左上角 `‹ 退出`、居中真实进度、右侧可选辅助词表 `ResponsivePanel`），词表仅展示契约可确认的「当前待答 / 待继续练习 / 已退出待办说明」，绝不以 `snapshot - pending` 宣称全部已评分，绝不调用 `rateRecall`；`ConsolidationSummary` 统一「开始新一轮」「返回今日巩固」「返回首页」按钮样式且不自动开启新轮次。④ **登记非阻塞技术债（仅登记，本轮未修改每日计划模块）**：`PLAN-P3-1` — 计划保存后代次复核失败，随后跨日或他页修改，重新读取成功后的固定提示文案不够精确；实际数据正确且无额外写入（来自 PR #20 最终复验）。⑤ **登记因现有核心接口边界延期至第八批的项目（本轮均未修改核心服务、未伪造数据）**：(a) 拼写总结本轮拼错词 `WordId` 集合只读接口（暂不提供一键重练本轮错词）；(b) 拼写轮次真实已答集合只读接口（`SpellingSession.queue.slice(0, position)` 含跳过/失效项，暂不新增拼写回顾栏）；(c) 今日巩固轮次真实已评分 `WordId` 集合只读接口（暂仅展示当前/待继续/已退出待办说明）；(d) `saveWordNote` 事务内 `expected?: WordNote | null` 乐观锁参数（当前前端通过写前快照校验阻断跨页覆盖，严格事务内 CAS 留待第八批）；(e) 放弃或删除未完成拼写/巩固轮次写接口与拼写状态重置接口。验证：Vitest **51 文件 404/404 通过**（保留原 397 项 + 新增 7 项确定性回归）、`npm run build` 通过、普通 Playwright **6/6 通过**、生产 PWA 双端 `study-experience-refinement.spec.ts` **6/6**（Chromium 3/3 + WebKit 3/3）与 `phase5-ui.spec.ts` **20/20**（Chromium 10/10 + WebKit 10/10）、Chromium 跨模块 `spelling-ui.spec.ts` **20/20** 与 `consolidation-ui.spec.ts` **7/7** 均通过（0 失败、0 跳过）；真实 IndexedDB 逐表核对 13 张用户逻辑表与持久代次；20 张 5 视口及深色模式生产截图均 0 报错、0 横向溢出，详见 [docs/phase5-ui.md](docs/phase5-ui.md#阶段五第四批背诵拼写与今日巩固体验完善验收)。
- **PR #20 复验新增边界定向修复（分支 `ag/home-plan-refinement`，基线 `75d7aafa79ed62e806d18d6222b183d1ff642387`）**：在首轮 4 项 P1、3 项 P2、2 项 P3 全部关闭的基础上，完成复验新增 3 项边界修复，未修改核心服务、FSRS-6、Dexie v3、备份格式 v4、13 张用户逻辑表、持久代次机制、公共业务接口或项目依赖。① **NEW-P2-1（已保存徽标残留）**：`DailyPlanEditor.tsx` 将 `recentlySaved` 升级为绑定 `{ studyDate, value }` 的映射，跨学习日或他页修改对应目标后在 `refresh` 与渲染层双重自动清除不再准确的徽标，部分成功反馈区分历史提交与当前实际目标，不丢失未保存草稿、不改变精确重试机制。② **NEW-P2-2（自然跨日后的旧巩固候选）**：`HomePage.tsx` 在 `fetchConsolidationStatus` 读取后复用既有 `now()`（`clock.ts`）与 `studyDateAt()`（`study-day.ts`）结合 `liveSettings.dayBoundaryMinutes` 核对 `candidates.studyDate`，将自然跨日导致的旧日候选纳入有限自动重试与可重试错误态，即使断点列表为空、日界未变且主数据失败也绝不展示旧日可巩固数。③ **NEW-P3-1（保存后代次复核失败矛盾提示）**：`DailyPlanEditor.tsx` 在全部写事务提交后若最终 `getDataGeneration()` 复核读取异常，绝不以已确认语义调用 `onSaved()`，而是清空已提交草稿防重复写入并进入 `pendingPostCommitVerify` 只读核对态；点击「重新读取」仅执行只读查询，若期间发生无广播恢复则进入最高优先级恢复锁定，若正常恢复则核对生效且零重复写事务。验证：Vitest **50 文件 397/397 通过**（保留原 392 项 + 新增 5 项覆盖 NB-4a、NB-4b、NB-5、NB-1 及普通复核恢复路径）、`npm run build` 通过、生产 PWA `e2e/home-plan-refinement.spec.ts` 双端 **10/10**（Chromium 5/5 + WebKit 5/5）。
- **PR #20 独立审查定向修复（分支 `ag/home-plan-refinement`，审查基线 `04fb8705d3a0914ff72dfec1a785345c6e7659c5`）**：针对独立审查发现的 4 项 P1、3 项 P2 与 2 项 P3 缺陷完成定向修复，未修改 FSRS-6、Dexie v3、备份格式 v4、13 张用户逻辑表、持久代次机制、核心服务、公共业务接口、已验收统计/单词本模块或项目依赖，继续保留已登记的 `IMPORT-P3-1` 及其他既有技术债。① **P1-1（草稿恢复原值不覆盖他页更新）**：`DailyPlanEditor.tsx` 显式区分同学习日恢复原值、有效脏草稿、无效输入与跨学习日待确认草稿；用户撤销同日修改并恢复至当前持久化值时立即退出待保存集合并跟随后续刷新，真正未保存草稿不被后台刷新丢弃，跨日草稿不按新日相等关系静默清除。② **P1-2（完整恢复后错误保存反馈）**：`refresh` 显式区分 `ok / generation-changed / error / stale`，代次变化设为最高优先级终态（`enterGenerationBlocked`），涵盖两事务间恢复、部分失败重读期间恢复及两事务提交后反馈前无广播恢复；立即清除旧快照与已保存徽标，绝不宣称不会回滚或提示重试旧草稿，明确提示先前修改可能已被恢复覆盖并要求关闭重开。③ **P2-1（部分保存后重读失败数值一致）**：利用 `updateDailyRecallPlan` 返回的真实事务结果在同日同代次下更新为「最后确认」值（不以旧值配已保存徽标），重读恢复后仅重试未保存项且不覆盖他页更新。④ **P1-3（巩固词本不匹配有限重试与可重试错误态）**：`HomePage.tsx` 在候选/设置词本不匹配或无当前词本时同步 `refresh()` 并执行最多 2 次有限重试，持续不匹配进入明确可重试错误态（区分「当前单词本已不存在」与普通失败），绝不永久加载或阻塞主背诵入口。⑤ **P1-4（无广播恢复不残留旧巩固摘要）**：巩固结果绑定完整 `ConsolidationQuery`（词本/代次/日界/阻塞态），`visibilitychange`/`pageshow` 失效刷新在途立即隐藏旧摘要，并在业务查询完成后复核 `getDataGeneration()`，确认代次变化后展示恢复提示。⑥ **P2-2（巩固跨事务上下文校验）**：读取完成后以只读 `getSettings()` + `getDataGeneration()` 复核词本与日界（不被空断点数组掩盖），检测异本断点及晚于候选学习日的未来断点（绝不直接过滤或误计为往日断点），发现不一致丢弃并有限重试或报错；明确登记既有独立只读服务无法提供严格跨事务原子快照的接口边界。⑦ **P2-3（主数据与巩固日期不同步）**：严格区分巩固较旧（仅重读巩固）与主数据较旧（不重复读取新日巩固、仅触发主数据失效重读并防循环），主数据读取失败时不阻塞巩固独立展示且保持主按钮安全禁用。⑧ **P3-1 / P3-2**：巩固请求按 `ConsolidationQuery` 参照 `fetchHomeData` 实现同上下文合并去重与失效补读不丢失；`dayChangeNotice` 绑定 `targetDay`，连续跨学习日自动清除过期提示且不跳过新学习日二次确认。验证：Vitest **50 文件 392/392 通过**（保留原 383 项 + 新增 9 项 CE-1 至 CE-8 确定性回归）、`npm run build` 通过、生产 PWA `e2e/home-plan-refinement.spec.ts` 双端 **10/10**（Chromium 5/5 + WebKit 5/5，0 失败、0 跳过），逐值核对真实 IndexedDB 13 张用户逻辑表与持久代次零意外写入。
- **阶段五第三批：学习首页与每日计划交互完善（分支 `ag/home-plan-refinement`，基线 `2ae84dba6969e4b4565855836e7c7fdcd3b081a8`，PR #19 已合并）**：按产品盘点 §4.1、§4.2 及原始设计稿完成每日计划三项目标同屏编辑、首页今日巩固实时状态与学习首页体验完善。全程仅复用既有只读与写服务，未修改 FSRS-6、Dexie v3、备份格式 v4、13 张用户逻辑表、持久代次机制、公共业务接口、已验收统计/单词本模块或项目依赖。① **每日计划三项目标同屏编辑器（`DailyPlanEditor`）**：首页新词、首页复习、拼写页与设置页共用同一弹窗，同屏展示「今日新词目标 / 今日复习上限 / 每日拼写目标」的已完成数量、当前目标与可编辑输入框，并按入口自动聚焦对应字段；保留 0 值合法性、非负安全整数校验、调低目标不删除已完成记录、复习上限非实际到期、主动选词拼写不限额与各词本共用语义；未修改字段绝不提交、无实际修改零写入；同时改新词与复习合并为一次 `updateDailyRecallPlan` patch，仅改拼写不调用背诵写服务；同时改背诵与拼写按固定顺序（先背诵后拼写）执行两个独立事务，不宣称跨事务原子性；第一步成功第二步失败时明确展示已保存与未保存项且不伪装回滚，重读持久化结果、保留未成功草稿并通知父页同步，重试时仅提交未成功字段绝不覆盖已保存字段或他页更新；保存期间跨学习日/改日界线绝不自动写入新学习日，刷新新学习日实际计划并由用户二次确认或放弃草稿；完整恢复（含无广播）后锁定并拒绝旧代次写入；保存中启用同步防重锁、`trackAppWrite` 与 `Sheet` `busy` 保护阻断误关闭。② **首页今日巩固实时状态**：独立异步复用 `getConsolidationCandidates()` 与 `listResumableConsolidationSessions()`，不阻塞主背诵入口；准确区分「今天还没有可巩固的单词」「可巩固 N 词」「有未完成的巩固轮次」「有往日未完成的巩固断点」，绝不将今日候选与历史未完成轮次相加、不自行重算候选资格、不自动创建或续练轮次；读取失败保留可用入口并显示「状态读取失败」与独立「重试」按钮，不伪造 0 词、不永久加载；按请求序号、词本标识、学习日与持久代次严格隔离快速切本、A→B→A、迟到读取、跨学习日与有无广播恢复。③ **学习首页体验完善**：保留既有信息架构与 `getHomeReviewForecast()` 只读快照，新增紧凑计划进度摘要明确区分今日目标/已完成/剩余计划量与真实可学任务；宽屏（`>=960px`）存在未完成自选学习时自动采用主次双栏布局，无自选任务时保持聚焦单栏。④ **登记既非阻塞技术债（仅登记，本轮未修改导入模块）**：`IMPORT-P3-1` — `ImportPage` 在创建目标词本期间离页，迟到 `onSelect` 回调可能重新导航至导入页（来自 PR #19 最终复验）。验证：Vitest **49 文件 383/383 通过**（保留原 371 项 + 新增 12 项确定性回归）、`npm run build`（4 套 tsconfig + Vite + SW precache 13 项）通过、普通 Playwright **6/6 通过**、生产 PWA 回归 `home-plan-refinement.spec.ts` 双端 **8/8**（Chromium 4/4 + WebKit 4/4）、`phase5-ui.spec.ts` 双端 **20/20**（Chromium 10/10 + WebKit 10/10），以及 Chromium 跨模块回归 `consolidation-ui.spec.ts` **7/7**、`spelling-ui.spec.ts` **20/20**、`phase4-integration.spec.ts` **2/2**（1 项历史构建归档跳过），均 0 失败；纯读取与无修改保存逐值核对 13 张用户逻辑表与持久代次零意外写入。验收记录与 17 张生产截图见 [docs/phase5-ui.md](docs/phase5-ui.md#阶段五第三批学习首页与每日计划交互完善验收)。
- **PR #19 独立审查定向修复（分支 `ag/wordbook-ui-refinement`，基线 `1df78a6a46ec49107e9620053d39ed82169cfdf8`）**：针对独立审查发现的 1 项 P1、3 项 P2 与 3 项 P3 缺陷完成定向修复，未修改 FSRS-6、Dexie v3、备份格式 v4、13 张用户逻辑表、持久代次机制、核心服务、公共业务接口、已验收统计模块或项目依赖。① **P1-1（批量操作意图与当前选区一致）**：`WordbookDetailPage.tsx` 为分页加载与词典静默刷新期间同步加锁并禁止变更选区及发起批量写操作；所有批量意图（复制/移动目标选择、移动确认、移出确认、指定词学习/提前复习/拼写切换确认、重置背诵预览）均绑定来源词本、查询条件、完整选中集合、选区递增代号（`selectionEpoch`）与持久数据代次，提交前再次同步校验精确集合一致（而非仅比对数量或子集）；查询变化、选区收缩、分页/静默刷新或读取失败时立即同步失效旧意图，失效弹窗在重新勾选相同词条后绝不复活；区分尚未提交的过期意图与已合法提交的在途事务；`copyWordbookWords` / `moveWordbookWords` 返回 `missing > 0` 时明确提示缺失数量与实际成功数量。② **P2-1（搜索阈值与空搜索恢复）**：`WordbookBrowserSheet.tsx` 与共享 `WordbookPicker.tsx` 在可选词本数降至阈值（`<5`）以下隐藏搜索框时同步停止过滤并清空旧搜索词，避免词本被隐藏；`WordbookPicker` 空搜索结果补充「清空搜索」操作，兼容 `excludeId` 与跨标签页刷新且不影响其他调用页。③ **P2-2（词本进度失败与空态区分）**：`WordbookBrowserSheet.tsx` 按单本逐项结算并区分 `loading / ready / error` 三态，进度读取失败时显示「进度读取失败」并提供「重新读取进度」入口，绝不伪造 0 进度或永久加载中，单本失败不阻塞切换选择；按加载序号屏蔽迟到响应，区分「0 本词本」与「搜索无匹配」空态。④ **P2-3（跨标签页词本状态同步）**：`WordbookDetailPage.tsx` 监听 `useWordbooks()` 刷新，重命名时同步更新顶栏、仅浏览标签、批量工具栏与弹窗标题且不误切换学习本、不触发词表重查循环；跨页删除经 `getWordbook(bookId)` 核实不存在后立即清空旧列表、选区、选择模式与未提交批量意图并展示「单词本不存在」，区分加载中/读取失败避免瞬时空列表误判。⑤ **P3-1 / P3-3 / P3-4**：为共享 `Sheet.tsx` 增加向后兼容的可选 `busy` 属性，`WordbookPicker.tsx` 异步选择/新建及词本创建/重命名/重置弹窗在提交中阻止 Escape、遮罩点击与关闭按钮关闭（失败后恢复可操作且保留嵌套模态隔离）；`WordbooksPage.tsx` 新建词本后直接核对最新 `getActiveWordbook()` 而非提交前 `hadBooks` 快照（解决 0 本跨页并发建本后浏览对象错误），并记录提交时路由签名（`locationSignatureRef`），在途发生前进/后退或参数切换时迟到结果只关弹窗与提示而不拉回用户。验证：Vitest **48 文件 371/371 通过**（保留原有 361 项，新增 10 项可控异步竞态回归）、`npm run build`（四套 tsconfig + Vite + SW precache 13 项）通过、生产 PWA `wordbook-refinement.spec.ts` 双端 **16/16**（Chromium 8/8 + WebKit 8/8）、共享 `Sheet`/`WordbookPicker` 嵌套模态隔离 `phase5-ui.spec.ts` 双端 **6/6**（Chromium 3/3 + WebKit 3/3）、跨模块 `custom-word-save.spec.ts` Chromium **14/14** 及普通 Playwright `phase1-ui.spec.ts` **3/3** 全部通过（0 失败、0 跳过），失效操作逐值核对 13 表与持久代次零意外写入，合法批量写入逐表核对与确认对象完全一致。
- **阶段五第二批：单词本与词表信息架构及交互完善（分支 `ag/wordbook-ui-refinement`，基线 `d4ea4651546e9c3e5db134d13c89810f701bd218`）**：按产品盘点 §4.6 与原始设计稿重构 `/books` 与 `/books/:bookId` 单词本体验，完全复用既有词本、词表与批量写服务，未修改 FSRS-6、Dexie v3、备份格式 v4、13 张用户逻辑表、持久代次、公共接口、已验收统计模块或项目依赖。① **紧凑浏览选择器与状态区分**：移除 `/books` 顶部平铺多词本列表，改为单行紧凑「浏览词本选择器 + 新建词本」栏，默认浏览当前学习本，点击后通过 `WordbookBrowserSheet`（`>=5` 本启用名称搜索与独立滚动，打开时同步刷新跨页列表）切换浏览词本，原地更新 `/books?book=<id>` 减少重复导航层级且绝不自动修改 `activeWordbookId`；浏览非当前本时明确标注「仅浏览」与当前学习本名称，提供显式「设为当前学习本」按钮；保留 `/books/:bookId` 深链接、统计页跳转及重命名/复制/删除管理菜单；修复新建词本异步完成前离页触发卸载后导航的竞态（`aliveRef`）。② **紧凑双进度与分层筛选**：顶部紧凑展示词本名称、总词数、背诵进度及拼写进度，词表置顶首屏；保留导入（含单个手动添加、粘贴、TXT/CSV/JSON）、新建自定义词条、查词及批量选择入口；筛选优先展示「全部 / 已学习 / 未学习」三段主栏并直接复用 `WordbookStats` 准确计数，其余五项（「待复习 / 已熟练 / 未拼写 / 已拼写 / 拼写错误」）收纳至清晰可展开的「更多筛选」次级面板（深链接 `?filter=` 自动展开），仅对 `WordbookStats` 准确提供的「未拼写 / 已拼写」附计数，绝不为缺失字段的「待复习 / 已熟练 / 拼写错误」伪造计数；搜索结果清晰标注当前搜索匹配数与全本分类计数的口径区别；完整保留五种排序与升降序、分页及手机词条详情返回滚动恢复。③ **批量选择完善与严格隔离**：新增「全选当前已加载」「清空选择」及「已选 / 已加载 / 共匹配」数量与范围提示（明确标注未加载词条不自动纳入），批量复制/移动/移出/重置/指定词学习/提前复习/拼写均显式绑定来源词本、目标词本与持久代次（本轮不实现拼写状态重置），切本、搜索、筛选、排序变化或删除成员后彻底隔离选择状态；目标本选择器同步支持 `>=5` 本搜索与滚动。验证：Vitest **47 文件 361/361 通过**（保留原有 354 项，新增 7 项专题测试）、`npm run build` 通过、普通 Playwright **6/6 通过**、生产 PWA 回归 `wordbook-refinement.spec.ts` 双端 **10/10**、`phase5-ui.spec.ts` 双端 **20/20** 及 Chromium 关联跨模块回归（`phase4-integration.spec.ts` 2/2、`custom-word-save.spec.ts` 14/14、`spelling-ui.spec.ts` 4/4）全部通过，均 0 失败、0 跳过；纯浏览操作逐值核对 13 张用户逻辑表及持久代次零写入。验收记录与 22 张生产截图见 [docs/phase5-ui.md](docs/phase5-ui.md#阶段五单词本与词表信息架构及交互完善验收)。
- **PR #18 独立审查定向修复（分支 `ag/statistics-ui-refinement`，基线 `24b8d7530350ce70d9b1a5175c0ba8dc3a034905`）**：针对审查发现的 2 项 P2 和 1 项 P3 前端交互缺陷完成定点修复，未改动统计计算口径、FSRS-6、数据库、备份格式、公共接口、核心服务或依赖。① **P2-1（返回总览丢失时间范围）**：导航状态同时记录进入总览时的范围/指标/日期快照，页面内「统计总览」返回仅在状态未变化且来源为应用内总览时调用 `navigate(-1)`，子视图内修改范围/日期或直接深链接进入时改用 `replace` 清除 `view`/`tab` 返回当前最新范围并恢复总览滚动位置，不跳离应用；② **P2-2（趋势翻页与详情日期错位）**：取消与 URL 冲突的独立本地 `pageOffset`，由经日历合法性校验及区间夹紧后的 `effectiveDate` 统一推导 14 天窗口偏移，翻页同步将新窗口默认日期写入 URL（`replace`），点击「查看详细记录」显式传递当前明细卡日期，详细记录的翻页窗口、行高亮与巩固卡片展开全部锚定同一日期，并覆盖无效日期、零记录日期与跨日刷新；③ **P3-1（宽屏历史栈与触控尺寸）**：宽屏双栏切换右侧面板统一采用 `replace` 并保留窄屏导航来源状态（覆盖窄屏进详情→扩宽切换→缩窄返回总览闭环），将 `.inlineLink` 与 `.toggleChip` 最小高度调整为 `var(--touch)`（44px）并核验 320×568 零横向溢出。验证：Vitest **46 文件 354/354 通过**（新增 3 项定向测试）、`npm run build` 通过、Chromium 与 WebKit 生产 PWA `e2e/statistics.spec.ts` **双端各 12/12 通过**（0 失败、0 跳过，新增 PR #18 审查修复定向用例并逐值核对 13 张用户逻辑表及持久代次零写入）。
- **阶段五：学习统计模块信息架构与交互完善（分支 `ag/statistics-ui-refinement`，基线 `dbeb4f55cbd0e1cdb07b2429cb57813c4418c8b2`）**：按产品完整性盘点报告与设计原稿完成统计中心重构，将旧版单页后台式表格拆分为「统计总览 + 四个独立子视图」（详细记录 `view=records`、各词本进度 `view=books`、复习预测 `view=forecast`、累计学习历史 `view=history`）。完全复用既有 `getLearningStatistics` 与 `subscribeLearningStatistics`，未改动计算口径、学习日归属、FSRS-6、Dexie v3、备份格式 v4、公共接口或持久代次机制，不引入大型图表库或 UI 组件库。关键实现：总览采用 7天/30天/90天/全部 分段选择控件、区间去重四项摘要与连续学习、优化标签与未知时长视觉区分的单指标趋势柱状图、7天隐藏无意义分页、长区间 14 天分段导航与左右滚动提示、点击日期展示背诵/拼写/巩固/时长明细；详细记录按背诵/拼写/今日巩固分标签，拼写正确率统一附样本量（如 `80%（8/10 次）`）且无评分显示「暂无数据」，今日巩固改用按日展开卡片（默认突出有记录日期并支持切换查询零记录日期），并保留原逐日数量与有效时长明细查询；各词本进度区隔全局去重与单本进度，提供直达词表入口且不改变当前学习词本；复习预测支持未来 7/30 天及合计/背诵/拼写柱状分布图、点击查看当日预测与可展开精确表格；累计历史集中展示连续学习、累计背诵/拼写、口径区分与历史未归属时长（不伪造或估算缺失时长）。窄屏（`<960px`）采用独立二级视图并支持返回保留范围/指标/日期/滚动位置，宽屏（`>=960px`）采用总览+详情双栏，覆盖 320×568 至 1440×900 五种视口零横向溢出。登记两项只读快照既有边界（未改公共接口）：① `LearningStatisticsSnapshot.lifetime` 在非 `all` 范围下不单列全库可按日归属背诵时长（界面仅展示累计逐题拼写时长、全库未归属会话时长，并提供切换「全部」入口）；② `history` 无巩固区间去重词数与去重轮次（界面仅汇总可加项，逐日去重词数与轮次按日卡片展示，不简单相加）。验收记录与 27 张生产截图见 [docs/phase5-ui.md](docs/phase5-ui.md#阶段五学习统计模块信息架构与交互完善验收)。
- **正式交接与产品盘点（分支 `ag/design-handover`，基线 `5004460559ef86dbf0896aa5d02c8d255a7b57b6`）**：项目经理已审核接手报告，正式批准 Antigravity 接替 Codex 担任主要开发者（ChatGPT 担任项目经理与技术协调员，用户担任产品负责人）。已核实 PR #15、PR #16 均已合并，最新 main CI（`49483606820`）与 Pages 部署（`49483606767`）全部成功。本分支仅包含文档归档与盘点：归档 [DESIGN_HANDOVER.md](DESIGN_HANDOVER.md)、[WordFlow-UX.pdf](docs/design/WordFlow-UX.pdf) 与 [WordFlow-UX.html](docs/design/WordFlow-UX.html)（经 SHA-256 核验与原始交接包字节完全一致，不含隐私、密钥或未授权资料），同步 [AGENTS.md](AGENTS.md) 角色与必读交接说明，并输出全产品功能完整性与体验差距盘点 [docs/product-gap-analysis.md](docs/product-gap-analysis.md)（重点分析学习统计信息架构与拆页方案，将单独词本导出与学习记录导出明确归为原始遗留未实现需求）。未修改 `SPEC.md` 或任何产品代码，旧版界面描述冲突继续保留在本文件「待确认」中。
- PR #15 已结案并合并至 main，批准的 HEAD 为 `4eb3cbad316ceedaaf3d60e285f2f31785d140c1`，合并提交为 `e936f1df73ddc18455b2c6b7cfe25de6c2324cdd`。main [CI 49481741343](https://github.com/qingse138/WoldFlowr/actions/runs/49481741343) 成功，[Pages 49481741295](https://github.com/qingse138/WoldFlowr/actions/runs/49481741295) 构建和部署成功（部署 ID `8559540991`）。线上 Chromium 打开设置深链接返回 HTTP 200，构建标识与应用合并提交一致。
- 项目经理已确认嵌套模态修复。因用户额度限制，经用户明确授权取消最终额外独立复验。开发端双浏览器各 4 项 P1、各 6 项关联回归通过，逐值比对 13 表与持久代次。唯有主动保存、加入或评分才出现预期写入。首轮焦点断言失败及查词测试偶发异常见原报告和 PR CI。
- [PROJECT_HANDOVER.md](PROJECT_HANDOVER.md) 供 Antigravity 接手。本轮范围到首轮 UI 发布及交接为止。5C、最终主题、真机验收和技术债按交接文档登记。

- PR #15 于 2026-12-15 继续处理独立复验剩余的 P1-1 嵌套模态误写。基线 `4b7a514aa41bb06c63ed3d624923ff849f368977`。背诵抽屉、词条详情、Sheet 和确认框共用焦点隔离。子层关闭后按当前窗口宽度保留外层隔离或恢复双栏，删除完成时若原按钮消失则回到仍打开的面板。未修改已关闭的五项、公共契约、核心服务或视觉设计。
- 双端复现基线笔记误写，修复后原键序及背景坐标点击均保持 13 表、持久代次不变。Vitest 345 项和生产构建通过。首跑失败与复跑见[嵌套模态验收](docs/phase5-ui.md#p1-1-嵌套模态定向验收)。该条记录对应提交前的开发端定向修复。

- PR #15 从 `f60da4e` 定向修复 UI-P1-1、UI-P2-1/2/3、UI-P3-1/2。涉及窄屏模态隔离、恢复后预测状态、预测一致性、来源词本、重置词文案和设置返回。双端复现背景评分，修复后逐表对比 13 表及代次，并验证主动评分只提交一次。
- 用户已批准新增 `getHomeReviewForecast()` 和更新 INTERFACES.md。单事务固定时点、代次、日界、范围、成员和卡片。既有写入身份和存储保持不变。Vitest 增加 1 项至 345 项通过，生产构建通过。原有普通 Playwright 6 项通过。定向首跑、失败及复验见[定向修复记录](docs/phase5-ui.md#pr-15-独立审查定向修复)。完整 PWA 按提交单列结果。
- 保留统计详情同页跳转、预测成本、WebKit 偶发异常、真机验收和最终主题设计待办。

- 首轮 UI 第三批已实现背诵、拼写和独立巩固的专注布局。背诵词表在窄屏为抽屉，宽屏可收起，保留按展示操作隔离的发音反馈。拼写适配可视视口，未完成轮次可显式复用选项。修正巩固初读时退出短暂可点、临时提示遮挡评分和单词本重复标题。设计依据、数据口径、验收过程及 49 张生产构建截图见 [本轮说明](docs/phase5-ui.md)。
- 第二批提交前 Vitest 343 通过且构建通过，切本导入原失败用例单独复跑通过。第三批 Vitest 344 通过，构建通过。普通 Playwright 两次全量复跑各 6 通过。Chromium PWA 前两轮各 93 通过、1 失败，分别修正 c68e674 继续学习与 8ef536f 开始学习的历史页面定位后，第三轮 94 通过。以上无跳过。

- WebKit PWA 全量首轮 90 通过、4 失败、0 跳过。旧版按钮定位单独复验 1 通过。巩固退出和两项离线初始化超时定向复验 3 通过。两项离线资源准备超时原因未确定。本地保留六份历史产物，未提交产物或测试用户数据。

- 首轮 UI 第二批整合词本与词表，保留筛选和详情返回，设置按组展示并保留展开全部入口。统计趋势和区间摘要共用订阅快照，预测可切换前 7 天和完整 30 天。新增详情返回、图表和未知时长断言。
- 第一批最后一次 Vitest 342 通过、构建通过。第二批初跑 341 通过、1 失败，测试服务导入路径误带设置查询参数，类型检查也失败，已校正。Chromium 统计 8 通过、2 次 Vite 并行构建锁失败，单独重跑 2 通过。普通 Playwright 初跑 5 通过、1 失败，复核 trace 发现切换浏览词本时旧词表的导入按钮尚可点击，现先移除旧操作区，并核实新词本标题和导入目标。以上无跳过。

- 阶段 4B 随 PR #14 合入 b99b0280d27148a79142e3c611d28eb13466af18。首轮 UI 分支 codex/phase5-ui-simplification 从此开始。第一批按用户本轮确认的四入口顺序替换旧导航，统一编辑每日计划，首页按当前词本读取到期排序词表，跨本时复用统计的去重排程。拼写优先保留原断点及显式传来的训练配置。无新增持久化字段。
- 第一批构建首次因首页导入语法失败，修正后通过。Vitest 首轮 340 通过、2 失败，修订快照等待与总结按钮定位后 342 通过，Chromium PWA 拼写专项 3 通过，均无跳过。提交前复跑 341 通过、1 失败，补充等待保存关闭计划弹窗后再打开下一项。最终验证见后续记录。

- 阶段 2F 已随 PR #6 合并到 `main`（`c68e674`）。用户确认手机测试版 v0.2.0 已上线，iPhone 真机基础验收 23 项通过。
- 阶段 2G 已随 PR #7 合并并上线（`2fc2a99`）。用户报告 iPhone 真机基础验收 7/7 通过。实际恢复和重装后从文件恢复仍未进行真机验收。
- 阶段 2H 已随 PR #9 合并并上线（`d790364`）。阶段 3A 从这个提交开始，仅交付独立拼写核心与数据层。
- 阶段 3A 已完成独立审查，随 PR #10 合并至 `main`（`1d416a2`）。阶段 2I 从该提交开始。
- 阶段 2I 已完成独立审查，随 PR #11 合并及上线（`f3e81df`）。阶段 3B 从该正式基线创建 `codex/phase3-spelling-ui`，交付独立拼写前端供审查。
- 阶段 3B 已完成独立审查，随 PR #12 合并至 `main`（`9f6881d9a4617019d436e4ee092afb884428394a`）。Pages 工作流 `48930016254` 的构建和部署均成功。4A 从该提交创建 `codex/phase4-statistics`。
- 阶段 4A 已完成独立审查并随 PR #13 合并至 `main`（`8f23eb4d51bf62e5035c4e598bf8c051aacaeb3f`）。开工确认 main CI `48964253731` 和 Pages 部署 `48964253691` 成功，4B 从该提交建立 `codex/phase4-integration`。
- 阶段 2A、2B 核心学习服务及审查修复已随 PR #4 合并至 `main`（合并提交 `b8ff8dd`），207 项核心与阶段 1 前端自动化测试通过。
- 阶段 2C 正式学习界面和 2D 审查修复已通过最终独立复审，随 PR #5 合并至 `main`（`48d39d1`）。阶段 2F 从该提交创建 `codex/phase2-deploy`，交付手机测试版供草稿 PR 验收。
- 阶段 0 已通过独立复审和用户验收，PR #1 已合并，本地 `main` 开工时已与 `origin/main` 同步。原 Word 文档经逐段核对后完整转换为 SPEC.md，并独立提交。
- 阶段 1A 已实现词典和单词本核心服务，并通过独立审查、修复和复审，PR #2 已合并至 `main`（合并提交 `7093146`），82 项自动化测试全部通过。业务接口、错误和调用示例见 [INTERFACES.md](INTERFACES.md)。
- 阶段 1B 已完成正式前端界面与业务接口接入，并通过用户验收。PR #3 已合并至 `main`（合并提交 `fb78772`），阶段 1 正式完成。实施方案与结果见 [docs/phase1-ui-plan.md](docs/phase1-ui-plan.md)。
- 阶段 2 开发准备已完成。基于同步后的 `main` 创建 `codex/phase2-core`，锁定 `ts-fsrs@6.0.1`，核实类型兼容性与现有数据结构。准备结束后交由 Astra 接手阶段 2A，依据 [阶段 2 核心交接计划](docs/phase2-core-plan.md)。
- React、TypeScript 严格模式、Vite、HashRouter 完整阶段 1B 路由以及与环境变量联动的 GitHub Pages 子路径配置已就绪。
- Dexie v1 定义了 13 张表。背诵和拼写按同一 `WordId` 各自保存卡片和记录，成员关系用 `[wordbookId+wordId]` 复合主键。
- 当前时间由 `src/lib/clock.ts` 提供，界面层通过 `src/services/` 访问全部数据，未直接导入 Dexie 或使用 `localStorage` 保存设置。CI 在 PR 和 `main` 推送上运行测试和构建。
- 本地环境为 Git 2.54.0.windows.1、Node.js 24.16.0、npm 11.13.0。CI 使用相同的 Node.js 24 LTS 主版本。

## PR #1 审查核实与处理

| 审查项 | 核实结果和处理 |
| --- | --- |
| P1-1 | 原结构只有词典表。增设设备本地 `dictionaryImports`，记录版本和逐片检查点，词典行按版本隔离。分片写入与检查点同一事务提交，重试幂等。用户备份和恢复排除两张词典表。下载、续导调度、版本切换与清理留待阶段一。 |
| P1-2 | 原先的 `wordId` 是普通索引，允许多份笔记。改用 `wordId` 主键并保存 `updatedAt`。 |
| P1-3 | 原有 `WordId` 只约定为字符串。现按去除首尾空白、NFC 和保留大小写生成标识。小写键只用于匹配候选。精确同形的正式和自定义词条共享标识，内容与学习数据分别保留。无精确候选且存在多个大小写形式时报告歧义。 |
| P1-4 | 原会话已有队列和位置。补上范围、状态、更新时间、拼写训练模式和恢复索引，可定位最近的活跃跨本背诵或按起始单词本恢复拼写。 |
| P1-5 | 原配置把 Node 全局类型带进浏览器代码。分设浏览器应用、Node 脚本与构建配置、Vitest 测试三份配置，全部纳入构建。 |
| P2-2 | 原结构只保存当天计划。抽出 `DailyTargets` 供设置的默认目标和每日计划共用。 |
| P2-3 | 两套卡片原有独立的 `fsrs.dueAt` 索引，保留并实测。新增会话恢复与会话日志时间序索引，补充双卡隔离、笔记唯一性、会话恢复及词典事务测试。 |
| P2-4 | 原始 Word 文件此前未跟踪。补充根目录 Word 文件和本地 `private/` 的忽略规则，词典分片路径仍可追踪。 |
| P2-5 | 原 CI 只由 PR 触发，Vite 直接使用环境变量。增加 `main` 推送检查，规范化仓库子路径并保留本地根路径。 |
| P2-6 | 增加 `viewport-fit=cover`，在 AGENTS.md 中明确 Hooks、词典分片与其余静态资源的归属。 |

本次经用户授权修订尚未发布的 Dexie v1 初始结构。阶段 0 空壳未创建用户数据库。正式发布后的结构变更须追加版本迁移，并使用旧版数据验证。

## 阶段 0 验证

- PR #1 审查修复后，`npm test` 通过 5 个文件中的 17 项测试。`npm run build` 的三套 TypeScript 检查及 Vite 构建通过。已核对带冗余斜线的仓库子路径和默认根路径的构建资源地址，以及产物中的安全区 viewport。
- 初始化时已用 WebKit 的 iPhone 13 设备配置验证 `/WoldFlowr/#/` 的首次加载、路由初始化、资源路径和刷新。

## 阶段计划

| 阶段 | 范围 |
| --- | --- |
| 0 | 执行 SPEC 第十四节阶段一中的项目初始化，包括项目骨架、Dexie v1、公共类型、时钟、基础测试、PR CI 和协作文档 |
| 1A | 词典预处理与初始化导入、查词、自定义词条与笔记、单词本管理和全部导入方式 |
| 1B | Antigravity 接入词典、单词本、导入流程和底部导航 |
| 二 | 首页学习卡片、每日计划、词表、背单词、FSRS 接入、断点续学、学习总结 |
| 2F | 已上线的基础 PWA、离线使用、图标、GitHub Pages 部署及用户确认更新 |
| 2G | 数据备份与恢复 |
| 2H | 独立今日巩固核心 |
| 3A | 独立拼写核心及复习计划 |
| 2I | 今日巩固可用前端 |
| 3B | 拼写可用前端 |
| 4A | 学习统计 |
| 4B | 公共接口、核心业务和已接入功能综合验收 |
| 5 | 统一 UI 设计与替换，完成交互、性能、真机及更新验收 |

3A 完成后的开发顺序为 **2I 今日巩固前端 → 3B 拼写前端 → 4A 统计 → 4B 综合验收 → 阶段 5 统一 UI 设计与替换**。2I、3B 使用现有界面组件和样式接入已完成的核心，统一视觉工作留在阶段 5。每个核心模块完成后独立做集成验证。

## 阶段 1A 决定与验证

- ECDICT 采用明确允许随应用离线分发的基础版，固定在 `bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b`，早于上游另一次 AI 补译。保留原文 MIT 许可证、来源和处理报告，原始 CSV 位于本地 `data/raw/`。上游缺少逐条释义的来源记录。[来源和授权范围](public/dict/SOURCE.md)
- 默认裁剪得到 38,243 条词条、8 个分片，分片和清单合计 13,487,853 字节。使用同一原始 CSV 再生成后，10 个 JSON 文件的 SHA-256 与交付资产一致。CI 测试逐片核对清单、字节数、哈希和条数。
- 逐片核验 SHA-256，批量写入并原子提交检查点。更新在验证完整性后切换有效版本，再清理旧版。Dexie v1 的表和索引及 `src/types/index.ts` 保持原有结构。新增阶段 1A 业务接口和各服务的输入输出类型。
- 模糊搜索使用 Levenshtein 距离，按词长缩窄候选并分段运行，支持 3–48 个 Unicode 码点。返回上限默认 20，可设为 1–50。精确查找以原拼写优先；同大小写键中没有精确拼写且存在多个候选时交给用户选择。
- 未匹配词按首次输入的拼写保存为空释义自定义词，保留既有自定义释义、例句和笔记。同一事务内提交所有可确定成员；歧义项在用户选择后单独重试。新建第一本时自动选中，删除当前本时回退到最早创建的剩余本；目标本已有成员时，移动仍移除源本成员，保留其全局记录。
- `npm test` 通过 12 个文件中的 61 项测试（原有 17 项，加 44 项）；`npm run build` 通过三套 TypeScript 检查和 Vite 构建。另验证了 GitHub Pages 子路径构建。

### 桌面浏览器词典性能

在 Windows build 26300、Intel Core i7-13700H、15.6 GiB RAM 的本机，以 Edge 158.0.4370.61 无头模式、Vite localhost、全新浏览器配置和真实 IndexedDB 验证。导入全部 38,243 词约 4.79 秒，首次模糊查询 `dictinoary`（含建立内存检索键）为 273.4 毫秒。没有用户词条、单词本或学习历史。计时覆盖一次服务调用到结果返回，包括数据库读取。

| 查询 | 循环查询样本 | P50 | P95 | 最大值 |
| --- | ---: | ---: | ---: | ---: |
| 精确 | 30 | 0.6 ms | 1.0 ms | 1.6 ms |
| 前缀 | 30 | 2.4 ms | 4.5 ms | 15.2 ms |
| 模糊 | 30 | 11.2 ms | 16.9 ms | 84.8 ms |

每类循环六组输入，分别为精确 `dictionary / apple / abandon / collins / study / purchase`，前缀 `ap / stud / pr / bu / sc / trans`，模糊 `dictinoary / bpple / abndon / collns / stduy / purchsae`。前缀和模糊使用默认 20 条结果上限。真实 iPhone 的 300 毫秒目标仍待实测。

同一 Windows 环境的 Playwright 1.65.2（WebKit 27.2，iPhone 13 模拟配置）通过了生产骨架在 `/WoldFlowr/#/` 的加载和刷新。使用真实词典首片的 500 条记录作为冒烟样本，首次导入耗时约 7.93 秒，断开网络后当前标签页仍能查询 IndexedDB。全量导入在 45 秒的冒烟时限内未完成。PWA 安装和离线重启留待相应阶段。

## PR #2 审查核实与处理

| 审查项 | 核实结果和处理 |
| --- | --- |
| P1-1 | 旧实现逐条遍历背诵和拼写流水，也读取整张会话表。现用现有索引和批量键查询定位标识，流水查询按 `WordId` 跳过所有后续时间键。只检查仍活跃的会话队列；已完成会话中的历史标识可通过卡片和流水定位。仅存在于已完成队列且没有其他记录的标识不参与常规匹配，队列和删除引用保护继续保留。常见精确查词、添加和全精确导入使用较小的事务范围。需要检查历史候选时，在最终写事务中读取当前数据，支持跨连接及词典版本切换。Dexie v1 表、索引和 `WordId` 均沿用原结构。 |
| P1-2 | 旧导入占位会在同形内置词生效后仍显示「自定义」。详情和搜索摘要现在隐藏无用户编辑的同形占位，保留正式及真实个人内容。新增 `deleteCustomWord`，无引用时可清理误导入词；有有效同形内置词时仅移除个人词条；其余有引用时返回 `WORD_IN_USE`。保护覆盖其他单词本、卡片、流水、笔记及全部会话。 |
| P2-1 | 旧初始化重置进度时短暂清空 `activeVersion`，且更新失败与本地可用性共用失败状态。现在分别暴露本地可用性与更新进度。断网重试及更新失败时仍可查旧版；本地可用时返回 `ready` 加 `updateError`。可用性订阅观察跨连接激活。 |
| P2-2 | 旧导入会把未知多列 CSV 的释义也导入。扩展常见中英文表头识别，新增列预览、零基选列及表头选项。无法唯一判断时在任何写入前要求选列。默认严格 UTF-8，可识别 UTF-16 BOM 或显式选择 GB18030。 |
| P2-3 | 统一通过 `getSettings` 和 `updateSettings` 访问 IndexedDB 的同一条设置记录。增量校验和事务合并覆盖主题、发音等偏好，单词本选择继续由原有服务管理；设置记录可纳入以后统一备份。 |
| P3-1 | 维持当前词典存储和主键，保留 Windows WebKit 全量导入的既有验证记录。真实 iPhone 的全量初始化及查词耗时另行实测。 |
| P3-2 | 接口说明已注明空词性可隐藏。预处理沿用已有词性来源和未知变形代码的原样显示，无需重新生成分片。 |
| P3-3 | 本轮同步了接口示例、错误码及边界条件。页面实现和后续阶段的产品决策见下方待完成与待确认。 |

### 长期使用数据性能对比

同一台 Windows build 26300、Intel Core i7-13700H 机器上，使用 Headless Edge 158.0.4370.61 和真实 IndexedDB 对比 `2c10984` 与修复版。两版分别从新浏览器上下文导入同样的模拟数据，包含 4,000 个历史词标识（3,999 个成员加一个仅存在于流水的词）、24,000 条背诵流水、16,000 条拼写流水及 48 个内置词。每项操作执行 5 次，计时覆盖服务调用和数据库操作，种子数据及目标单词本的创建时间单独计算。

| 操作 | 修复前中位数 | 修复后中位数 |
| --- | ---: | ---: |
| 查找需大小写回退、仅存在于流水的词 | 918.6 ms | 6.2 ms |
| 添加一个已知内置词 | 990.1 ms | 1.1 ms |
| 导入 50 项，含 48 项内置拼写、一项历史词及一项未匹配词 | 922.5 ms | 16.2 ms |

自动化回归使用 4,000 个成员和 40,000 条流水，限制查询、添加和导入在测试组合中访问至多 128 个流水索引键。原 61 项测试的有效覆盖保留，并新增 21 项，共 82 项通过，生产构建通过。修改过的 CSV 测试明确指定原先应读取的列。另用 Edge 在已有小型本地词典时模拟断网，重试过程中仍可查询，更新失败后本地版本始终可用。浏览器耗时来自桌面模拟数据，真机仍需测量词典冷启动、长期学习后的查词与导入、断网重试和多标签页切换。

## 阶段 1B 决定与验证

### 已完成内容（分支 `ag/phase1-ui`）

- 累计完成 8 个开发与测试提交（`aa4e438`、`8a4be3d`、`12e6572`、`a6ba9a6`、`3789102`、`3fe5875`、`7b1a16f`、`d77d94b`），涵盖原生 iOS 风格青绿色视觉体系（浅色/深色/跟随系统、CSS Modules + CSS 变量、安全区域适配、移动端底栏与 ≥960px 左侧边栏）、公共组件库、核心 Hooks（`useSettings`、`useDictionaryStatus`、`useWordbooks`、`useSpeech`、`useDebouncedValue`）以及全部阶段 1B 页面：首页、查词页、词条详情页、自定义词条编辑页、单词本列表页、单词本详情与成员管理页、五种格式单词导入页、设置页。
- 修复前的 `a5f98ed` 验证通过 110 项单元及集成测试、生产构建和 2 项浏览器 E2E。27 张阶段初版截图保存在 `docs/screenshots/phase1-ui/`。

### 关键决定与未定义需求处理

- **设置单一数据源**：全部通过 `getSettings`/`updateSettings` 读写 IndexedDB，绝不写入 `localStorage`（已用单测断言）。
- **未实现功能隐藏**：底部导航本阶段仅显示「首页」「单词本」「设置」，首页仅展示当前单词本基础计数、切换与查词/导入入口，不显示拼写、统计、背单词、开始学习、每日计划及备份入口。
- **发音策略**：严格限定设备本地语音（`localService === true`），用户点击同步触发，不回退其他口音、不调用在线服务；无本地语音时明确提示。详情页点「英 / 美」仅朗读该口音，不修改设置偏好。
- **自定义词条与覆盖边界**：仅对已有自定义内容或无词典释义的词条提供编辑入口，不为内置词典词条提供覆盖释义入口；编辑模式拼写只读，保护 `WordId` 稳定。
- **导入结果和安全移出**：每份结果绑定开始提交时的目标本。导入中及结果页锁定选择器，离开路由后忽略旧请求响应。未匹配词仅通过 `removeUnmatchedImportWord` 移出，成员变更和占位清理使用同一事务。保存过的个人词、笔记、会话、学习数据及其他单词本引用均受保护。
- **多列 CSV 防误导**：无法唯一自动识别单词列时禁用导入按钮，必须由用户选列后才可导入；支持自动/有表头/无表头、逗号/分号/制表符分隔及 UTF-8/UTF-16/GB18030 编码切换。

### 阶段 1B 接管与最终审查

- 接管时工作区有 Carbon 留下的 22 个未提交修改文件。保留并验证了目标本绑定、空白笔记处理、词典刷新、防重复提交、编码布局、释义优先级和测试隔离；原 110 项测试覆盖完整保留。
- 确认早期的“读取详情后调用 `deleteCustomWord`”存在跨连接竞态。接管后补齐原子成员移出与占位清理，并验证并发保存释义、共享成员、学习引用和故障回滚。额外防止旧的释义编辑覆盖另一页刚保存的内容，清空或删除笔记时也会核对打开时的快照。
- 词典切换时刷新详情、查词与单词本已加载页，并保留草稿。成员分页与页面绑定，失效的歧义候选可重新选择或按原拼写导入，重复输入保留正确计数。
- 在 `a5f98ed` 的 WebKit 生产构建中复现跨本误删和隐藏空白笔记。修复后 `npm test` 通过 22 个文件的 142 项测试，`npm run build` 通过三套 TypeScript 检查和生产构建。构建提示主 JS 约 501 kB，gzip 后约 155 kB。
- Playwright 覆盖两项 P1、移动端编码控件、多宽度布局、离线查词及常规交互。Edge 覆盖真实词典导入与模糊查词。日常运行的截图写入 `test-results/`，27 张正式截图保留。

### 后续核心接口建议（供 Codex 参考）

1. **单词本内服务端搜索**：当前 `listWordbookWords` 仅支持偏移分页，前端在成员搜索时按每批 500 条拉取并过滤；词本达到数千词后，建议提供带关键词过滤的服务端成员分页接口。
2. **查询某词所属单词本**：当前缺少按 `WordId` 反查所属单词本列表的接口，词条详情页无法直接标注“已在哪些单词本中”；建议在阶段二词表或详情增强时补充。
3. **离线时读取本地词典条数**：当前 `DictionaryLocalAvailability` 仅暴露 `activeVersion`，断网且本会话未拉取 manifest 时界面无法获知本地词条总数（目前按约定隐藏不编造）；建议在 `dictionaryImports` 本地状态查询中暴露已激活版本的词条总数。

## 阶段 2 准备决定与验证

- `ts-fsrs@6.0.1` 是 npm 稳定版，附带 MIT 许可证，要求 Node.js ≥ 24。应用及测试 TypeScript 配置增加 `ESNext.Temporal` 以解析库声明。用 TypeScript 7.0.2 检查了实际导入，并在 Node.js 24.16.0 禁用全局 Temporal 的情况下验证了基于 `Date` 的 API。
- 建议阶段 2A 使用 v6 的 `DefaultScheduler({ version: 'FSRS-6' })`，以现有持久化字段承载卡片。库的默认 FSRS-7 需要额外的 `stabilityFast` 字段，模型选择和后续迁移边界见交接计划。
- `npm test` 通过原有 22 个文件的 142 项测试，覆盖文件与 PR #3 基线一致。`npm run build` 通过三套 TypeScript 检查和 Vite 生产构建，仍有原有主 JS 约 501 kB 的体积提示。

## 阶段 2A 开发记录

- FSRS-6 适配与学习日已完成。Date 调度显式关闭 fuzz，存储使用 v1 卡片字段。学习日按本地日历推移，重复时刻取首次日界线，缺失时刻按跳时长度顺延。适配层与日界线新增 11 项测试，全套 153 项通过，生产构建通过。WebKit 27.2 在禁用 Temporal 后成功运行独立打包的适配层、四档预览、评分、持久化还原和可提取性计算。

- 队列按学习日读取目标和分任务去重完成量，默认新词 20、复习 100。当前本新词按成员位置进入队列；跨本复习只纳入现存本成员，以精确到期时间筛选并按 FSRS 可提取性排序。主动提前复习单独选词。队列专项 5 项、全套 158 项和生产构建通过。

- 会话保存已评分前缀、待办后缀和位置。只剩同一个待巩固词时暂停，显式继续后可评分。事务在取得 FSRS 实例后重新读取最新状态，用现有流水主键识别重试，同一事务提交卡片、流水和会话。专项 17 项覆盖跨日、换本、成员与范围变化、保持率在初始化期间改变、并发评分、故障回滚和背诵/拼写隔离。全套 175 项及生产构建通过；WebKit 27.2 双标签页提交同一评分，刷新后仅有一次推进。

## 阶段 2B 开发记录

- 每日背诵目标使用现有学习日和去重流水。新增按日读取与分别编辑新词和复习目标的服务。调低目标后保留超额完成量，当天的拼写目标原值随记录保留。复用既有设置服务；编辑可绑定显示时的学习日，跨过日界线时提示重新读取。
- 指定词按选择顺序学习、到期复习或提前复习。指定词会话复用评分与恢复事务，独立于普通断点和每日新词／复习额度。未评分词按最新卡片判定任务。单次评分累计的前台停留时长最多 60 秒。
- 首页读取当前本进度、全局每日计划、按实际候选计算的可学习数量及当前范围可继续的普通断点。总结按会话统计实际任务、各档评分、用时和剩余项，跨日会话保留累计时长。单词历史使用背诵和拼写各自的索引按时间倒序分页。
- 完整词表对当前本先搜索、筛选和排序，再返回当前页与命中总数。默认导入顺序使用成员索引分页。背诵熟练度以 FSRS `review` 状态为口径，待复习独立取精确到期时间，拼写状态直接读取独立卡片。
- 词表复用批量复制、移动与移出成员服务。背诵重置先预览受影响的跨本成员和未评分项，再接受明确确认。同一事务清除确认范围内的背诵卡并移除待办项，保留已评分流水、历史会话、拼写卡与记录及个人内容。若其他页先修改卡片、跨本成员或相关待办，需刷新预览。
- 日计划 `eb1e0b2`、指定学习 `a909ab8`、首页／总结／历史 `7460d8e`、完整词表 `d5d6b79`、确认式背诵重置 `e21b840` 已分别提交。沿用 Dexie v1、原持久化类型和阶段 2A 的 FSRS-6 调度与原子评分。新增 18 项回归，保留 175 项基线测试。
- `npm test` 通过 30 个文件的 193 项测试，`npm run build` 通过三套 TypeScript 检查及 Vite 构建。主 JS 约 501 kB，仍有既有体积提示。`npm run test:e2e -- --project=webkit` 通过原有 3 项生产构建界面测试。既有 FSRS 冒烟在 WebKit 27.2 禁用 Temporal 后通过，两标签页提交同一评分只写入一次。
- 2B 服务在独立生产格式模块的 WebKit 27.2 冒烟通过。第一个标签页以零日额度完成指定词评分，第二个标签页从真实 IndexedDB 读取暂停断点和跨本重置范围。确认后会话待办清除，历史仍可读，日计划完成量仍为零。

## PR #4 审查核实与处理

| 审查项 | 核实结果和处理 |
| --- | --- |
| P1-1 | 原队列在额度为零时提前返回，并过滤当天已计入的到期复习词。普通队列和断点现在共用到期、任务归属及额度判定，首页与总结在同一事务中使用该学习日的计划快照。当前卡片处于当日普通新词的学习阶段时，到期仍归 `new`；已计入的到期 `review` 可继续，两者都不重复扣额度。指定与提前评分独立，跨本开关扩大到期范围，跨日的自然到期按新学习日分配。Again 会话内的间隔重现保留原任务，另一个会话改动卡片后重新核对到期。 |
| P2-1 | 原 `done.new` 去重过滤掉没有已学卡片的重置词。现在当前卡片决定未学状态，`done.new` 仅决定是否需要新词额度。重置确认、跨本保护、事务和历史保留沿用原实现。 |
| P2-2 | 词条查询新增 `recallCard` 与 `spellingCard`，与两个分页在同一只读事务内取数。跨连接重置后，背诵卡为空，拼写卡与两类流水保留。接口说明已同步。 |

- 任务归属使用当日流水的来源和当前卡片的首次学习时间。不同来源的新词流水若落在同一毫秒，现有流水无法区分先后，后续自然到期按普通复习判定。FSRS-6 默认步长及 Dexie v1 表和字段沿用原约定。
- `npm test` 通过 31 个文件中的 207 项测试。保留原 193 项的有效覆盖，新增 14 项回归，覆盖真实步长、同日去重、跨日跨本、来源与重置边界，以及首页、断点和总结一致性。`npm run build` 通过三套 TypeScript 检查与生产构建，主 JS 约 501 kB，仍有既有体积提示。
- Windows WebKit 27.2 禁用 Temporal 后通过 4 项真实 IndexedDB 专项验证，覆盖 Hard/Good 分钟级巩固、Again 重学与重开、跨标签页重置及书本／学习日／来源边界。原双标签页重复评分冒烟和 3 项 WebKit 生产构建端到端测试均通过。

## 阶段 2C 决定与验证

### 已完成内容（分支 `ag/phase2-ui`）

- 按模块顺序分步实现并提交：
  1. **首页正式学习卡片与每日计划**（`HomePage`、`format.ts`、`Icon.tsx`）：接入 `getHomeLearningData`、`updateDailyRecallPlan`；展示当前单词本下拉切换、词表入口、学习百分比、已学习/总数与确定态进度条、今日新词与今日复习独立编辑目标（调低不清除已完成记录、处理 `study-date-changed`）、实际可学数量及继续巩固状态、严格依据服务 `action` 控制「开始学习 / 继续学习 / 暂无任务」；正常非空首页移除重复的「导入单词」按钮，空词本与无单词本状态保留必要引导；卡片下方采用简洁双列功能入口。
  2. **背单词页面与前台计时**（`RecallStudyPage`、`usePresentationTimer`）：接入 `startRecallSession`、`getRecallSession`、`resumeRecallSession`、`rateRecall` 与 `getWordDetails`；默认隐藏释义，点击后展开中英文释义、词性、词形变化、考试标签与「我的笔记」；四档评分（不认识 / 模糊 / 认识 / 熟练）展示服务返回的真实 FSRS 预览间隔；提交期间同步加锁防双击，严格透传服务生成的 `operationId` 并在评分后重读会话；通过 `src/lib/clock.ts` 与 `visibilitychange` 统计前台展示时长并交给服务执行 60 秒上限与原子累计；处理 `awaiting-continuation` 显式「继续巩固」（禁止自动循环）、中途退出/刷新断点恢复、`stale-operation`、`settings-changed`、`book-changed`、`scope-changed`、`book-deleted` 及 `completed`。
  3. **完整词表与单词详情历史**（复用升级 `WordbookDetailPage`、`WordDetailPage`）：词表切换至 `listLearningWords`，支持搜索、8 种状态筛选（同步 URL `?filter=`）、5 种排序与升降序、分页与跨词本/跨筛选异步请求竞态防护、多选批量复制/移动/移出、指定词学习（`startSelectedRecallSession`）、主动提前复习（`startRecallSession(bookId, earlyWords)`）及确认式背诵重置（`previewRecallReset` / `resetWordRecall`，展示受影响的共享词本与活跃待办、`preview-changed` 强制刷新重确认、保留历史与拼写数据）；单词详情接入 `getWordLearningHistory`，分别展示背诵与拼写状态、将 FSRS `review` 解释为「已进入复习阶段」（不暗示永久掌握）、折叠展示 FSRS 参数并支持分页历史流水，卡片为空时即使存在历史流水也明确显示「未学习」。
  4. **学习总结与学习设置**（`RecallSummaryPage`、`SettingsPage`）：总结页接入 `getRecallSessionSummary`，展示本轮新学/复习数量、四档评分分布、实际前台用时、未完成待办与当天剩余计划，明确区分本轮会话完成与全天任务完成；设置页新增 FSRS 期望记忆保持率（80%–95%，默认 90%，说明仅对后续评分生效不立即重排）、学习日切换时间（默认凌晨 04:00）与「复习所有单词本的到期单词」开关，全部经 `updateSettings` 持久化至 IndexedDB 且不写入 `localStorage`。
  5. **未实现功能继续隐藏**：阶段 3 拼写训练/加入拼写练习/拼写状态重置、阶段 4 学习统计页与备份恢复入口均保持隐藏；底部导航保持「首页｜单词本｜设置」。

### 关键决定与未定义行为处理

- **零额度到期巩固**：首页主学习按钮完全由服务 `action` 与 `available` 决定，不在前端根据 `plan.remaining === 0` 禁用；当日目标满额但仍有已学词到期巩固时，仍可继续学习并标注「到期巩固 X」。
- **非当前词本发起指定词学习/提前复习**：因核心服务校验会话起始本必须为当前活跃词本，前端在浏览非当前词本并点击「学习所选」或「提前复习」时，先弹出确认窗询问是否切换为当前词本并开始学习（保留原词本断点）。
- **切卡防布局跳动**：在 `RecallStudyPage` 展开释义且词条详情仍在异步读取时，等待详情就绪后再渲染四档评分栏，避免移动端按钮下移造成误触。
- **共享配置最小变更**：仅在 `playwright.config.ts` 中将 `webkit` 项目的 `testMatch` 由 `/phase1-ui\.spec\.ts/` 扩展为 `/phase[12]-ui\.spec\.ts/` 以同时运行阶段 1B 与阶段 2C 端到端回归；未修改 `src/db/`、`src/services/`、`src/lib/`、`src/types/`、`scripts/`、`.github/`、`SPEC.md`、`INTERFACES.md` 或 `public/dict/`。

### 验证结果与代表性截图

- **单元测试与集成测试**：`npm test` 通过 **36 个文件 224 项测试**（保留原 207 项测试有效覆盖，新增首页学习与零额度巩固、前台计时 Hook、背单词流程与异常处理、完整词表筛选排序竞态与跨本重置、词条详情历史、学习总结与学习设置共 17 项前端专项测试）。
- **类型检查与生产构建**：`npm run build` 通过三套 TypeScript 严格配置检查与 Vite 生产构建（主 JS 约 619 kB，gzip 约 190 kB）。
- **Playwright WebKit 端到端验证**：`npx playwright test --project=webkit`（iPhone 13 配置）**4/4 全部通过**（含原 3 项阶段 1B 端到端回归及多宽度布局不变量检查，以及新增 `e2e/phase2-ui.spec.ts` 完整学习闭环、刷新/退出断点恢复、单字暂停继续、时钟推进零额度巩固、跨本重置确认、深色模式、学习设置持久化与 375/390px 布局校验）。
- **代表性截图**（8 张，保存于 `docs/screenshots/phase2-ui/`）：
  - `390-home-learning-light.png` / `390-home-learning-dark.png`（首页正式学习卡片浅/深色）
  - `390-study-revealed-light.png`（背单词展开释义与真实四档间隔预览）
  - `390-study-pause-light.png`（单字 `awaiting-continuation` 暂停继续态）
  - `390-summary-light.png`（学习总结页）
  - `390-wordlist-reset-light.png`（完整词表跨本重置确认）
  - `390-word-history-light.png`（单词详情学习记录与 FSRS 参数区）
  - `390-settings-learning-dark.png`（设置页学习设置深色）

## 阶段 2D 接管与审查修复（PR #5）

- Codex 接管 `ag/phase2-ui` 时保留了 Carbon 已提交的背诵修复 `88ddd0c` 和首页断点查询的三个未提交文件。以 `f4bac66` 为审查修复基线。
- 模块一复验词条就绪和展开状态绑定、A/B 及 A→B→A 请求隔离、评分已保存后的独立重读、计时与断点。
- 模块二沿用只读断点查询，首页隔离切本和迟到响应，前台每 30 秒及重回前台刷新。计划草稿绑定学习日。首页可凭原 ID 继续指定词或提前复习，跨本续学复用切回原本的确认提示。完成时全量 232 项和生产构建通过，新增 WebKit 用例直接从 IndexedDB 核对评分词及会话 ID。
- 模块三按词本和查询绑定词表选择，读失败时停用批量操作。重置预览列出实际词名，查询变化时关闭确认，服务返回 `preview-changed` 时重新确认。待复习分页重新读取当前前缀以跟上到期变化，已到期词保留日期。词详情展示并分别分页背诵、拼写流水。全量 237 项和生产构建通过。
- 模块四按会话状态说明总结能否恢复。卡面和按钮共用当前操作的释义展开，发音保持独立。背诵和词详情的长音标可换行，词表筛选触控区至少 44px。375/390px 浅色及深色 WebKit 专项验证通过。
- Codex 统一接管开发、修复、测试和交付。AGENTS.md 保留界面经服务访问数据、公共接口确认、分支、测试和阶段要求。SPEC、FSRS 算法及 Dexie 表结构沿用原版。
- 最终 `npm test` 通过 36 个文件的 239 项测试，包含 Carbon 接管时的 227 项及 12 项新增回归。生产构建通过，主 JS 约 630 kB，有既有的 500 kB 体积提示。完整 WebKit E2E 5/5 通过。
- 仓库外原背诵故障复现脚本按修复后的期望重跑，9/9 通过。WebKit 真实 IndexedDB 核对评分写入当前词和原会话，重置仅操作已确认词并保留历史。拼写和背诵历史独立分页，待复习列表跨到期时间加载完整。

### P2-2 独立复审修复

- 回前台立即使旧首页快照失效。同一上下文的在途读取完成后合并补读，旧响应不更新界面。保留 30 秒前台轮询和后台跳过轮询。词本身份核对前或读取失败时，开始和续学入口不可用。
- 开始学习和快捷入口均传入首页所见词本的 ID。普通续学先核对原会话。核心确认当前本已变更时留在首页提示并重读。
- 原独立复审用例通过，新增 4 项回归，保留原 239 项覆盖。全量 243 项和生产构建通过，相关 WebKit E2E 2/2。双标签 WebKit 使用真实 IndexedDB 核对旧读取落地、点击前瞬间外部切本、普通启动与原会话续学。

## 阶段 2F 手机测试版

- SPEC 第十二、十四节提前安排基础 PWA、应用图标、GitHub Pages 和软件更新。Pages 只接受正式仓库的 `main`，发布前运行 Vitest、仓库子路径构建和 Chromium PWA 专项。发布使用 GitHub 官方 Pages Actions，串行排队并在部署前核对远端主分支提交。
- 软件版本从 `package.json` 读取，首个测试版定为 `0.2.0`，Pages 构建标识使用完整 Git SHA。继续使用 HashRouter。应用清单和 Service Worker 固定使用 `/WoldFlowr/` 作用域。
- Service Worker 预缓存 13 个应用资源，约 751 KiB。缓存范围排除 ECDICT 清单和分片，继续使用原有 SHA-256 校验、分片断点、事务与有效版本切换。界面同时确认应用缓存和有效本地词典后才显示完整离线可用。
- 新版资源校验完成后等待确认。用户可在设置中推迟或确认更新，正在保存、导入或评分时保留操作。确认后只重载该标签页，其他标签页继续当前页面。Service Worker 保留上一套应用资源以支持旧页面，缓存清理独立于 IndexedDB。
- 本轮沿用数据库名、表结构、公共类型和 FSRS 调度。备份与恢复留待下一阶段授权。测试版仅用测试词本。
- Vitest 原有 243 项通过，仓库子路径的生产构建通过。主脚本约 638 kB，Vite 的 500 kB 体积提示仍在。完整 npm 审计报告 PWA 构建依赖链的 4 项中危，生产依赖审计为 0。
- 原有浏览器 E2E 6/6 通过。PWA 专项 12/12 通过，包含 Chromium 和桌面 WebKit 各 6 项。回归对比了真实 IndexedDB 的跨版本数据，并验证飞行模式等效断网、旧标签页保持、缓存丢失后的恢复、错误分片隔离和 375/390px 的浅色及深色界面。
- Windows 桌面 WebKit 的全量词典冷启动超过专项超时。关闭 Service Worker 的本地开发验证在约 78 秒进入第 2 片，150 秒时已提交第 1 片。Chromium 与 Edge 运行 38,243 词全量用例，桌面 WebKit 的 PWA 专项使用真实 ECDICT 摘录。iPhone 上的全量耗时需现场测量。

### 阶段 2F 部署专项修复（PR #6）

- **P1 旧页面延迟加载失败。** A → B → C 连续部署时，只要站点仍有客户端，就保留已启用构建。旧页可以在断网状态下首次加载自己的 FSRS 模块并正常评分。
- **P1 等待缓存丢失后无法离线启动。** 手动和自然激活均校验候选文件。新版资源不完整时，使用最近一套完整、已启用且重新通过校验的入口与资源。设置展示实际备用构建，联网后修复并切换。
- **P1 创建词本中途更新。** `WordbookPicker` 将创建、刷新和回调纳入同一个写入保护生命周期。打开或重读背诵会话可能写回断点，现覆盖整个设置变更重试。查词快捷加入也补上保护。
- **P2 首装失败误报最新。** 手动检查重新解析有效注册并可重装。软件最新与离线就绪状态依赖正确控制器和通过校验的应用资源。
- **P2 慢安装完成失去提示。** 20 秒只结束界面等待，浏览器安装状态继续受观察。校验成功后自动显示新版。
- **P2 Web Manifest 缺少内容校验。** 生产构建用实际生成的 `manifest.webmanifest` 字节生成 SHA-256，并在安装和缓存验证时核对。
- **P2 同源根注册挡住项目注册。** 只接受准确匹配脚本 URL、作用域和实际控制器的注册。根路径应用可与 `/WoldFlowr/` 共存。
- **P2 失败安装占用上一个版本的位置。** 安装候选与已启用构建使用独立的状态。首次失败的候选缓存清理，未启用或已损坏的缓存不能作为离线入口。历史按成功启用记录查找。无法确认客户端时继续保留资源。
- 已复用独立审查的临时 `audit.spec.ts` 和其中的断流、替换资源、阻塞 IndexedDB 写事务、根注册和自然激活注入方式。新增 8 项问题专项和 1 项断点写回用例，每项在 Chromium 与桌面 WebKit 运行。原有用例继续覆盖真实 IndexedDB 的更新前后逐表比对。
- 本轮通过原有 243 项 Vitest、根路径与仓库子路径生产构建、原有浏览器 E2E 6/6、完整 PWA 专项 30/30。新版缓存丢失后的离线回退，以及第三版在本站无客户端时自然激活和回收最早的构建，也已在两个浏览器复跑通过。PWA 构建使用独立临时目录，原有浏览器回归使用 `dist/`。
- npm 审计复核显示 `vite-plugin-pwa → workbox-build → glob → minimatch` 构建链 4 项中危，运行依赖为 0。后续待兼容的上游修复发布后单独更新依赖，重验构建、资源哈希、安装、跨版本与离线恢复。

### 阶段 2F 二次复审定向修复（PR #6）

- **P1-1 Worker 重启后的版本一致性。** 导航在返回已验证的入口前，把浏览器客户端 ID 与所选构建的缓存标识写入当前作用域的独立 CacheStorage。Worker 重启后按该绑定和清单摘要提供资源。页面消息只用于补登先于 Worker 接管的页面。没有绑定时，多个构建的同名资源若存在不同摘要，拒绝猜测。新导航建立新的绑定，确认本站已无客户端时清理已结束页面的绑定。
- **P1-2 旧缓存兼容。** 固定复审方真实 `8ef536f` 子路径产物的缓存标识和全部 13 个文件的 SHA-256，包括旧 Worker 未做 SHA-256 校验的 Web Manifest。只有整套文件通过校验才可作为旧版入口。同一提交在临时目录重新构建时得到不同的脚本文件名和 Worker 哈希，本次兼容仅覆盖固定的复审产物，其他产物需联网更新。
- **P2 被取代的候选缓存。** 候选完整写入后登记为等待启用，成功启用后转入历史。在浏览器确认本站没有客户端、安装中或等待中的 Worker 时，使用作用域专属锁回收已被取代的候选。保留当前构建与必要的完整回退。无法确认时延后回收。早期版本留下且缺少候选记录的缓存继续保守留存。
- 复用审查方的整套缓存丢失及单个 FSRS 分块丢失注入。Chromium 使用 CDP 真正停止同一注册版本的 Worker，断言从 `stopped` 回到 `running`，再核对禁止发送构建提示的页面仍得到 A 的 Manifest。桌面 WebKit 复验同样的自然激活、并行 A/B 页面和摘要拒绝路径。真实旧产物用例通过 `WORDFLOW_8EF536F_DIST` 指向复审核对过的 `dist/` 运行。未提供该路径时跳过这两个产物专属用例。
- 原有 Vitest 243/243、生产构建和原有 PWA 30/30 通过。本轮新增 10 项 PWA 回归（两个浏览器各 5 项）。Chromium 20/20 与双浏览器版本绑定定向复验 4/4 通过。候选回收用例等待明确的 C 构建标识再关闭页面，逐表比对真实 IndexedDB 学习数据，并核对另一应用的缓存仍存在。

## 阶段 2G 数据备份与恢复

- 实际 Dexie v1 有 13 张表。JSON 备份用一个只读事务导出 11 张用户表，包含两套 FSRS 数据、评分流水、每日计划、断点与设置。词典和词典导入状态由设备保留。格式 v1 和数据库 v1 分开编号，SHA-256 覆盖头部、计数与记录。
- 校验阶段无副作用。检查表、字段、主键、词本成员、会话、评分和 FSRS 状态。允许历史仍引用已删除的词本或已重置的卡片，异机可恢复当前词典版本中没有的单词标识。恢复按原始记录替换数据，缺省设置仍由设置服务补齐。迁移入口按格式与数据库版本组合注册，无已发布的历史数据库结构可实测迁移。
- 用户保存保护快照并确认后，恢复事务在同一事务里核对当前 11 张表，再清空与写入。发现并发更改即生成新的保护文件，重新确认。写入失败整体回滚。恢复受 `app-writes` 保护，提交后重载应用的用户数据并通知其他兼容标签页。打开中的背诵路由返回首页，用户可继续恢复后的会话。
- 设置页提供完整备份、文件恢复、恢复预览、保护备份确认、上次备份时间、提醒间隔和持久存储申请。保存时间由用户确认，使用导出快照的时间。恢复原样保留文件内的 `lastBackupAt`。首页只增加到期提醒。
- 2H 今日巩固独立于 FSRS 到期调度，巩固操作不改写原有调度和流水。发音服务未来保留多种音源的接入能力。本轮记录上述原则。
- 本地 `npm test` 通过 261 项，保留原有 243 项覆盖并增加 18 项。生产构建通过，主脚本约 658 kB，仍有 Vite 体积提示。原有浏览器 E2E 6/6 通过。新增 Chromium 和桌面 WebKit 用例覆盖真实 IndexedDB 文件往返、最后一表写入失败、确认过期、更新保护和旧软件产物升级。完整浏览器回归结果随草稿 PR 交付。

### 阶段 2G 独立审查定向修复（PR #7）

| 缺陷 | 处理 |
| --- | --- |
| P1-1 | Dexie v2 原地迁移 11 张用户表并初始化持久代次。新版访问隔离的物理表，同名旧表承接旧 Dexie 降级重开后的访问。新版在取得业务状态时绑定代次，删除、导入、笔记、设置、评分、会话等在各自写事务内校验。恢复与推进代次同一事务，关闭广播仍隔离旧操作。 |
| P1-2 | 备份格式 v2 将自定义词条显式的 `undefined` 可选字段编码成 `null`，恢复还原为自有属性。缺失字段保持缺失。导出、校验及保护快照比较使用同一约定。 |
| P1-3 | 保留原会话缺失的背诵与拼写流水，包括 `legacy`，仍拒绝引用到现存异模式会话的流水。v1/v1 文件按原编号和摘要校验后进入当前校验。 |
| P1-4 | 使用锁定的 FSRS-6 稳定性边界和默认步长校验，拒绝稳定性 0.0005 的 review 卡片。以合法下界 0.001 恢复卡片后实际打开并评分。 |
| P2-1 | 验证未学与已评分卡片的首次学习时间状态、计数与 reps 一致性，完成会话要求队列耗尽且完成时间等于最终更新时间。保留中断会话、重置和删除词本后的历史。 |
| P2-2 | 导出对象绑定生成快照的代次。确认文件已保存时，在设置写事务内校验旧代次，避免改动后续恢复的数据。 |
| P2-3 | 恢复和写入状态监听器逐个隔离异常，已提交的恢复保留成功结果。界面同步失败单独提示。 |
| P3-1 | 设置备份时间区分加载中、读取失败、无已确认备份、已有已确认备份。 |

实际部署的旧软件产物取自 GitHub Pages 工作流 `48307739491`，提交 `c68e6744b43cbeadd69d2a458492bfc4109c3236`。浏览器测试用 `WORDFLOW_C68E674_DIST` 指向解包后的产物。旧版 Dexie 请求原生数据库版本 10 遇到 VersionError 时可无版本号重开，隔离依赖物理表名。新版升级若被旧连接阻塞或失败，页面暂停数据操作，提示关闭旧页面、更新后再试。

本地 `npm test` 通过 274 项，其中 13 项为这次修复新增，保留原有 261 项的有效覆盖。生产构建通过，单独复跑 `word-import.test.ts` 33/33 通过。完整浏览器及 CI 结果随草稿 PR #7 记录。

既有 Chromium Worker 重启用例记录同一版本的 CDP 停止及再次运行事件，避免 Worker 在两次轮询之间已重启而漏报停止事件。保留真实停止、再次运行和读取正确版本 Manifest 的断言。

### 阶段 2G 第二轮定向修复（PR #7）

- P1：实际部署构建 `c68e674` 的旧页可在上一草稿迁移后重开 IndexedDB，词本写入隔离表时仍会显示成功。新版 Worker 继续响应旧版的更新入口。新版界面等到旧客户端退出或载入兼容构建才打开 v1 的升级事务。判断覆盖后台和无响应客户端。Worker 使用持久封闭记录、旧导航客户端 ID 及同一 Web Lock 保护旧版导航和升级许可之间的竞态。没有可用的兼容缓存时，暂停离线启动并允许联网修复。
- Dexie 仍为 v2（原生版本 20）。v1 到 v2 保留全部已提交和实际完成的排队写入。11 张用户表复制、旧存储封闭和代次初始化使用同一事务。曾经迁移到旧草稿 v2 后落入隔离表的记录独立于正式数据，新版不会自动合并。浏览器从 Worker 以外恢复旧 HTML 的情况下，迁移后的旧版业务主键写入会被 IndexedDB 拒绝。
- P2：背诵卡恰好一次评分时，首次学习时间和最后评分时间必须一致。新增回归重算篡改文件摘要，验证校验拒绝且不会写入。真实首次 `Again` 卡片往返后到期仍归类为新词，当第二次评分遇到设备校时时也可恢复。备份格式保持 v2，沿用 v1 文件兼容路径。
- 本地通过 275 项 Vitest、6 项普通浏览器用例及 60 项 PWA 用例。PWA 使用实际 `c68e674` 和 `8ef536f` 产物，Chromium 与桌面 WebKit 各 30 项。`c68e674` 专项覆盖无响应旧页继续创建词本、导入与评分、排队写入、迁移注入失败、再次打开、离线缓存和旧代码绕过 Worker 后的拒写。

### 阶段 2G 最终发布决策与复验结果

- **正式升级路径。** 支持已部署的 `c68e674` 直接升级至当前 2G 版本，数据库由 Dexie v1 迁至 v2。备份格式保持 v2，兼容 v1 文件。`1b0c97c` 是未正式部署的中间草稿，超出正式用户数据库迁移兼容范围，不为它追加迁移。测试设备已有的隔离表记录须原样保留，禁止擅自删除或合并。
- **写入验收边界。** 用户接受页面被强制关闭时，尚未提交的 IndexedDB 事务由浏览器正常回滚。迁移必须完整保留已提交且已向用户反馈成功的数据。软件不得主动中断写入。更新应等待在途写入，仍有旧构建页面可能写入时延后迁移。
- **最终复验结果。** 在 `8c7e968` 的专项验证中，Chromium 与桌面 WebKit 都用真实 `c68e674` 验证了双页更新。旧页退出前仍可建词本、导入和评分，已提交的数据及完成的排队写入全部进入迁移后的数据库和完整备份。迁移失败原子回滚。重新打开、离线启动和旧缓存回退均有回归覆盖。迁移后，绕过 Worker 加载真实旧构建也无法写入旧表。单次评分的时间矛盾会被拒绝，合法首次 `Again` 卡片恢复后仍归类为新词，多次评分期间的时钟回拨可正常恢复。
- **自动化验证。** 275 项 Vitest、生产构建、6 项普通浏览器用例和 60 项本地 PWA 用例通过。远程构建和 Chromium 任务通过。远程的 4 项旧产物专属用例由本地双浏览器覆盖。[最终代码基线 CI](https://github.com/qingse138/WoldFlowr/actions/runs/48552593860)
- **iPhone 真机验收。** 用户报告基础验收 7/7 通过。实际恢复和重新安装后从备份文件恢复尚未执行真机验收。桌面 WebKit 的恢复结果仅计为桌面验证。
- **发布状态。** PR #7 已合并。`2fc2a99` 的 [Pages 发布工作流](https://github.com/qingse138/WoldFlowr/actions/runs/48556855448) 已成功完成。

## 阶段 2H 独立今日巩固核心

- 用户已确认新增巩固会话、评分记录及公共服务，采用 Dexie v3 和完整备份格式 v3。分支从已发布的 `2fc2a99` 开始，包含 MIT 许可证。
- Dexie v3（原生版本 30）在同一事务内复制 v2 的 11 张正式用户表及当前代次，建立两张空的巩固表，封闭 v2 的用户表及代次业务键。v2 迁移行为沿用原定义，支持 v1 经 v2 直接升级。词典及既有隔离记录保留。Worker 沿用 2G 的锁、客户端绑定及持久封闭状态。封闭版本随结构递增，旧构建退出前暂停迁移。
- 结构模块通过 276 项 Vitest 和生产构建。包括 v2 的逐表复制、保留代次、升级失败回滚和旧业务键拒写。
- 候选查询用统一学习日索引读取现有背诵流水，与当前本成员及尚未重置的背诵卡交集。当前本外的词不扩入范围，共享词的背诵评分可从其他本产生。普通、指定词和主动提前复习的有效评分均参与，提前复习计为复习。
- 今日巩固保存队列快照、当前顺序、重现状态、断点和独立评分。评分与断点在同一受代次保护的事务内更新。再次打开可发现原日断点，评分记录实际评分日。已完成的同日练习可不限次数重开。阶段 4A 可按实际评分日查询独立汇总。
- 完整备份格式 v3 在原保护事务中覆盖 13 张用户表。v1/v2 备份先校验各自的摘要，再补入空巩固表。设置预览明确提示旧文件全量替换会清空本机巩固数据，保护文件保留原数据。校验检查操作标识、断点、重现队列和时长与流水的一致性。
- 实际 2G 产物的 v1 旧表已使用保留主键。Dexie 比对已安装的 v2 时按这一物理结构描述旧表，原 v1 到 v2 升级路径沿用原注册。用例覆盖迁移等待、等待期间已提交的评分、旧文件恢复和封闭后拒绝离线回退到 2G。
- Playwright 通过独立测试打包注入公开服务，验证离线重开、两页共用断点、重复评分只写一次，以及前后背诵和拼写卡片、正常流水和每日计划逐条一致。测试工具不进入应用产物或导航。
- 完整 Vitest 执行 286 项，生产构建通过。浏览器专项通过 `npm run test:e2e:pwa` 执行，`WORDFLOW_2FC2A99_DIST` 指向 Pages 工作流 `48556855448` 的正式 2G 产物。沿用 `WORDFLOW_C68E674_DIST` 和 `WORDFLOW_8EF536F_DIST` 复验早期产物，预期摘要以 `legacy-shell.ts` 为准。iPhone 2H 验收留待真机。

### PR #9 独立审查定向修复

- P2-1 保持 Worker 切换许可为旧库迁移的前置条件。获准后用不指定目标版本的 IndexedDB 连接核实实际版本及物理表、主键和索引。空库探测回滚创建，遇到未识别结构时保留原库并暂停。Chromium 使用正式 `c68e674` 和 `2fc2a99` 产物复现并验证枚举持续失败时的升级，逐表对比用户数据、词典、导入状态及代次。也覆盖空库首次初始化、v3 离线重开和未知结构拒绝。
- P2-2 零评分巩固断点校验按原始快照核对待办词的相对顺序。`abandon`、`ability` 的反转样本及三词重排在重算摘要后仍拒绝。成员删除、卡片重置产生的裁剪与随机快照均可备份往返。
- 既有学习总结测试在评分控件就绪后推进模拟时钟，避免依赖 React 被动效果的调度时机。继续验证两词合计 10 秒及原有评分分布，生产计时逻辑沿用原实现。

## 阶段 3A 独立拼写核心

- 从已合并 PR #9 的 `d790364` 创建 `codex/phase3-spelling`。同提交的 [2H Pages 发布](https://github.com/qingse138/WoldFlowr/actions/runs/48725095810) 成功，站点入口返回 HTTP 200。
- 复用 Dexie v3 的拼写卡片、评分流水、学习会话和每日计划。3A 在会话和流水增加可选记录体，备份升级到格式 v4，历史 v1/v2/v3 备份原样保留既有拼写字段。
- 拼写仅写入自己的卡片、流水和会话。继续使用锁定的 FSRS-6、期望记忆保持率、Clock 和学习日。所有拼写写入绑定持久代次并接入 `app-writes`。首字母、长度和部分字母分别持久化。评分由核心产生，Again 或 Hard 归零，第三次连续 Good 取得熟练状态。
- 两种题型与五类范围可独立组合。普通每日训练先选到期词，再补未拼写词。目标修改保留背诵目标和已完成记录。全局卡片按词共享，切回起始本可以续练。移出成员时推进游标，删除起始本后保留历史。新的开始请求有独立 ID，重复调用沿用原轮次。
- 从既有发音适配中提取共享本地朗读服务，听写与现有设置使用同一英音、美音选择。独立 Playwright 入口注入公开服务，生产构建与导航中没有测试工具。
- 备份兼容实测包含 v1/v2/v3 合法拼写样本和 v4 往返。正式 2H 页面会拒绝导出或覆盖含 3A 拼写字段的数据库，旧保护确认同样失败且无写入。沿用原 PWA 更新入口和完整备份保护事务。
- 本轮测试覆盖真实数据库读写、获取提示后重开、并发重复请求、整笔回滚、跨学习日和独立调度。正式拼写入口、交互、真机发音及真机备份验收留待对应阶段。
- Vitest 308/308，包含原有 290 项，生产构建通过。常规 Playwright 6/6，含 Edge 全量 38,243 词词典验证。PWA 完整双浏览器运行 73/78 首次通过，使用 13 个摘要匹配的原审查 `8ef536f` 产物和修正的 IndexedDB 回滚断言后定向复跑 8/8，通过全部 78 个用例。也使用正式 `c68e674`、`2fc2a99` 和 `d790364` 产物核对历史兼容。

### PR #10 独立审查定向修复

- P1 的新版提交流水必须有有效拼写会话，并与已推进的断点一致。校验和幂等返回共用提交核对逻辑。新建会话遇到已有孤立流水占用 ID 时拒绝创建。既有历史流水原样保留。
- P2 的卡片按状态、连续次数和 `fsrs.reps` 交叉校验，允许历史评分缺失及设备校时。新会话复用正式入口的请求 ID 校验。手动队列保持规范化请求的相对顺序，允许候选过滤和限量。
- P3 的统计日期与备份共用同一日历校验，覆盖平年、闰年、月末、倒置区间和单日查询。
- 3B 接入时要成对保存操作 ID 和形成意图时的代次，恢复后重新形成意图。听写界面要处理发音启动后的异步失败反馈。
- 在 `22c405f` 上运行初始定向测试，10 个反例失败、1 个合法样本通过。修复后首轮全量 Vitest 322/322，生产构建通过。带正确 SHA-256 的反例在备份校验阶段被拒绝，目标 13 张用户表和代次均通过前后比对。保留 v1–v4 合法记录往返。
- Chromium 与桌面 WebKit 的定向浏览器回归首轮 8/8，包含真实 IndexedDB 拒绝重签名孤立流水、全表恢复、离线评分及回滚、正式 2H 产物与 3A 共存。此次本地浏览器验证使用定向用例集。

## 阶段 2I 今日巩固前端

- 首页新增独立入口。练习选择页按当前词本和学习日展示真实候选数，支持今日新学、今日复习、今日全部与词本／随机顺序。普通背诵与巩固复用学习卡、词条释义、本地发音、四档评分控件和布局。巩固页面直接调用服务，评分不影响正常 FSRS 复习计划或拼写数据。
- 断点按原词本和学习日显示。跨日仍能续练，评分计入实际学习日。切本时中止当前轮次的显示并保留原断点。若待办全部失效，由用户显式结束并查看已保存的评分。总结提供去重词数、评分分布、有效用时和开始新一轮。跨日新一轮按当天候选重新取词。
- 用户确认 `startConsolidationSession` 和 `startNewConsolidationRound` 增加可选请求 ID。同一意图保留原参数、ID 和数据代次。事务内检测重复创建，重试返回现有轮次。采用现有主键保存请求关联，Dexie v3 和备份格式 v4 兼容性已通过回归。
- Vitest 324/324，保留原 322 项，新增并发／迟到重试、请求冲突、旧代次拒绝及 v4 恢复回归。生产构建通过。新增真实浏览器覆盖首页到总结、离线启动与续练、重复点击、跨学习日及词本切换，并逐表检查普通背诵、拼写和每日计划数据。
- 常规 Playwright 6/6。PWA 相关回归覆盖 Chromium、WebKit 各 7 项，使用正式 2H 构建复验同库兼容。首轮 13/14，WebKit 的服务测试在离线重开时遇到 Worker 响应错误，原用例定向复跑通过。两项 2I 界面用例在两个浏览器均通过，包括会话存储写入失败后以原请求 ID 重试。
- iPhone 主屏幕模式、系统语音及真机验收留待用户验证。

### PR #11 独立审查定向修复

- 在 `7e79eba` 上复现三项问题。真实 IndexedDB 暂停评分写事务，触发前台补读后让断点写入失败。P2 将写入反馈绑定当前题或继续动作，只有重试、推进或离开对应断点才清理提示。评分失败时流水为零，断点保持原状。用户重试成功但重新读取失败时，界面仍提示操作已保存，重新读取即可恢复。
- P3-1 在同一个数据代次保护写事务内先核对请求 ID 对应的来源，再检查来源轮次是否完成。用 A 创建 B 后从未完成的 B 重用同一请求 ID 返回 `request-conflict`，库内仍只有 A、B 两轮。相同请求仍可重放，未占用 ID 与无 ID 调用保留原行为。
- P3-2 新建、续练、总结和再开一轮沿用同一个巩固历史项。从首页进入时按历史返回首页。直达轮次链接时，从巩固选择页返回固定回到首页。真实 IndexedDB 对比确认往返操作不改变会话或评分。
- 独立审查记录 WebKit 偶发离线导航失败，错误为 `page.goto: Response served by service worker is an error`，后续多次复跑通过。根因仍待确定，保留在 iPhone 真机验收和后续稳定性观察中。沿用原测试断言及 Service Worker 实现。
- 全量 Vitest 325/325，保留原 324 项，生产构建通过。原背诵 WebKit 回归 2/2。PWA 定向首轮 15/16，新增用例均通过。WebKit 完整流程一度在重载后通过脚本连点，随后等待释义超时。改用实际点击等待控件就绪，在同一事件内触发第二次点击，保留原断言，Chromium 和 WebKit 定向复验均通过。独立的 WebKit 离线导航用例额外连续复跑 2 次通过。

### PR #11 P2-NEW-1 定向修复

- 独立复验已关闭原 P2、P3-1、P3-2。本轮仅处理跨页拒绝评分后的反馈。
- 在 `ee46977` 用 Chromium 和 WebKit 复现。A 将单词评为 Again 后，保留旧题的 B 提交 Easy。服务以 `stale-operation` 拒绝，界面随后读取到新断点，按旧断点清理写入错误时一并清掉了冲突提示。
- 界面通过 `ConsolidationError.code` 将冲突与普通保存失败分开。普通失败继续绑定原断点。冲突在本轮内跨自动刷新保留，只有新写入意图或离开轮次后才清理。重新读取并核对数据代次成功后才显示已同步。写入成功后重读失败仍提示操作已保存，只需重读断点。
- 双页面测试逐表比较 B 提交前后的 13 张用户逻辑表，包含巩固会话与评分。拒绝后数据相同，最终只有 A 的一条 Again，`position = 1`。测试同时覆盖首次重读失败、后续前台刷新、显式继续、同档重放以及旧代次拒绝，原普通保存失败与手动重试断言保留。
- 基线直接同步反例 0/2，均在冲突提示断言处失败。修复后 `npm test` 325/325，`npm run build` 成功。`npm run test:e2e:pwa -- consolidation-ui.spec.ts consolidation.spec.ts` 首轮 16/16，Chromium、WebKit 各 8 项，均无跳过。
- WebKit 偶发离线导航错误和初始化超时根因仍待确定，继续列入真机验收与稳定性观察。Service Worker 和现有测试断言沿用。

## 阶段 3B 独立拼写前端

- 首页、底部导航和完整词表提供正式入口。训练设置显示当前词本、独立当日目标及完成量、真实候选数和续练列表。两种题型和五种范围可组合，支持正整数数量上限。词表批量选择带原词本、选词顺序和原数据代次进入手动模式。拼写设置可使用现有词本选择组件切本。
- 题面只展示释义或点击播放入口。候选缺少释义时可切换听写，题目生成后释义消失时展示核心提供的听写回退。发音复用设备本地英音、美音和共享发音 Hook，显示语音不可用、启动失败及启动后异步错误，重试发音只调用本地语音。
- 首字母、长度和部分字母从服务保存的提示记录恢复。反馈使用服务返回的原始答案、逐字符对比和 Again、Hard、Good 评分。当前浏览历史项保存反馈与原数据代次，刷新经服务确认断点已推进后继续显示反馈。下一题由用户显式打开。总结调用 `getSpellingSummary`，新一轮回到设置并预填原选项。
- 新建意图保存原请求 ID、词本、学习日与代次；提示和提交保存原队列项操作 ID 与代次。普通写失败可显式重试原请求，旧断点冲突提示在刷新后仍可见，写入后读取失败只重读。恢复通知会将拼写路由带回首页并重建数据状态。缺少跨页通知时，由原代次阻止旧写入，界面提供重新打开首页入口。
- 练习状态覆盖跨日续练、切本、成员移除、词本删除、额度耗尽及无候选。新建、续练、退出、答案反馈、总结及新一轮沿用同一浏览历史项。根目录 `playwright.pwa.config.ts` 仅扩充测试匹配，纳入正式拼写路由的浏览器回归。
- 首次全量 Vitest 通过 322 项，3 项阶段旧断言仍要求隐藏拼写入口。随正式入口更新断言后 325/325 通过，0 跳过。生产构建复验通过，仍有 Vite 主包体积提示。普通 Playwright 首轮 6/6 通过，含桌面 WebKit 和 Edge 全量词典，0 跳过。
- 拼写前端初轮 Chromium 专项通过 6 项、失败 2 项。随后双浏览器定向运行通过 2 项、失败 4 项，两轮均无跳过。修正了预置背诵计划、提示写入与退出导航的完成时机，以及词本选择控件的定位。带 4 套历史构建的完整 PWA 回归 112/112 通过，Chromium 和 WebKit 各 56 项，0 失败、0 跳过。新增 10 个正式界面场景在两端均通过，包含真实全量恢复、离线续练、异步发音异常、并发评分、写入故障和 13 张用户逻辑表核对。
- WebKit 已知偶发初始化超时及离线导航异常保留为后续观察，根因仍未确定。桌面浏览器使用模拟语音回调复验错误处理，iPhone 系统语音、主屏幕模式和离线重开仍待真机验收。阶段 3B 交付供项目经理核实和独立审查。

### PR #12 独立审查定向修复

- P2-1 经项目经理确认新增 `getSpellingRoundSnapshot`。一个只读事务同时校验原代次、实际断点、指定操作流水和结束总结。后续评分按队列位置判断，避免设备校时造成误判。浏览器历史和当前标签页只保存会话、代次、操作 ID，刷新时须两处匹配并通过真实数据库校验。显式继续清除定位。提交已保存但快照读取失败时，仅提供重读，暂不展示未经当次快照确认的反馈。
- P2-2 开始新读取即撤销冲突的“已同步”状态，保留操作未生效提示。只有最新请求确认代次和断点后恢复该文案。读失败时锁定旧题，保留普通保存失败、同一意图重试及已保存后只重读的路径。
- P2-3 听写和拼写答案的发音控件在 15 秒无终止回调后允许再次播放，覆盖设备本地语音启动及较慢词句的正常时长。正常结束或错误清理计时，离页或切题使旧回调失效，超时恢复不调全局取消。背诵中同一发音控件跨词复用导致旧错误传到新词的既有 P3 留待 4B。
- P3-1 逐键读取原生数字框的有效状态，提交时再次从真实输入控件校验。未完成指数、负数、小数、零及超安全整数均阻止创建。输入无效时保留最近一次有效数量的候选预览，合法正整数和真正留空沿用既有候选和开始服务。
- 原样读取独立脚本 `spelling-independent.spec.ts`。基线 Chromium 7 个反例全部失败，确认四项缺陷；先前中断的双浏览器基线运行还复现了 WebKit 的同步文案问题。修复后原脚本 Chromium 4 通过、5 失败、0 跳过。3 项历史反例先访问已移除的旧反馈内容、按钮或题号，2 项非法输入反例先要求显示按不限计算的候选数。原始脚本及其 SHA-256 保留。新增 9 个场景直接验证预期且在 Chromium、WebKit 首轮双通过。
- `npm test` 首轮 325/325，通过生产构建。 `npm run test:e2e:pwa -- spelling-ui.spec.ts spelling.spec.ts` 首轮 40/40，各浏览器 20 项，0 失败、0 跳过。对拒绝操作、无效反馈、异常读取、发音和非法数量输入读取同一真实 IndexedDB 下的 13 张用户逻辑表及代次；相对于对照快照均无意外写入。合法评分与计划操作沿用原表、事务与隔离规则。
- `npm run test:e2e` 首轮 6/6。 `npm run test:e2e:pwa -- consolidation-ui.spec.ts consolidation.spec.ts --grep '跨页过期评分|真实 IndexedDB 离线巩固'` 首轮 6/6。原独立脚本的 WebKit 二次读失败、听写无回调、离页后共享发音及同题口音切换 4/4。以上均为 0 失败、0 跳过。原脚本校验摘要为 `80bb4fb70d8bdcd689d2797e7be589a7b506c36114fc17a22305460454200ae5`。完整 PWA 匹配范围与历史用例保留。
- WebKit 历史偶发初始化超时及离线导航错误仍待定位。Vite 主包体积告警保留为技术债。iPhone 系统语音、主屏幕模式和离线重开仍列为真机验收项。

### PR #12 P2-1 只读快照边界修复

- 独立定向复验已关闭 P2-2、P2-3、P3-1，以及 3A 的操作 ID／代次绑定和听写异步失败两项接入风险。原独立脚本五项失败均经复验确认是旧测试预期失效，保留原脚本和复验证据。
- 已完成轮次在 `inspect` 中直接返回 `completed`，因此只按视图状态过滤反馈会漏掉已切本或已删本的会话。快照在原只读事务内复用设置，并为已完成轮次核对活动词本和原词本是否仍存在。失配时只返回空反馈，`completed`、实际总结、原会话及评分保持原值。未完成轮次继续由原状态检查判定，代次、身份和评分位置校验沿用原路径。
- 原 `spelling-proof.spec.ts` 脚本逐字节保留，SHA-256 为 `7564b88f78b03f0d3a7a897350e2fe50b152df40226816ccc9690604f8e33104`。基线在 Chromium 和 WebKit 各复现 1 项失败，两次均观察到切本、删本后仍显示旧反馈。修复后原脚本双浏览器 10/10，含缺失及不匹配流水、后续评分、旧代次和跳过未评分成员。
- `npm test` 325/325，生产构建通过。仓库内 `spelling-ui.spec.ts` 的已完成与未完成轮次词本边界定向回归 4/4。修复后浏览器首轮均无失败、无跳过。原脚本 32 次直接快照查询各只用了一个覆盖会话的只读事务，13 张用户逻辑表及代次均通过前后比较。仓库内用例也在切本、切回、删本写入完成后重新取基准，并确认已清除的反馈在切回及刷新后未重新显示。

## 阶段 4A 统计实现记录

- 只读快照在一个原生 IndexedDB 事务内读取数据代次、设置、当前成员、背诵和拼写卡片与流水、学习会话及巩固评分。成员、卡片、流水和会话沿主键索引分批读取，卡片在批次内与当前成员匹配，流水按保存的 `studyDate` 聚合。累计与连续学习访问全部有效背诵、拼写记录，巩固使用所选日期范围的索引查询。
- 当前各本进度按当下成员与卡片计算，多个词本共享词按 `WordId` 全局去重。累计历史包含已移出、删本及重置后保留的评分。评分次数与去重词数分别统计。提前复习包含在复习合计，并单列次数和词数。拼写沿用 `Again`、`Hard`、`Good`，正确率为 `(Hard + Good) / 评分数`，无评分时为空。熟练状态读取现存卡片。
- 最近 7、30、90 天含当前学习日，按保存的 `studyDate` 统计，并返回范围内的零记录日期。全部时间涵盖最早记录、当前日及因设备时钟可存留的更后日期，空档由趋势按实际零记录显示。连续学习按背诵与拼写有效评分的日期并集计算，当前连续段可结束于今日或昨日。今日巩固单独按评分学习日显示，轮次数为当天发生有效评分的轮次。
- 可按日归属的背诵时长只包含起始日与全部保存评分归属一致、评分数量与断点匹配且累计值在单题上限以内的会话。跨日或不完整会话的已知累计时长单列。拼写按有逐题时长的流水归属，历史会话中扣除已知逐题时长后的余额单列。缺失的评分时长显示未知，巩固单列。无结构、索引或备份契约变更。
- 到期预测读取当前成员已学或已练卡片的 `fsrs.dueAt`。已到期以读取时刻为准，其中学习日已过去的单列逾期。今天稍后到期与随后 30 个学习日分别展示。预测独立于每日计划额度。
- 项目经理已批准 `getLearningStatistics` 和 `subscribeLearningStatistics` 的只读签名与统计口径，已更新 `INTERFACES.md`。统计路由接入首页和底部导航，提供范围切换、零数据、加载、读取失败及重新读取。通过数据订阅和前台、学习日刷新读取最新快照。`playwright.pwa.config.ts` 仅增加统计回归的匹配项。
- `npm test` 336/336，保留原有 325 项。生产构建通过，主脚本 752.53 kB，gzip 232.10 kB。普通 Playwright 正式入口版 6/6。现有双浏览器 PWA 回归首轮 128/132、0 跳过，四个失败均为误用重建的 `8ef536f` 产物所致。找到与代码固定的 13 个摘要完全匹配的原审查产物后，包含兼容备份在内的相关定向复跑 6/6、0 跳过。
- 统计入口首轮双端 5/6，WebKit 的 6,000 词及 24,000 条流水场景在准备测试数据时超时。改用 1,000 词及 4,000 条流水后，WebKit 曾超过 15 秒读取预算。改成按现有主键索引批量读取后，WebKit 专项 3/3、0 跳过，性能场景从点击到统计呈现约 0.96 秒，准备数据时间单独计。Chromium 性能场景保留 6,000 词及 24,000 条流水。正式入口对照真实 IndexedDB 的 13 张逻辑用户表和代次，验证范围切换、失败重读、跨页评分、全量恢复与离线重开期间统计查询无写入。服务层另测原生只读事务次数和并发恢复快照一致性。
- 背诵发音跨词的既有 P3 留至 4B。WebKit 偶发初始化及离线导航异常、Vite 主包告警和 iPhone 真机验收继续保留。

### PR #13 首次独立审查定向修复

- P2-1 由原生事务中止被 `liveQuery` 的错误分支过滤引起。查询内部将成功或失败标记为结果，保留 Dexie 对已取消及被取代查询的过滤。当前读取失败时显示明确错误并使原快照失效，重新读取建立新订阅。原生产脚本在两端均复现旧版卡在加载、重读按钮禁用。复跑修复版时均出现错误与可用按钮，恢复读取后返回一条实际评分，所有用户表及代次一致。
- P2-2 由范围往返重新匹配旧 `range` 与 `revision` 引起。结果状态绑定到每次路由导航挂载，刷新有独立序号，离页与旧刷新在清理时取消订阅。原同活动本、无应用恢复广播的 7→30→7 反例在两端复现代次 0 的结果重显。修复后代次 1 的结果交付前保持加载，交付后显示 1 个成员，迟到的旧结果无影响。新增原生故障注入与主动延迟真实事务通知的双浏览器回归，覆盖浏览器前进后退、手动刷新重叠和重复进出。首轮迟到中止用例两端均失败，原因是测试只暂缓事务中止通知，关联请求错误先交付。两类通知同时暂缓后，相关 4 项复跑通过。
- P2-3 的慢路径来自 `studyDate` 索引逐条推进游标。范围不超过一批时从日期索引批读，密集范围按唯一主键续读有界批次并应用原日期闭区间，所有批次共用每日词与轮次集合。独立巩固查询与综合统计复用现有原生只读事务；在综合查询中仍只开一个原生事务。六档边界、日期范围外的 2,100 条记录、同日跨批、跨日轮次及校时由独立预期核对。FSRS-6、ts-fsrs 6.0.1、Dexie 结构 v3（原生 30）、备份 v4 和现有服务契约沿用。
- 使用原审查数据准备逻辑，每端准备一次相同的 1,000 个共享词和 4,000 条混合评分，连续测量三次纯查询及三次页面呈现。Chromium 数据准备 511 ms，查询 383/405/350 ms，呈现 825/846/832 ms。WebKit 数据准备 136,353 ms，查询 319/320/319 ms，呈现 821/826/819 ms。准备和呈现分别计时。每次纯查询都使用一个统计范围的原生只读事务，十三张用户逻辑表和代次前后一致。三次数据均计入；原独立脚本及日志保留在 `wf13audit`，本轮另外保存复验脚本与日志。
- 全量 Vitest 342/342，保留原 336 项。生产构建通过，普通 Playwright 6/6。最终 Chromium 定向 PWA 29/29，0 失败、0 跳过，覆盖统计、巩固、备份及历史产物兼容。最初统计专项 16 通过、2 失败、0 跳过，修正迟到错误注入后定向复跑 4/4。原 `cursor.cjs` 的 WebKit 全部时间查询从 15,151 ms 降至 183 ms，巩固游标推进由 1,000 降至 0，原聚合预期全部匹配。原审查目录 36 个顶层文件的摘要前后一致，历史 `8ef536f` 的 13 个固定摘要也通过验证。
- 缺失时长提示优化留至阶段 5，背诵发音跨词 P3 留至 4B。WebKit 第二次备份导出偶发超时的根因未确定，既有初始化与离线导航偶发异常继续观察。Vite 主包警告（主脚本 753.00 kB）和 iPhone 真机验收仍待后续处理。

## 阶段 4B 综合验收

- 从正式页面贯通词本、导入、个人内容、三个独立学习模块、统计、完整备份及跨日离线续练。所有用户数据对照 13 张逻辑表、记录内容与原生 IndexedDB 持久代次。重点验收同库并发、旧题失效、写事务回滚、已保存后仅重读及恢复后的跨页同步。矩阵、证据、测试结果与阶段 5 接入约束见 [4B 综合验收报告](docs/phase4-integration.md)。
- 修复背诵发音 P3。以当前展示的 `operationId` 管理背诵词卡和发音控件生命周期，复用既有发音回调清理。覆盖英美发音、同词操作身份变化、Again 重现、当前题失败及离页后的旧回调。
- 兼容验证使用实际留存构建。核对 `8ef536f` 的 13 个固定摘要，覆盖正式原生 v10、v20、v30 构建和旧备份格式，另接入实际 3B、4A Pages 产物验证同库兼容更新。阶段 4B 保持已确认的公共接口、FSRS-6、Dexie 结构 v3、原生 30、备份 v4 和更新协议。
- 另页删除目标词本会导致自定义词条保存成功、加入失败时反馈不完整。实际 4A Pages 与 4B 构建均已复现。项目经理确认后在 PR #14 定向修复，见下节。
- 本地首轮全量 Vitest 342/342、生产构建、普通 Playwright 6/6、Chromium PWA 80/80 和桌面 WebKit PWA 80/80 均通过，0 跳过。最终发音断言在 WebKit 全量及 Chromium 定向执行中通过。
- 验收交付止于 4B 草稿 PR，由项目经理复核与组织独立验收。WebKit 已知偶发异常、阶段 5 的体验与性能任务及 iPhone、iPad 正式真机验收见报告台账。

### PR #14 自定义词条部分成功 P2

- 区分词条失败、加入失败、加入成功及提交后词本读取失败。部分成功提供持续的结果和查看入口，后续加入由用户从词条详情选择。保持原目标、原代次和在途更新保护。展示结果和查看前核对持久代次，恢复后须重新核对并主动发起。
- 新增真实 IndexedDB 的定向浏览器覆盖，包括有广播和无应用恢复广播的三个写入边界。对照 13 表和持久代次。原反例按删本后快照比较，新增词条 1、成员 0，其他数据逐值相同。[定向复验记录](docs/phase4-integration.md#pr-14-自定义词条部分成功-p2-定向修复)
- 本地 Vitest 342/342、生产构建、普通 WebKit 3/3，Chromium 和桌面 WebKit PWA 定向各 20/20，最终轮次均为 0 跳过。原有 4B 组合与背诵发音 P3 回归在两个引擎通过。推进现有草稿 PR #14，等待项目经理核实及独立综合验收。

## 待完成

- 跨标签页界面刷新依赖兼容构建、同一存储分区与 BroadcastChannel。缺少界面通知的新版页面保留原代次，旧操作失败后须重新打开。
- 后续安排单独词本导出和学习记录导出。
- PR #18 已登记问题（8D-1 已修复，待独立审查）：
  - **STAT-P3-NEW-1**。父层已解析有效日期，旧的空日期分支无法定位。改为根据选中柱和图表可视区域定位，并在同一窗口和宽度的刷新中保留手动位置。
  - **STAT-P3-NEW-2**。`waitForReady` 过去只检查加载结束和按钮可用。现在按 URL 对应视图检查内容，失败时直接断言统计错误提示和旧内容消失。
- 阶段五第二批（单词本）只读统计边界登记（未修改公共接口）：`WordbookStats` 当前提供 `total / learned / unlearned / practiced / unpracticed`，不包含「待复习（`due`）」「已熟练（`mastered`）」「拼写错误（`spellingIncorrect`）」全本计数；界面按约定不伪造计数，若后续需要为这三项补充全本计数，须先经批准扩展只读接口。
- 阶段五第二批（单词本）批量写服务跨事务边界登记（未修改公共接口）：`copyWordbookWords`、`moveWordbookWords` 与 `removeWordbookWords` 按 `(sourceId, destinationId, wordIds, generation)` 执行，不携带筛选条件或学习状态前置令牌（区别于 `resetWordRecall` 的 `confirmation`）。前端在提交前对所有未提交意图执行同步集合/查询/代次/列表稳定校验并阻断过期意图；若已合法提交后另一标签页在事务执行前移除来源词本成员，服务端以 `missing > 0` 返回，前端已如实展示缺失数量与实际成功数量。若未来要求在复制/移动事务内强校验学习筛选条件，须另行批准扩展服务接口。
- PR #19 明确延期的非阻塞体验技术债（仅登记，本轮未做额外视觉重构）：
  - 320×568 极窄屏下批量工具栏纵向占高偏大。
  - 大量词本在选择器分批刷新进度时存在短暂缓存闪烁。
  - 浏览选择器直接转入新建词本弹窗后关闭时的焦点恢复瑕疵。
- 既有保留技术债台账（仅登记，阶段五第六批不修改前序已验收模块与核心接口）：
  - **SPELLING-P3-1**（**已正式关闭** — PR #26 独立复验通过并已合并至 `7822f7f7e23a4dc031e65d4823be3c25fdf66a17`，main CI `51315641588` 成功）：已完成拼写轮次在 `SpellingRoundPage.tsx` 中补齐 `wordbookId` 对账，首次 `SettingsProvider` 水合期间若发生他页切本或原词本删除，立即清除最后一题旧反馈并更新总结资格，同本正常完成保留反馈且切回原词本不复活已清除反馈，无意外写入。
  - **NOTE-P1-1**（**已正式关闭** — PR #25 独立审查通过并已合并至 `01d579d3b8a08ff867b954300189b14292ec7559`）：`saveWordNote` 已升级为同一 `runDataWrite` 写事务内基于完整快照的条件写入，`QuickNoteSheet` 与 `WordDetailPage` 已全面接入显式快照与冲突只读核对。
  - **PLAN-P3-1**（8D-1 已修复，待审查）。布尔状态无法判断目标是否仍有效。按提交字段核对，区分同日一致、部分变化、全部变化、跨日、代次变化和暂不可读，重读零重复提交。
  - **IMPORT-P3-1**（8D-1 已修复，待审查）。原选择回调没有校验页面会话。导入页在打开选择器时绑定页面序号，选择时复核存活状态、序号、操作锁和持久代次，保留已确认的在途写保护。
  - **8C-2 衔接已完成**。8C-2a 交付数据库 v4（`user4_*`/`runtimeState4`）、备份格式 v5、拼写与巩固轮次不可逆 `abandoned` 终态、未完成轮次只读查询与原子放弃公共服务、8C-1 阻断联动解除及 `7906c4a` 跨版本 PWA 隔离验证。8C-2b 正式管理入口、非当前本及残留断点管理、危险确认弹层及 8C-1 受阻引导已随 PR #29 合并。
  - **8C-2a 后续工程观察事项（P3-2C 登记，本轮暂不重构实现或调整 CI workflow）**：
    - 数据库迁移 `copyTableInBatches` 使用全表 `primaryKeys()` 产生的临时主键数组内存峰值；
    - 面向十万级以上大规模记录的未来迁移游标分页优化；
    - 真实 iPhone / iPad 低剩余存储空间下的 `v3 → v4` 升级性能与临界配额表现（待真机验收）；
    - 历史构建（含 `7906c4a` 及更早基线）跨版本迁移专项在 CI 中的常态化执行方案。
  - **NB-14 大规模历史评分索引查询待验事项（真机验收）**：针对 8C-1 `> 64` 批量目标在快照校验时扫描 `spellingReviews` `[wordId+reviewedAt]` 复合索引键（`.keys()`）的路径，项目经理裁定本轮不重构核心查询架构；Windows / Node + fake-indexeddb 补充实测 `50,000` 条历史评分下 100 词预览 `358.3 ms` / 重置 `333.3 ms`、`100,000` 条历史评分下 100 词预览 `688.0 ms` / 重置 `674.7 ms`（单目标 `<= 64` 走索引区间 `.count()` 仅 `2.5–3.7 ms`），零超时、零截断，真实移动端（iPhone / iPad Safari）在该历史规模下的内存占用与延迟表现登记至后续真机验收。
  - **8D-2 历史测试稳定性与后续覆盖缺口清单**（本轮不修复）：
    - `independent-data-export-review-fixes.test.tsx:153`（PR #26 独立审查期间发现）：默认并行全量运行时偶发等待「改用下载」超时，留待 8D 专项排查。
    - `search-word-detail-review-fixes.test.tsx:696` 偶发异步等待问题。
    - `wordbook-review-fixes.test.tsx:389` 的 `banana` 选择等待偶发超时，以及 `study-experience-refinement.test.tsx:627` 偶发等待问题。
    - WebKit 既有离线初始化、备份及巩固导航偶发超时。
    - 8B 部分测试标题与实际覆盖范围不完全一致，登记留至 8D 补齐永久回归。
- 阶段五后续待办：
  - **8C / 8D 及真机验收（保留）**：后续 8C、8D 事项及真实 iPhone / iPad Safari 与主屏幕 Web App 下的系统分享保存到「文件 App」、主屏幕 PWA 离线冷启动、卸载重装后的完整恢复、iOS 存储持久化实际表现及系统本地英美音语音包均留待后续批次与真机验收，桌面 WebKit 自动化不替代真机验证。

## 待确认

- 首轮界面按用户本轮明确要求使用学习、拼写、单词本、统计四入口。SPEC 仍记录原五入口及旧首页布局，留待后续文档统一，未修改 SPEC。首轮交付结论见本文件当前进度。尚未验收 iPhone 真机键盘、语音、分享落盘和重装恢复。未进入最终主题、图标、全局性能重构或正式发布。

1. 首页应遵循用户此前确认的双列卡片设计。本次 Word 文件没有嵌入首页参考图，进入阶段二完整首页学习卡片实现时核对已确认的设计稿。
2. 大小写歧义界面已实现候选单选与详情跳转（查词页与导入页均交由用户选择，绝不自动替用户决定）；是否额外引入将仅大小写不同的既有词条建立关联的功能仍待确认。
3. 单词独剩时的显式继续交互留给界面阶段，核心的暂停状态及 Again 后 Hard 继续排队已在 2A 落地。
4. 2B 的「已熟练」以已学习且处于 FSRS `review` 状态为准；首页和词表采用同一判定。「待复习」用精确到期时刻，和每日可参加的普通复习数量分别呈现。该熟练状态的中文展示随 2B 一同验收。
5. 真机性能验收需记录 iPhone 机型、iOS 版本、词典与用户数据规模，分别计时首次、后续查询及无精确结果的情况。未匹配自定义词后来变为仅大小写不同的内置候选时仍保留既有标识。
6. 背诵每日默认新词 20、复习 100。3A 沿用已有当日或默认拼写目标，均缺省时用 0。3B 已接入拼写目标与批量入口。拼写状态重置需另行确认接口及历史保留语义。
7. 阶段 1B 前端已按 3–48 码点模糊搜索、CSV 预览选列与编码选择、允许同名单词本及删除当前本自动回退的既有服务约定实现。进一步体验调整留待阶段 5。
8. 2A 已按精确查询时刻判定到期。跨日恢复保留起始日，新流水按评分时的日界线归属。起始本删除后保留断点及历史，后续界面需呈现对应状态。
9. 2H 中，同一词当天分别有新学和复习时可以进入两类筛选，各类内部和「全部」按 `WordId` 去重。历史按评分时保存的学习日读取。设备校时不追溯改写旧流水。重置后无已学卡片时不入选。重新学过后，当日保留的背诵记录仍可提供资格，因为现有背诵流水没有卡片重置代号。
10. 3A 的「最近拼写错误」取最新评分仍为错的词，按时间倒序。显式提交空答案视为拼错。提示未提交时保留在当前题，累积用时和连续正确次数在提交有效答案时结算。旧流水没有逐题用时和计划来源，保留其会话累计时间与评分，计划完成量从可确认来源的普通每日流水开始。
11. 当前持久数据只能精确归属符合 4A 约定的背诵时长和携带逐题时长的拼写流水。若后续要求完整归属新产生的跨日背诵用时，需另行确认最小逐题时长及备份兼容方案。
