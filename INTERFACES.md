# 界面层接口约定

界面层通过 `src/services/` 调用业务能力。持久化类型以 [src/types/index.ts](src/types/index.ts) 为准，服务的入参和返回类型由对应模块导出。公共类型变更经用户确认后，应在 PR 中说明并同步本索引。

## 公共类型索引

| 用途 | 类型 |
| --- | --- |
| 标识与时间 | `WordId`、`WordbookId`、`Timestamp`、`StudyDate` |
| 词典与个人内容 | `DictionaryEntry`、`CustomWord`、`WordNote` |
| 单词本与成员 | `Wordbook`、`WordbookMember`、`WordWordbookMembership`、`WordWordbookList` |
| 导入草稿核对 | `ImportDraftPreviewOptions`、`ImportDraftPreviewResult`（`src/services/import-draft-preview.ts`） |
| FSRS 状态 | `FsrsMemoryState`、`FsrsCardState` |
| 背诵 | `RecallRating`、`RecallCard`、`RecallTask`、`RecallReview` |
| 拼写 | `SpellingRating`、`SpellingStatus`、`SpellingCard`、`SpellingReview`、`SpellingTrainingOptions`、`SpellingCheckpoint`、`SpellingSubmission`、`SpellingRoundReview`、`SpellingRoundAnsweredItem`、`SpellingRoundMistakeItem`、`SpellingResetSource`、`SpellingResetRequest`、`SpellingResetAffectedWordbook`、`SpellingResetActiveSessionImpact`、`SpellingResetPreview`、`ConfirmSpellingResetInput`、`SpellingResetResult` |
| 每日计划与会话 | `DailyTargets`、`DailyPlan`、`LearningSession`（拼写分支支持 `status: 'abandoned'` 与 `abandonedAt`）、`LearningScope`、`SpellingMode`、`DefaultDailyPlanSnapshot`、`SaveDefaultDailyPlanInput`、`SaveDefaultDailyPlanResult`、`DefaultDailyPlanErrorCode`（`src/services/default-daily-plan.ts`） |
| 未完成轮次管理 | `SessionAbandonKind`、`SessionAbandonErrorCode`、`UnfinishedSpellingAvailability`、`UnfinishedConsolidationAvailability`、`UnfinishedSpellingSessionItem`、`UnfinishedSpellingSessionList`、`UnfinishedConsolidationSessionItem`、`UnfinishedConsolidationSessionList`、`AbandonSessionPreviewRequest`、`AbandonSessionPreview`、`ConfirmAbandonSessionInput`、`AbandonSessionResult`（`src/types/session-abandon.ts`） |
| 设置 | `AppSettings` |
| 完整备份与恢复 | `BackupTables`、`BackupPreview`、`BackupFile`、`ValidatedBackup`、`RestorePreparation`、`RestoreResult`（`src/types/backup.ts`） |
| 今日巩固 | `ConsolidationSelection`、`ConsolidationOrder`、`ConsolidationQueueItem`、`ConsolidationSession`、`ConsolidationRating`、`ConsolidationRoundReview`、`ConsolidationRoundWordItem`、`ConsolidationRoundRatingItem`（`src/types/consolidation.ts` / `src/services/consolidation-sessions.ts`） |
| 独立数据导出 | `WordbookExportFormat`、`WordbookExportField`、`WordbookExportOptions`、`WordbookExportPreview`、`WordbookExportResult`、`LearningRecordModule`、`LearningRecordsExportFormat`、`LearningRecordDatePreset`、`LearningRecordsExportOptions`、`LearningRecordsExportPreview`、`LearningRecordsExportResult`、`LearningRecordsJsonDocument`（`src/types/export.ts`） |

## 数据约定

- **词条标识**。用 `src/lib/word-identity.ts` 为首次保存的词生成 `WordId`。标识使用去除首尾空白、NFC 规范化后的原始大小写，以 `word:v1:` 为前缀。小写检索键用于查找候选。已有精确拼写优先，只有一个大小写候选时沿用该候选的标识和原始拼写，多候选且无精确拼写时报告歧义。成员、卡片、复习流水、个人内容及未完成会话中的标识仍参与匹配。已完成会话中的复习词通过关联流水参与匹配。
- **自定义内容与笔记**。正式词条和自定义词精确同形时可共享 `WordId`，各自内容分开保存。仅大小写相同时保留各自标识和记录，待确认关联方式。成员关系、背诵卡、拼写卡和笔记均使用持久化标识。笔记以 `wordId` 为主键，更新时保存 `updatedAt`。
- **词典与备份**。词典行使用 `[version+id]`，小写候选按 `[version+normalizedWord]` 查找。设备本地 `dictionaryImports` 保存当前有效版本、待导入版本、预期分片及已提交检查点。分片的数据和检查点同一事务提交。后续导入须在所有预期分片成功后切换有效版本。用户备份和恢复的表清单排除 `dictionary`、`dictionaryImports`，恢复用户数据时保留这两张表。
- **计划与会话**。设置中的 `defaultDailyTargets` 提供默认目标，`null` 表示尚未配置。`DailyPlan` 保存某个学习日的目标。会话保存起始单词本、学习范围、队列、位置、状态和更新时间，拼写会话另存训练模式。跨本背诵仍保留起始单词本，以区分当时选中的单词本与复习范围。

## 用户数据写入保护

- 从 `src/services/data-generation.ts` 导入 `getDataGeneration()`、`DataGeneration` 和 `DataGenerationError`。在取得业务状态或形成操作意图前读取代次，为表单、确认框、评分和异步流程保留原值。React 入口通过 `useDataGeneration()` 获取当前路由挂载时的代次。
- 将该代次作为业务写入函数最后一个参数。可选参数在代次之前时用 `undefined` 跳过。仍使用原先调用方式的客户端只兼容初始代次 0，写入在恢复后会明确失败。`getRecallSession` 可以隐式写回检查点，调用方同样需传入代次。
- 核心层使用 `runDataWrite(database, generation, tables, work)` 建立写事务，将元数据表与业务表锁在同一事务内，并在任何业务写入前核对代次。旧代次返回 `DataGenerationError` 的 `generation-changed`，不得用新代次重试旧意图。今日巩固、拼写和统计沿用此契约。
- Dexie v2 在同一升级事务内迁移 11 张用户表、初始化代次和封闭旧存储。数据库对象的逻辑表属性指向 `user2_*`。旧名称的空表保留索引并改用保留主键路径，旧构建重开数据库时使用原主键写入会失败。元数据 `runtimeState` 从各版本备份中排除。恢复成功时推进代次，写入失败时用户表及代次同时回滚。
- Dexie v3 的逻辑表指向 `user3_*`。升级原样复制 v2 的 11 张用户表和代次至当前存储，增加两个巩固表，同一事务封闭 `user2_*` 与旧 `runtimeState` 的业务键。词典表与既有 v1 隔离数据留在原处。当前 `runtimeState` 逻辑表指向 `runtimeState3`，仍从备份排除。Service Worker 沿用原锁和客户端绑定，持久封闭记录包含数据库版本。
- Dexie v4（原生 IndexedDB 版本 40）继续保持 13 张用户逻辑表与全部既有索引，当前物理表指向 `user4_*`，数据代次逻辑表 `runtimeState` 指向 `runtimeState4`（仍从备份排除）。升级在同一事务内按 2,000 条分批复制 `user3_*` 至 `user4_*`，逐表核对源/复制/目标行数与非零 `generation` 保真（绝不额外递增代次），并封闭 `user3_*` 与 `runtimeState3` 的业务主键，同时保留词典表、词典导入状态及既有 v1/v2 隔离存储。`initializeData` 检测到原生版本高于 `nativeDatabaseVersion`（40）或无法识别的物理结构时安全拒绝（返回 `'unavailable'`），绝不自动清库；兼容路径支持全新安装直建 v4 以及真实 v1/v2/v3 → v4 升级，Service Worker 沿用 `WORDFLOW_DATA_CUTOVER`（`sealedVersion: 4`）阻止旧版 v3 客户端并发写入或旧壳回退绕过。
- 旧库升级或数据库枚举失败时，页面先取得 Worker 切换许可，再通过不指定目标版本的连接核实原生版本、表、主键与索引。探测空库时会在创建事务中回滚，并在确认回滚后初始化。无法识别结构时暂停；探测不会写入用户数据。
- `initializeData` 在挂载业务界面前检查原生 IndexedDB 版本，实际 v1 须取得活动 Service Worker 的 `WORDFLOW_DATA_CUTOVER` 许可后才能发起升级。Worker 以 Web Lock 串行化旧版导航准入与切换许可，持久记录封闭状态及尚未解决的旧版导航。仍有旧构建或不能证明兼容的本站客户端时延后迁移。普通兼容更新沿用 `WORDFLOW_ACTIVATE_UPDATE`，不等待其他兼容构建关闭。`WordFlowSchemaCutover` 是 Worker 的内部元数据，不属于用户备份。

## 查词与个人内容

从 `src/services/dictionary.ts` 导入。

```ts
interface WordDetails {
  wordId: WordId
  word: string
  dictionary: DictionaryEntry | null
  custom: CustomWord | null
  note: WordNote | null
}

type WordLookupResult =
  | { kind: 'matched'; entry: WordDetails }
  | { kind: 'ambiguous'; candidates: WordDetails[] }
  | { kind: 'missing' }

interface WordSearchHit {
  wordId: WordId
  word: string
  translation: string
  phonetic: string
  isCustom: boolean
}
type FuzzyWordSearchHit = WordSearchHit & { distance: number }
interface WordSearchOptions { limit?: number }
type CustomWordInput = Pick<CustomWord, 'word' | 'translation' | 'definition' | 'phonetic' | 'partOfSpeech'>
type WordNoteInput = Pick<WordNote, 'text' | 'examples'>

lookupWord(word: string): Promise<WordLookupResult>
getWordDetails(wordId: WordId): Promise<WordDetails | null>
searchWordsByPrefix(prefix: string, options?: WordSearchOptions): Promise<WordSearchHit[]>
searchWordsFuzzy(word: string, options?: WordSearchOptions): Promise<FuzzyWordSearchHit[]>
saveCustomWord(input: CustomWordInput, expected?: CustomWord | null, generation?: DataGeneration): Promise<CustomWord>
deleteCustomWord(wordId: WordId, generation?: DataGeneration): Promise<boolean>
saveWordNote(wordId: WordId, input: WordNoteInput, generation?: DataGeneration, expected?: WordNote | null): Promise<WordNote>
deleteWordNote(wordId: WordId, expected?: undefined, generation?: DataGeneration): Promise<void>
deleteWordNote(wordId: WordId, expected: WordNote, generation?: DataGeneration): Promise<boolean>
```

- `lookupWord` 优先返回精确拼写，随后尝试唯一的大小写候选。多个候选时以 `kind: 'ambiguous'` 返回所有候选，界面应让用户选择具体的 `wordId`。已保存的成员、学习数据及个人内容中的标识也参与匹配。
- `getWordDetails` 按精确 `WordId` 查找。词典版本更新后，仍有本地记录的词可以只返回原拼写和现存个人内容。未知标识返回 `null`。词典释义和个人释义分别返回，词性为空、例句缺失或短语缺失时可隐藏相应栏目。
- 前缀和模糊结果默认 20 条，上限可设为 1–50。前缀匹配使用小写规范键，按规范键再按 `WordId` 排序。空前缀或超过 256 个 UTF-16 单元时返回空数组。模糊查询适用于 3–48 个 Unicode 码点，按 Levenshtein 编辑距离（含 0、1、2）、规范键和 `WordId` 排序。内置词典的检索键按有效版本缓存，按词长缩小候选范围并分段让出主线程。
- `saveCustomWord` 按精确拼写创建或整条替换同标识的个人内容，缺省的可选文本字段保存为空字符串。大小写或拼写改变会产生不同的标识。搜索摘要优先采用非空的个人释义和音标。未匹配词会生成空白占位。同标识的内置词可用后，占位在详情中显示为 `custom: null`，摘要中显示为 `isCustom: false`。用户保存过的个人内容仍独立呈现。
- 编辑既有词条时可将打开表单时的 `WordDetails.custom` 作为 `expected`。服务在同一事务内比较并保存。`null` 表示当前只允许没有个人记录或仅有导入空白占位。已变更则拒绝写入并返回 `CUSTOM_WORD_CHANGED`，应保留草稿并提示用户重新核对词条。省略 `expected` 时沿用原有的整条写入行为。
- `deleteCustomWord` 显式删除该标识的个人词条，成功返回 `true`，原先不存在返回 `false`。有同标识的有效内置词可供回退时，只移除个人词条。若只存在个人词条，且成员、笔记、背诵或拼写卡片和流水、任意会话队列仍引用它，则返回 `WORD_IN_USE`。导入结果页的占位清理使用 `removeUnmatchedImportWord`。
- `saveWordNote` 整条更新笔记和例句，以 `updatedAt` 记录更新时间。正文和例句会去掉首尾空白，空例句会过滤，两者均为空时返回 `INVALID_INPUT`。第三参数继续固定为 `generation?: DataGeneration`，第四参数新增可选 `expected?: WordNote | null` 用于同一 `runDataWrite` 写事务内的条件写入：
  - 省略 `expected`（`undefined`）：保持既有兼容写入行为；正式界面保存笔记必须显式传入有效 `expected`，不得因初始无笔记而传入 `undefined`。
  - `expected === null`：明确表示打开编辑时无笔记，仅当写事务内仍不存在笔记时创建，否则拒绝写入并抛出 `DictionaryError('NOTE_CHANGED')`。
  - `expected` 为 `WordNote`：同步校验 `expected.wordId === wordId`（不一致返回 `INVALID_INPUT`）并克隆快照防调用方在异步期间修改；在同一 `runDataWrite` 写事务内先校验持久代次，再读取当前记录并比较 `wordId`、`text`、`examples` 长度与逐项内容及顺序、`updatedAt`，一致才写入，不一致（含他页修改、同毫秒变更或已删除）抛出 `DictionaryError('NOTE_CHANGED')`，错误消息不携带私人笔记正文或例句。代次变化与笔记冲突同时存在时，对合法请求优先遵守 `runDataWrite` 的 `DataGenerationError('generation-changed')`。因不新增持久 `revision` 字段，若同代次下他页修改后又恢复为完全相同的文本、例句顺序及毫秒时间戳，该不可区分的 ABA 场景属于现有快照契约边界。
  - 正式界面（`QuickNoteSheet`、`WordDetailPage`）收到 `NOTE_CHANGED` 后须停止写入、只读重读最新笔记并顺序复核持久代次，保留用户草稿并由用户明确决定是否加载最新笔记，严禁自动读取最新快照后用新 `expected` 重试覆盖。
  - 清空已有笔记时用 `deleteWordNote(wordId, expected, generation)`，在同一事务内核对打开编辑或确认窗时的笔记快照（同样同步克隆防可变数组篡改）。已删除或原记录已不存在返回 `true`，内容已变更返回 `false`，保留现有记录。省略快照时沿用直接删除行为。
- `DictionaryError.code` 为 `INVALID_INPUT` 时应修正输入，为 `VERSION_CHANGED` 时可重试，为 `WORD_IN_USE` 时应向用户说明仍存在引用，为 `CUSTOM_WORD_CHANGED` 或 `NOTE_CHANGED` 时应保留草稿并引导用户核对最新内容。读写数据库异常通过 Promise 拒绝传递。

```ts
const lookup = await lookupWord('Us')
if (lookup.kind === 'ambiguous') {
  showSpellingChoices(lookup.candidates)
} else if (lookup.kind === 'matched') {
  showDetails(lookup.entry)
} else {
  showCustomWordEditor('Us')
}

await saveWordNote(selectedWordId, { text: '复习用法', examples: userExamples }, generation, initialNote)
```

```ts
await removeWordbookWords(book.id, [mistakenWordId], generation)
try {
  await deleteCustomWord(mistakenWordId, generation)
} catch (error) {
  if (!(error instanceof DictionaryError) || error.code !== 'WORD_IN_USE') throw error
  showReferenceMessage()
}
```

## 词典初始化

从 `src/services/dictionary-init.ts` 导入。

```ts
interface DictionaryImportError {
  code: 'network' | 'manifest' | 'shard' | 'storage' | 'environment'
  message: string
}
type DictionaryLocalAvailability =
  | { status: 'available'; activeVersion: string }
  | { status: 'unavailable'; activeVersion: null }
  | { status: 'unknown'; activeVersion: null; error: DictionaryImportError }
type DictionaryAvailability = { status: 'checking'; activeVersion: null } | DictionaryLocalAvailability
type LocalDictionaryStats =
  | { status: 'available'; activeVersion: string; entryCount: number }
  | { status: 'unavailable'; activeVersion: null; entryCount: null }
  | { status: 'unknown'; activeVersion: null; entryCount: null; error: DictionaryImportError }
type DictionaryImportResult =
  | { status: 'ready'; activeVersion: string; updateError?: DictionaryImportError; cleanupError?: DictionaryImportError }
  | { status: 'superseded'; activeVersion: string | null }
  | { status: 'failed'; activeVersion: null; error: DictionaryImportError }

interface DictionaryImportProgress {
  phase: 'idle' | 'manifest' | 'importing' | 'retrying' | 'verifying' | 'cleaning' | 'ready' | 'failed' | 'superseded'
  version: string | null
  activeVersion: string | null
  totalEntries: number
  completedEntries: number
  totalShards: number
  completedShards: number
  shardId: string | null
  attempt: number | null
  error?: DictionaryImportError
}

initializeDictionary(): Promise<DictionaryImportResult>
subscribeDictionaryImport(listener: (value: Readonly<DictionaryImportProgress>) => void): () => void
getActiveDictionaryVersion(): Promise<string | null>
getDictionaryAvailability(): Promise<DictionaryLocalAvailability>
subscribeDictionaryAvailability(listener: (value: Readonly<DictionaryAvailability>) => void): () => void
getLocalDictionaryStats(): Promise<LocalDictionaryStats> // 亦可从 src/services/dictionary-local-stats.ts 导入
```

- `getLocalDictionaryStats` 在单一只读事务（`dictionaryImports`、`dictionary`）中读取当前已激活版本 `activeVersion`，并使用 `[version+id]` 复合主键范围 `.count()` 精确返回该版本的本地词条总数（不加载词条对象、绝不使用全版本 `dictionary.count()`、绝不硬编码 38,243、绝不使用远端新版本 manifest 数量冒充本地版本、绝不触发下载/导入/修复写入）。未激活返回 `unavailable`，存储读取失败返回 `unknown` 并附带 `error`，真实零条返回 `available` 且 `entryCount: 0`。多版本并存（旧版残留、新版导入中或失败残留）均只计当前 `activeVersion`。界面按需读取并按 `activeVersion` 缓存，避免普通重渲染重复计数或拖慢学习模块首屏可用时间。

- 服务根据 Vite 的 `BASE_URL` 请求 `dict/manifest.json`。`initializeDictionary` 复用同一页面内正在执行的初始化；已激活的同版本直接复用现有词典。已有词典时可先展示查询界面，再检查更新。
- `getDictionaryAvailability` 仅读取本地有效版本。可用性订阅先发出 `checking`，再报告 `available`、`unavailable` 或 `unknown`。存储读取失败为 `unknown`；另一个标签页激活版本时会更新。用本地可用性决定是否展示内置查词，网络更新可独立运行。
- 导入进度订阅立即返回当前快照。`phase` 和 `error` 属于更新流程，`phase: 'failed'` 可以与本地 `available` 并存。`completedEntries` 和 `completedShards` 在分片数据和检查点提交后递增。界面卸载时调用两个订阅返回的退订函数。重新调用初始化可从已提交的分片继续。
- 下载超时、网络错误、HTTP 408、425、429 或 5xx 默认最多尝试三次。其他 HTTP 错误、内容校验和存储错误由结果返回。手动重试可再次调用 `initializeDictionary`。多标签页竞争时，`superseded` 表示其他导入已推进，可重新获取当前有效版本。
- `activeVersion` 是当前生效的版本。新版的所有分片、校验值和词条总数通过验证后才生效。更新失败时，本地旧版已确认可用则返回 `ready` 加 `updateError`；无可用版本时返回 `failed`。清理失败则返回 `ready` 加 `cleanupError`。首次联网初始化结束前，用户仍可创建单词本、导入及编辑个人词，导入中暂未收录的词按未匹配保存。

```ts
const unsubscribeAvailability = subscribeDictionaryAvailability(renderLocalAvailability)
const unsubscribeProgress = subscribeDictionaryImport(renderDictionaryProgress)
void initializeDictionary().then((result) => {
  if (result.status === 'failed') showDictionaryError(result.error)
  if (result.status === 'ready' && result.updateError) showUpdateMessage(result.updateError)
})
// 在 React effect 的清理函数中分别退订可用性和更新进度。
```

## 单词本和成员

从 `src/services/wordbooks.ts` 导入。

```ts
interface WordbookWordItem {
  member: WordbookMember
  detail: WordDetails
  recall: RecallCard | null
  spelling: SpellingCard | null
}
interface WordbookWordPage { total: number; items: WordbookWordItem[] }
interface WordbookStats {
  total: number
  learned: number
  unlearned: number
  practiced: number
  unpracticed: number
}
interface WordbookTransferResult { added: number; alreadyInDestination: number; missing: number; removed: number }

createWordbook(name: string, generation?: DataGeneration): Promise<Wordbook>
getWordbook(id: WordbookId): Promise<Wordbook | null>
listWordbooks(): Promise<Wordbook[]>
listWordbooksForWord(wordId: WordId, expectedGeneration?: DataGeneration): Promise<WordWordbookList>
renameWordbook(id: WordbookId, name: string, generation?: DataGeneration): Promise<Wordbook>
copyWordbook(id: WordbookId, name?: string, generation?: DataGeneration): Promise<Wordbook>
deleteWordbook(id: WordbookId, generation?: DataGeneration): Promise<{ removed: number; activeWordbookId: WordbookId | null }>
getActiveWordbook(): Promise<Wordbook | null>
setActiveWordbook(id: WordbookId, generation?: DataGeneration): Promise<Wordbook>
listWordbookWords(id: WordbookId, options?: { offset?: number; limit?: number }): Promise<WordbookWordPage>
getWordbookStats(id: WordbookId): Promise<WordbookStats>
addWordbookWords(id: WordbookId, wordIds: readonly WordId[], generation?: DataGeneration): Promise<{ added: number; duplicate: number }>
removeWordbookWords(id: WordbookId, wordIds: readonly WordId[], generation?: DataGeneration): Promise<{ removed: number }>
copyWordbookWords(sourceId: WordbookId, destinationId: WordbookId, wordIds: readonly WordId[], generation?: DataGeneration): Promise<WordbookTransferResult>
moveWordbookWords(sourceId: WordbookId, destinationId: WordbookId, wordIds: readonly WordId[], generation?: DataGeneration): Promise<WordbookTransferResult>
```

- `listWordbooksForWord(wordId, expectedGeneration?)` 在单一只读事务（`runtimeState4`、`settings`、`wordbooks`、`wordbookMembers`）中直接使用 `wordbookMembers.wordId` 索引精确查询该 `WordId` 所属的全部真实单词本（不遍历词本、不依赖背诵卡/拼写卡/历史记录反推、不合并仅大小写不同的独立 `WordId`、不自动创建词本或成员）。返回 `{ wordId, generation, wordbooks: WordWordbookMembership[] }`（每项含 `wordbookId`、`name`、`createdAt`、`position`、`isActive`），按当前学习词本优先、其余按 `createdAt` 升序及 `wordbookId` 稳定排序。非法 `WordId` 抛出 `WordbookError('invalid-input')`；传入 `expectedGeneration` 且持久代次不匹配时抛出 `DataGenerationError('generation-changed')`，代次不可读抛出 `generation-unavailable`。纯只读零写入。
- 名称去除首尾空白后保存，非空即可，可重名。复制默认追加「（副本）」并保持词序。单词本列表按创建时间排序。首次创建时自动选中，删除当前本时选中最早创建的剩余本，最后一本删除后返回 `null`。
- 列表按成员加入顺序分页，默认从 0 取 100 条，`limit` 为 1–500。即使词典更新移除了某个词条，成员仍可显示准确的原始拼写。无背诵或拼写卡时，相应字段为 `null`。本阶段用 `firstLearnedAt !== null` 统计已学习，已有拼写卡且状态非 `unpracticed` 时计入已拼写。
- 增加成员接受已经存在的 `WordId`，同一本重复加入计为 `duplicate`。词条尚未保存时可使用文字导入。继续使用同一标识可跨本共享全局学习记录和个人内容。
- 批量复制和移动按唯一标识统计。源本缺失的成员计为 `missing`，目标本已存在的成员计为 `alreadyInDestination`。移动在同一事务中保留目标成员并删除源成员，含目标已存在的情况。删除单词本或成员仅移除相应的本和成员关系。
- `WordbookError.code` 为 `invalid-input`、`wordbook-not-found` 或 `word-not-found`。数据库失败通过 Promise 拒绝传递。每次写入操作使用事务，异常时本次变更回滚。

```ts
const generation = await getDataGeneration()
const book = await createWordbook('考研英语', generation)
await setActiveWordbook(book.id, generation)
await addWordbookWords(book.id, [selectedWordId], generation)
const { total, items } = await listWordbookWords(book.id, { limit: 50 })
```

## 导入单词

从 `src/services/word-import.ts` 导入。

```ts
type WordImportFormat = 'manual' | 'paste' | 'txt' | 'csv' | 'json'
interface WordImportInputOptions { csvDelimiter?: ',' | ';' | '\t'; csvHeader?: boolean; csvWordColumn?: number }
interface WordImportInput extends WordImportInputOptions { format: WordImportFormat; text: string }
interface WordImportFileOptions extends WordImportInputOptions {
  encoding?: 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030'
}
interface WordImportCsvPreview {
  hasHeader: boolean
  columns: Array<{ index: number; header: string | null }>
  selectedColumn: number | null
  sampleRows: string[][]
  rowCount: number
  words: string[] | null
}
interface WordImportOptions { selections?: ReadonlyMap<string, WordId> }
type WordImportItem =
  | { input: string; wordId: WordId; status: 'matched' | 'unmatched' | 'duplicate' }
  | { input: string; wordIds: WordId[]; status: 'ambiguous' }
interface WordImportResult {
  counts: { total: number; added: number; matched: number; unmatched: number; duplicate: number; ambiguous: number }
  items: WordImportItem[]
}

parseWordImport(input: WordImportInput): string[]
parseWordImportFile(file: File, options?: WordImportFileOptions): Promise<string[]>
previewWordImportCsv(text: string, options?: WordImportInputOptions): WordImportCsvPreview
previewWordImportCsvFile(file: File, options?: WordImportFileOptions): Promise<WordImportCsvPreview>
importWordInput(wordbookId: WordbookId, input: WordImportInput, options?: WordImportOptions, generation?: DataGeneration): Promise<WordImportResult>
importWordFile(wordbookId: WordbookId, file: File, options?: WordImportFileOptions & WordImportOptions, generation?: DataGeneration): Promise<WordImportResult>
importWords(wordbookId: WordbookId, spellings: readonly string[], options?: WordImportOptions, generation?: DataGeneration): Promise<WordImportResult>
removeUnmatchedImportWord(wordbookId: WordbookId, wordId: WordId, generation?: DataGeneration): Promise<{ removed: boolean; placeholderDeleted: boolean }>
```

导入草稿批量只读核对从 `src/services/import-draft-preview.ts` 导入：

```ts
interface ImportDraftPreviewOptions {
  expectedGeneration?: DataGeneration
  selections?: ReadonlyMap<string, WordId>
  signal?: AbortSignal
}

interface ImportDraftPreviewResult {
  wordbookId: WordbookId
  generation: DataGeneration
  activeDictionaryVersion: string | null
  rawInputCount: number
  validInputCount: number
  ignoredInputCount: number
  uniqueTargetCount: number
  addableCount: number
  matchedAddableCount: number
  unmatchedAddableCount: number
  existingCount: number
  duplicateInputCount: number
  ambiguousInputCount: number
  ambiguousUniqueCount: number
}

previewImportDraft(wordbookId: WordbookId, spellings: readonly string[], options?: ImportDraftPreviewOptions): Promise<ImportDraftPreviewResult>
createImportDraftPreviewService(database: WordFlowDatabase): { previewImportDraft }
```

- `previewImportDraft` 仅使用单个只读事务（独立调用时自建只读事务，嵌套在兼容外层事务内时复用外层事务），在同一快照内并行读取并按既定优先级校验持久代次（传入 `expectedGeneration` 且不匹配时抛 `DataGenerationError('generation-changed')`，不可读抛 `generation-unavailable`）、目标词本存在性（缺失抛 `WordbookError('wordbook-not-found')`）、当前已激活词典版本，再核对精确及大小写候选身份（涵盖词典、自定义词条、成员/笔记/背诵与拼写卡片和流水及活跃会话，复用与 `importWords` 一致的 `cleanImportSpellings` 与 `matchWordId` 顺序规则）以及 `[wordbookId+wordId]` 目标成员归属。纯只读零写入，绝不替代正式 `importWords` 事务内校验与授权。
- 精确词典/自定义词与最终 `[wordbookId+wordId]` 目标归属核对在 `<= 32` 时直查、更大规模按 `4,096` 分页仅键读取；未精确命中的大小写候选阶段在规范化索引（`[version+normalizedWord]`、`normalizedWord`）及 6 张引用表（`wordbookMembers.wordId`、`wordNotes`、`recallCards`、`spellingCards`、`recallReviews.[wordId+reviewedAt]`、`spellingReviews.[wordId+reviewedAt]`）上按字符分类（ASCII 与非 ASCII 各自独立扫描，混合输入时单表最多同时运行 ASCII 与非 ASCII 两条扫描路径）执行自适应跳扫与有界批读：
  - ASCII 目标使用 `O(L)` 大小写字典树（`nextAsciiCasingInTrie`，单步与未决目标数 `K` 无关）驱动的仅键跳扫游标跳过无关键与重复行；当连续命中 `>= 6`、累计命中 `>= 10` 或游标步数达 `30` 时切换至字典树引导的有界批读（`1,024`–`2,048` 行/批，每批末尾通过 `nextAsciiCasingInTrie` 跳过剩余重复行与无关间隙，命中稀疏时切回游标）。其中词典、自定义词、成员、笔记与双卡均使用 100% 仅键 `getAllKeys`（绝不反序列化笔记正文、词典正文或卡片正文）；`recallReviews`/`spellingReviews` 在未命中与稀疏场景保持 100% 仅键 `openKeyCursor`，仅在触发高命中批读阈值后受限于 IndexedDB 复合索引 `getAllKeys` 仅返回 UUID 主键，按紧界范围分页读取并仅提取 `wordId` 字段（不访问、不缓存、不返回 `submission.answer` 等业务正文）。
  - 非 ASCII 目标使用严格半开 UTF-16 前缀上界 `[lower, upper)`（由共享纯模块 `src/lib/prefix-ranges.ts` 提供，全 `0xFFFF` 前缀退化为无上界 `lowerBound`），并与正式候选查询 `src/services/dictionary-data.ts`（`readWordCandidates`，服务于 `importWords` 与 `lookupWord`）统一区间完整性，在普通索引与 `[wordId+reviewedAt]` 复合索引上完整覆盖单字符后紧跟 `U+FFFF`（如 `A\uFFFFb`、`A\uFFFF`）、连续 `U+FFFF`、`U+FFFE` 与增补平面代理对；预览游标步数达 `24` 后切换有界批读。
  - 事务所有权、冷启动与取消语义：入口在任何异步准备前先行检测 `Dexie.currentTransaction`；若处于活跃外层事务（含冷启动首次非 ASCII 查词或共享异步 Unicode 准备尚在途）则同步构建/复用首字符映射（`prepareCaseKeySearchSync`，零计时器让出，避免外层原生 `IDBTransaction` 提前自动提交导致部分落盘），独立调用继续使用分段异步且支持按调用方独立取消的 `prepareCaseKeySearch`。独立只读预览在 `signal` 触发时直接调用 `tx.abort()` 并于每步游标与批次边界立即停扫释放读锁（抛出 `AbortError`）；若嵌套在兼容的外层写事务（如 `runDataWrite`）或外层只读事务内，内部绝不调用 `tx.abort()` 且不让子事务异常向上触发父事务中止——外层捕获取消异常后可继续写入并正常提交，未捕获或外层主动抛出仍完整回滚，不兼容外层事务保留 Dexie 原有错误行为。并行扫描阶段采用联动内部中止与受控 `allSettled` 跟踪：任一扫描任务抛出非取消真实错误时立即中止同批其余扫描并锁定首个真实错误，确保并行后发扫描（如 `recallReviews`、`spellingReviews`）的原生 `DataError` 绝不被同轮次晚到微任务 `signal.abort()` 或前置任务取消覆盖。异常优先级严格保持：`DataGenerationError('generation-unavailable')` > `DataGenerationError('generation-changed')` > 已确定的业务或非取消数据库读错误（如 `WordbookError`、`WordImportError`、原生 `DataError`）> 取消异常（仅在 `signal.aborted` 且底层错误属取消派生 `AbortError`/`TransactionInactiveError`/`InvalidStateError` 时规整为 `AbortError`）。非数组输入、非法代次或控制字符返回 `WordImportError('invalid-input')`，空白项计入 `ignoredInputCount`。
- 复杂度说明：设未决 ASCII 规范化键数为 `K`、最大词长为 `L`、单表不同 `WordId` 数为 `D`、游标实际返回键数为 `R`。ASCII 字典树构造为 `O(sum(len))`，单次后继计算为 `O(L * log(branching))`（不再随 `K` 退化为 `O(R·K·L)`）。单表实际工作量取决于数据分布：在未命中/稀疏场景保持少量 B-tree 跳转；在极端多大小写变体（如单词 `1,023` 种变体）或同前缀非 ASCII 密集桶（如 `1,024` 个无关键）最坏情况下，所有命中或前缀区间内记录仍须按既有契约完整核对，不再作出未经证明的 `O(min(2K, D))` 通用上界宣称。
- 计数与正式 `importWords` 保持精确对应：`validInputCount === counts.total`、`addableCount === counts.added`、`matchedAddableCount === counts.matched`、`unmatchedAddableCount === counts.unmatched`、`duplicateInputCount === counts.duplicate`、`ambiguousInputCount === counts.ambiguous`；同时提供去重目标维度的 `uniqueTargetCount`、`existingCount` 与 `ambiguousUniqueCount`（按清洗后输入去重）供界面预览。

- 手动输入把整项视为一个拼写。粘贴和 TXT 使用换行、空格、英文及全角逗号和分号分隔。CSV 支持标准引号和转义，默认逗号分隔，可通过 `csvDelimiter` 选择分号或制表符。
- CSV 预览返回列信息和前 10 条非空数据行，`rowCount` 是表头之外的非空记录数，`words` 是已选列的全部清理后拼写。自动选列适用于单列，或有唯一可识别单词表头的文件，例如 `Word`、`Headword`、`Vocabulary`、`英文单词` 和 `英語詞彙`。多列且无法唯一确定时，`selectedColumn` 和 `words` 为 `null`，界面可传入从 0 开始的 `csvWordColumn`。设置 `csvHeader: false` 可保留首行数据，设置 `true` 则明确首个非空记录为表头。
- JSON 可使用 `["apple", {"word":"pear"}]` 或 `{"words":["apple"]}`。只读取拼写字段。文件依据扩展名识别 TXT、CSV、JSON。默认使用严格 UTF-8，并识别 UTF-16 BOM。旧版 Excel CSV 可显式选择 `encoding: 'gb18030'`。XLSX 文件先另存为 CSV。
- 清理空白并进行 NFC 规范化后开始匹配。已有精确拼写优先，其次是唯一的大小写候选。初次保存的未匹配词沿用输入拼写并生成空释义自定义占位。可通过 `saveCustomWord` 编辑释义。
- `removeUnmatchedImportWord` 接收原导入目标本和结果中的未匹配 `wordId`。在同一写事务内移出该成员，仅清理能识别为导入生成的空白占位，并要求没有其他成员、笔记、背诵或拼写卡片及流水、任意会话队列引用。显式保存过的自定义词即使释义为空也保留。没有成员时两项均为 `false`，已移出但保留词条时只有 `removed` 为 `true`。目标本已删除时抛出 `WordbookError`。事务失败时本次成员移出和占位清理一起回滚。
- `items` 与清理后的输入一一对应。新增数量 `added = matched + unmatched`，`total = added + duplicate + ambiguous`。多候选项暂不写入，其他项同一事务提交；用户选择后可仅重提歧义项。选择以 `item.input` 为键，提交时重新验证候选。
- `WordImportError.code` 为 `invalid-input`、`unsupported-format`、`invalid-encoding`、`invalid-selection` 或 `csv-column-required`。缺少单词列时可指定列后重新导入。单词本已删除时返回 `WordbookError`。解析失败时没有写入；失效候选或事务异常导致当次导入回滚。

```ts
const result = await importWordInput(book.id, { format: 'paste', text: pastedWords }, undefined, generation)
const pending = result.items.filter((item) => item.status === 'ambiguous')
// selections 是界面根据用户选择组装的 Map<item.input, WordId>。
await importWords(book.id, pending.map((item) => item.input), { selections }, generation)
```

```ts
const options = { encoding: 'gb18030', csvHeader: true } as const
const preview = await previewWordImportCsvFile(file, options)
const column = preview.selectedColumn ?? await chooseWordColumn(preview.columns, preview.sampleRows)
await importWordFile(book.id, file, { ...options, csvWordColumn: column }, generation)
```

## 设置

从 `src/services/settings.ts` 导入。

```ts
type AppSettingsPatch = Partial<Pick<AppSettings,
  'reviewAcrossWordbooks' | 'defaultDailyTargets' | 'desiredRetention' |
  'dayBoundaryMinutes' | 'pronunciation' | 'theme' | 'backupReminderDays'
>>

getSettings(): Promise<AppSettings>
updateSettings(patch: AppSettingsPatch, generation?: DataGeneration): Promise<AppSettings>
subscribeSettings(next: (settings: AppSettings) => void, error: (reason: unknown) => void): () => void
```

- 设置统一保存在 IndexedDB `settings` 的 `app` 记录中，完整备份保留实际存储内容。缺失字段使用默认值。默认主题为 `system`、发音为 `en-GB`、记忆保持率为 0.9、日界线为 240 分钟、备份提醒为 7 天。跨本复习默认关闭，默认日目标、当前单词本和上次备份时间初始均为 `null`。
- 更新在事务中仅合并指定字段。`theme` 为 `light`、`dark` 或 `system`，`pronunciation` 为 `en-GB` 或 `en-US`，`reviewAcrossWordbooks` 为布尔值。默认日目标接受 `null` 或三项完整的非负安全整数；记忆保持率为 0.80–0.95，日界线为 0–1439 的整数分钟，提醒天数为正安全整数。
- 未知字段、显式 `undefined` 和越界值抛出 `SettingsError`，其 `code` 为 `invalid-input`。`id`、`activeWordbookId` 和 `lastBackupAt` 由对应流程拥有，在此接口中只读。空补丁仅返回当前设置，数据库异常通过 Promise 拒绝传递。
- 阶段 2 设置页使用 `getSettings` 读取上述学习设置，用 `updateSettings({ desiredRetention, dayBoundaryMinutes, reviewAcrossWordbooks })` 提交其中任意字段。保持率对后续评分生效，卡片现有到期时间在下一次评分时更新。日界线决定之后的学习日，已保存流水沿用原学习日。跨本开关只影响普通到期复习的范围，并切换所对应的普通断点。
- `subscribeSettings` 先读取当前值，随后观察 IndexedDB 设置变更，包括确认保存备份时间和其他标签页的设置变更。卸载时调用返回的退订函数。

```ts
const { theme, pronunciation } = await getSettings()
const updated = await updateSettings({ theme: 'dark', pronunciation: 'en-US' }, generation)
```

### 每日默认计划（原子保存）

从 `src/services/default-daily-plan.ts` 导入。

```ts
const systemDefaultDailyTargets: Readonly<DailyTargets> // { newWordTarget: 20, reviewTarget: 100, spellingTarget: 0 }

type DefaultDailyPlanErrorCode =
  | 'invalid-input'
  | 'study-date-changed'
  | 'default-targets-changed'
  | 'today-plan-changed'

class DefaultDailyPlanError extends Error {
  readonly code: DefaultDailyPlanErrorCode
}

interface DefaultDailyPlanSnapshot {
  studyDate: StudyDate
  generation: DataGeneration
  defaultTargets: DailyTargets | null
  effectiveDefaultTargets: DailyTargets
  todayTargets: DailyTargets
  hasTodayOverride: boolean
}

interface SaveDefaultDailyPlanInput {
  defaultTargets: DailyTargets | null
  applyToToday: boolean
  expectedStudyDate: StudyDate
  expectedDefaultTargets?: DailyTargets | null
  expectedTodayTargets?: DailyTargets
}

interface SaveDefaultDailyPlanResult extends DefaultDailyPlanSnapshot {
  changedDefault: boolean
  changedToday: boolean
  preservedTodayOverride: boolean
}

getDefaultDailyPlan(): Promise<DefaultDailyPlanSnapshot>
saveDefaultDailyPlan(input: SaveDefaultDailyPlanInput, generation?: DataGeneration): Promise<SaveDefaultDailyPlanResult>
createDefaultDailyPlanService(database: WordFlowDatabase, clock?: () => Date): { getDefaultDailyPlan; saveDefaultDailyPlan }
```

- `getDefaultDailyPlan` 在单个只读事务（`runtimeState`、`settings`、`dailyPlans`）内采样一次 `clock()` 并读取持久代次、自定义默认目标（`null` 表示使用系统默认 `20 / 100 / 0`）与当日有效计划及是否存在独立当日记录，纯只读零写入。
- `saveDefaultDailyPlan` 使用 `trackAppWrite` 与单一 `runDataWrite` 事务（锁定 `settings` 与 `dailyPlans`，绝不嵌套串联 `updateSettings` 与 `updateDailyRecallPlan`），保证默认目标与今日计划原子提交或完整回滚：
  - `defaultTargets: null` 表示恢复系统默认值（持久化为 `settings.defaultDailyTargets = null`，不新增数据库字段）。
  - `applyToToday: false`：仅更新今后默认目标；若今天已有独立 `dailyPlans` 记录则原样保留（含他页最新今日计划），若今天尚无 `dailyPlans` 记录且默认有效值发生变化，则在同事务内落库保留今天原有有效目标，杜绝修改默认值导致今天计划被动改变；若无有效变化则零写入且不创建多余 `dailyPlans` 记录。
  - `applyToToday: true`：在同一写事务内同时提交新的默认目标与今天的三个计划字段，完整保留既有评分、已完成量、学习时长与学习卡，不清空其他学习日记录。
  - 并发与跨日保护：优先执行 `runDataWrite` 代次校验（`generation-unavailable` / `generation-changed`），随后校验学习日（`study-date-changed`）、持久化默认目标并发变更（`default-targets-changed`）及 `applyToToday: true` 时的今日计划并发变更（`today-plan-changed`）。

## 完整备份与恢复

从 `src/services/backup.ts` 导入服务，从 `src/types/backup.ts` 导入数据类型。

```ts
exportBackup(): Promise<BackupFile>
confirmBackupSaved(file: BackupFile, confirmed: true): Promise<void>
validateBackup(text: string): Promise<ValidatedBackup>
prepareRestore(backup: ValidatedBackup, expected?: DataGeneration): Promise<RestorePreparation>
restoreBackup(preparation: RestorePreparation, confirmed: true): Promise<RestoreResult>
isBackupReminderDue(settings: Pick<AppSettings, 'lastBackupAt' | 'backupReminderDays'>, at?: Date): boolean
getDataRestoreRevision(): number
subscribeDataRestore(listener: () => void): () => void
```

- `BackupFile` 提供 `filename`、`text` 和毫秒时间戳 `exportedAt`。导出读取同一份跨表快照，生成与传送文件由调用方分步处理。用户明确确认已将文件保存后，传入本服务返回的原始对象。服务在设置写事务内校验导出代次并记录较新的快照时间。
- `ValidatedBackup.preview` 提供源格式版本、数据库版本、应用版本、导出时间和逐表记录数。读取预览与生成保护备份均无写入。服务实例内保存已验证数据，后续调用传入实例返回的原始对象。
- `RestorePreparation.protectionBackup` 是恢复前的完整本地快照，绑定准备时的代次。确认已保存它并取得用户全量替换确认后，方可调用 `restoreBackup(preparation, true)`。同代次数据变化返回 `{ status: 'confirmation-expired', preparation }`，使用新快照重新保存和确认。代次变化返回 `generation-changed`。成功结果为 `{ status: 'restored', syncWarning?: true }`。同步警告表示写事务已提交，其他页面可能需要重新打开。
- `BackupError.code` 区分 `invalid-json`、`invalid-format`、`incompatible-version`、`invalid-data`、`integrity-mismatch`、`integrity-unavailable` 和 `confirmation-required`。存储错误通过 Promise 拒绝传递。完整性依赖 HTTPS 或本机安全上下文提供的 Web Crypto。
- 单例服务在恢复事务提交后通过 `subscribeDataRestore` 通知本页，并通过 BroadcastChannel 通知同源、同存储分区内支持该协议的标签页。界面将内容和设置重新载入，已打开的背诵路由返回首页，可由用户继续恢复后的会话。恢复与确认备份时间的写入接入应用更新保护。

### 文件格式 v5 及 v1–v4 兼容

- JSON 根对象包含 `format: "wordflow-backup"`、`formatVersion: 5`、`databaseVersion: 4`、`appVersion`、`exportedAt`、`counts`、`tables` 和 `integrity: { algorithm: "SHA-256", sha256 }`。支持历史 `v1/v1`、`v2/v2`、`v3/v3` 与 `v4/v3` 文件按各自原始信封与摘要严格校验后，沿 `v1 → v2 → v3 → v4 → v5` 迁移链恢复至当前结构。
- v4 与更早格式（v1–v4）严禁携带 v5 放弃终态字段（`learningSessions.status === 'abandoned'`、`learningSessions.abandonedAt` 或 `consolidationSessions.abandonedAt`），否则按 `invalid-data` 拒绝；未来未知版本按 `incompatible-version` 拒绝。
- v5 完整保存并严格校验已放弃轮次终态不变量：
  - **已放弃拼写轮次**：仅允许 `mode === 'spelling'`（背诵轮次严禁 `abandoned` 或 `abandonedAt`），要求 `status === 'abandoned'`、`completedAt === null`、`abandonedAt === updatedAt`、`abandonedAt >= startedAt`、`position < queue.length`；存在 `spelling` 字段时要求 `spelling.hintsUsed` 为空数组，无 `spelling` 字段的旧轮次保持省略；原 `queue`、`position`、`spelling.request`、`activeDurationMs` 及已提交 `spellingReviews`（含 `submission`）完整保留且继续接受跨表关联校验。
  - **已放弃巩固轮次**：要求 `completedAt === null`、`abandonedAt === updatedAt`、`abandonedAt >= startedAt`、`pending.length > 0`、`continuedWordId === null`；原 `snapshot`、`pending`、`repeating`、`position`、`lastWordId`、`activeDurationMs` 及全部 `consolidationRatings` 完整保留；`completedAt !== null` 与 `abandonedAt !== undefined` 严格互斥，活跃轮次不得携带 `abandonedAt`。
- v4 及以上保存拼写会话的可选 `spelling` 及拼写流水的可选 `submission`。校验新答案、提示、评分、累计用时、来源与游标位置的一致性。旧格式保留卡片、流水和会话原值，并沿用缺省行为。源版本 v1–v3 只接受原格式的字段。
- 带 `submission` 的拼写流水必须关联有效拼写会话，位置必须已通过游标，单词、操作 ID、答案、评分和训练来源须相符。缺少 `submission` 的合法历史流水可以缺少原会话。拼写卡按状态、连续次数和 FSRS 累计评分次数校验，历史流水可以缺失（兼容 8C-1 重置后无拼写卡但保留评分历史的状态）。
- 3A 与正式 2H 共用 Dexie v3；8C-2a 升级至 Dexie v4 与备份格式 v5 后，旧版 v3 客户端在迁移后被物理存储封闭与 `WORDFLOW_DATA_CUTOVER` 隔离，无法访问、复活评分或恢复新版数据。源文件为 v5 时，旧备份服务报告版本不兼容。
- 新文件包含 `consolidationSessions` 和 `consolidationRatings`。校验包含队列、断点、操作 ID、逐次评分和用时一致性。零评分断点的待办队列必须是已保存快照的有序子序列，允许移除失效项，随机模式也沿用快照原顺序。`BackupPreview.includesConsolidation` 表示源文件是否包含两张表。旧文件预览显示两项均为零，实际全量恢复会清空本机对应表。保护快照保留本机两张表。
- `tables` 与 `counts` 均使用 13 个表名。记录按 IndexedDB 主键顺序导出，表可为空。现有词本约束仅适用于成员和当前词本设置，历史会话可引用已删除的词本，评分可引用已重置卡片的单词。词条标识可来自另一版本的词典。
  `customWords`、`wordNotes`、`wordbooks`、`wordbookMembers`、`recallCards`、`recallReviews`、`spellingCards`、`spellingReviews`、`dailyPlans`、`learningSessions`、`settings`、`consolidationSessions`、`consolidationRatings`。
- 从 v2 起，`customWords` 的 `definition`、`phonetic`、`partOfSpeech` 以 JSON `null` 表示显式 `undefined` 属性，省略字段依旧省略，字符串原样保留。保护快照使用同一表示。带有显式字段的旧词条仍视为用户保存的记录。
- 摘要覆盖除 `integrity` 外的根对象。使用 UTF-8 编码 JSON，递归排序对象键，保持数组顺序，使用紧凑序列化，摘要为 64 位小写十六进制。摘要用于检测意外损坏。历史流水允许缺少对应会话，包括 `legacy`。存在会话时要求背诵和拼写模式相符。
- `backup-format.ts` 的 `BackupMigration` 按源和目标的格式版本、数据库版本注册逐步转换。先核对原版本的信封及摘要，再解码和迁移表数据，最后验证当前结构。校验按照 `ts-fsrs@6.0.1` 的 FSRS-6 状态、参数及实际会话写入契约核对卡片和断点。预览显示文件内的源版本和可恢复记录数。
- 背诵卡仅评分一次时，`firstLearnedAt` 等于 `fsrs.lastReviewAt`。多次评分允许设备校时导致的时序变化。当前拼写卡类型没有 `firstLearnedAt`。

## 背诵队列与会话

从 `src/services/recall-queue.ts` 导入 `getRecallQueue`、`RecallError`，从 `src/services/recall-sessions.ts` 导入以下会话函数及类型。

```ts
getRecallQueue(wordbookId: WordbookId, earlyWords?: readonly WordId[]): Promise<RecallQueue>
startRecallSession(wordbookId: WordbookId, earlyWords?: readonly WordId[], generation?: DataGeneration): Promise<RecallSessionView | null>
startSelectedRecallSession(wordbookId: WordbookId, wordIds: readonly WordId[], generation?: DataGeneration): Promise<RecallSessionView | null>
getRecallSession(id: string, generation?: DataGeneration): Promise<RecallSessionView>
resumeRecallSession(id: string, generation?: DataGeneration): Promise<RecallSessionView>
rateRecall(input: RecallScore, generation?: DataGeneration): Promise<RecallReview>
```

- `RecallQueue` 提供 `wordbookId`、`scope`、`studyDate`、`targets`（新词、复习目标）、`completed`（`new / review / earlyReview` 各自的去重完成量）和 `items: { wordId, task }[]`。目标依次取当天计划、设置默认值、20/100。完成量按设备本地学习日跨本汇总。
- 传入当前本的 ID。省略 `earlyWords` 时，先按导入顺序取当前本的未学词，再取本内或跨本的已到期卡片。当日普通 `new` 评分对应当前卡片的学习阶段时，到期巩固继续归 `new`，排在到期 `review` 前。已计入对应任务的词可在剩余额度为 0 时继续，新增候选使用对应额度。跨本开关扩大已学到期卡片的范围，未学词和已重置词仅从当前本进入。
- 传入 `earlyWords` 数组表示主动选择当前本中的提前复习词，空数组产生空队列。未来到期、已学习且仍在当前本的所选词才可进入提前复习。指定词或提前复习本身只更新卡片与评分历史，不取得普通任务的额度资格。跨日进入普通队列的已学到期卡按当天计划判定。
- `startRecallSession` 优先恢复同起始本、同范围的活跃普通会话，可跨日。主动提前复习创建独立会话，恢复它时传原会话 ID。没有候选可创建时返回 `null`。每次成功评分后调用 `getRecallSession` 读取下一步。页面重新打开也用此函数。
- `startSelectedRecallSession` 按选择顺序去重，从当前本的现有成员中创建独立会话。未学词为 `new`，已到期为 `review`，其余已学词为 `earlyReview`。未评分项按恢复或评分时的卡片状态重新分类，失效成员按现有检查点规则移出。无有效成员时返回 `null`。指定词更新全局背诵卡和历史，普通日计划保留自己的额度。指定词和主动提前复习均使用原会话 ID 继续。
- `RecallSessionView` 包含持久化的 `session` 和 `source`（`daily`、`selected`、`earlyReview`）。`state === 'ready'` 时 `current` 包含 `wordId`、`task`、不透明的 `operationId` 和按 Again、Hard、Good、Easy 排列的 `preview: { rating, fsrs }[]`。预览采用展示时刻，实际调度采用评分时刻。其他状态的 `current` 均为 `null`。界面应把会话 ID 作为不透明字符串使用。
- `awaiting-continuation` 表示最后一个词仍需巩固。保持界面暂停，用户明确点击「继续巩固」后调用 `resumeRecallSession`。Again 后会话内的间隔巩固保留原 `task`，跨日时按实际评分日写入流水。未评分的计划项按当前学习日、成员、卡片和额度对账，`task` 可以改变。`completed` 表示队列已结束。`book-changed`、`scope-changed` 保留断点，切回原词本或原范围后可恢复。`book-deleted` 保留历史，需在现存本内开始其他会话。
- 评分传入 `{ sessionId, operationId, rating, activeDurationMs? }`。操作标识取自本次展示。可选时长为本次展示实际在前台的毫秒增量，非负安全整数，默认 0。界面随页面可见性暂停和恢复计时。服务只在评分成功提交时累计用时，单次最多计 60,000 毫秒。重试使用原标识和评分，返回同一条流水和同一次时长累计。刷新后得到的相同展示可沿用同一个标识。
- `RecallError.code` 为 `stale-operation` 时丢弃旧展示，重新读取会话；`settings-changed` 表示调度器准备期间保持率发生变化，重新读取；`book-changed` 表示启动请求的起始本已切换；`session-not-found` 表示未找到对应背诵会话；`invalid-input` 表示评分请求无效。目标本不存在时启动和队列查询抛出既有的 `WordbookError('wordbook-not-found')`。存储失败会使整个评分事务回滚。

```ts
const view = await startRecallSession(currentBook.id, undefined, generation)
if (view?.state === 'ready') {
  const request = { sessionId: view.session.id, operationId: view.current.operationId, rating: 'Good' } as const
  await rateRecall(request, generation)
  const next = await getRecallSession(view.session.id, generation)
  renderRecallState(next)
}
```

## 今日巩固

`src/services/consolidation-sessions.ts` 提供单例函数和 `createConsolidationService(database, clock?, random?)`。服务可在浏览器离线调用。

| 函数 | 契约 |
| --- | --- |
| `getConsolidationCandidates(options?)` | 只读返回当前词本、学习日、代次及去重后的候选词。`selection` 可选 `new`、`review`、`all`，默认 `all`。`order` 可选 `wordbook`、`random`，默认按词本成员顺序。 |
| `startConsolidationSession({ wordbookId, studyDate, selection?, order? }, generation, requestId?)` | 从候选结果取得词本、学习日和代次。在事务中核对上下文并锁定新快照。没有候选时返回 `null`。 |
| `getConsolidationSession(id)` | 只读返回断点视图。`ready` 含当前单词、资格和本次展示的操作 ID。正式调用方可用同一 `wordId` 获取词详情。 |
| `listResumableConsolidationSessions()` | 按原日及更新时间倒序列出当前词本保存的未完成断点，包括往日断点。用原会话 ID 打开。 |
| `resumeConsolidationSession(id, generation, continueOperationId?)` | 保存清理后的断点。`awaiting-continuation` 需要用户明确继续并传入视图的 `continuationOperationId`，原操作 ID 只适用于本次暂停。 |
| `rateConsolidation({ sessionId, operationId, rating, activeDurationMs? }, generation)` | 原子写入独立评分和断点，返回对应流水。重复使用同操作 ID 和同评分返回原流水，不同评分或失效展示返回 `stale-operation`。时长按本次实际前台毫秒计，默认 0，每次最多 60,000 毫秒。 |
| `getConsolidationSummary(id)` | 返回会话、评分次数、四档分布、去重词数和合计时长。 |
| `getConsolidationRoundReview(id, expectedGeneration?)` | 纯只读返回本轮真实已评分词表与明细（`ConsolidationRoundReview`）：基于 `consolidationRatings` 的 `[sessionId+position]` 复合索引，独立返回 `scoredCount`（评分总次数）、`uniqueWordCount`（不同词数）、按词聚合的 `words`（含每词 `ratingCount`、`latestRating`、`ratings`、`inPending`、`isRepeating`、`isCurrent` 及不猜测缺失词条的 `word`/`phonetic`/`translation`/`resolved`）与按位置顺序排列的 `ratings` 明细。保留同词多次合法重复评分，绝不写入任何背诵/拼写/巩固表；传入 `expectedGeneration` 时校验持久代次。 |
| `startNewConsolidationRound(id, generation, requestId?)` | 同日从已完成会话开始新一轮，在原词本按原范围与顺序重取候选。跨日从当天的候选上下文调用 `startConsolidationSession`。 |
| `getConsolidationDailyStats(from, through)` | 按实际评分日返回有巩固记录的日期，范围含首尾，汇总评分次数、四档分布、去重词数、用时和涉及的轮次数。供 4A 使用。 |

- 当前本成员可用任何词本产生的同一 `WordId` 背诵评分。按原评分的 `studyDate` 读取。`earlyReview` 算复习，同一词有新学和复习时可出现在两个筛选内，全部列表仅一条。空词本或无记录时返回空候选。巩固评分和每日额度不参与候选查询。
- 断点视图保留 `session.studyDate`，并另有 `currentStudyDate`。往日练习可按原 ID 继续，最新评分按实际评分日统计。重新开当天练习须重新取得候选上下文；旧上下文失败为 `study-date-changed`。切换词本返回 `book-changed`，删除词本返回 `book-deleted`，原历史可读。
- 后台背诵新增记录不会加入现有轮次。待办词已移除或背诵卡首次学习时间发生变化时跳过。若待办全部失效，读取显示 `no-pending-words`，显式恢复会保存完成状态。Again 后优先间隔三个其他词，待办不足时允许提前。独剩重复项要明确继续。重复中的 Hard 继续排队，Good 和 Easy 退出重现。
- 所有巩固写入必须使用形成意图时的 `generation`。迁移保持代次，恢复推进代次，旧写入返回 `generation-changed`。巩固不调用 FSRS 调度器，也不写入原背诵或拼写数据。
- 两种创建操作均接受可选的小写 UUID 请求 ID。调用方为一次明确的创建意图生成一个 ID，连同原代次和参数保留至成功或放弃。同一请求已创建会话时，重试返回原会话的最新断点，即使已经推进、跨日或已主动放弃（返回 `state: 'abandoned'`，绝不重新创建或复活）。重用 ID 但更改参数、入口或来源轮次会返回 `request-conflict`。新意图使用新 ID。空候选没有创建会话，也不占用 ID。省略 ID 沿用每次调用独立创建的兼容行为。标识保存在现有会话主键中，不增加数据库字段或备份版本。
- **已放弃巩固轮次语义（8C-2a）**：统一通过 `src/lib/session-state.ts` 判定活跃/自然完成/已放弃（`abandonedAt !== undefined`）。已放弃轮次从 `listResumableConsolidationSessions` 排除；`getConsolidationSession` 返回 `state: 'abandoned'`（`current: null`）；`resumeConsolidationSession` 返回只读 `state: 'abandoned'` 零写入；`startNewConsolidationRound` 抛出 `ConsolidationError('round-abandoned')`；`rateConsolidation` 对已提交的合法 `operationId` 同评分保留原有幂等返回（异评分抛 `stale-operation`），对未提交的新/旧 `operationId` 统一拒绝；`getConsolidationSummary` 与 `getConsolidationRoundReview` 继续只读返回已保存评分与时长，且已放弃轮次词表中 `inPending`、`isRepeating`、`isCurrent` 恒为 `false`。

## 独立拼写

从 `src/services/spelling-sessions.ts` 导入公开服务，从 `src/types/spelling.ts` 导入训练选项、出题方式及提示类型。

```ts
getSpellingCandidates(options: SpellingTrainingOptions): Promise<SpellingCandidates>
getDailySpellingPlan(): Promise<DailySpellingPlan & { generation: DataGeneration }>
updateDailySpellingPlan(target: number, expectedStudyDate: StudyDate, generation: DataGeneration): Promise<DailySpellingPlan & { generation: DataGeneration }>
createSpellingRequestId(): string
startSpellingSession(input: StartSpelling, generation: DataGeneration): Promise<SpellingSessionView | null>
getSpellingSession(id: string): Promise<SpellingSessionView>
getSpellingRoundSnapshot(id: string, generation: DataGeneration, feedbackOperationId?: string): Promise<SpellingRoundSnapshot>
getSpellingHint(input: SpellingOperation, kind: SpellingHintKind, generation: DataGeneration): Promise<{ operationId: string; hint: SpellingHint; hintsUsed: SpellingHintKind[] }>
submitSpellingAnswer(input: SubmitSpelling, generation: DataGeneration): Promise<{ review: SpellingReview; expected: string; comparison: SpellingComparison }>
leaveSpellingSession(id: string, generation: DataGeneration): Promise<SpellingSessionView>
resumeSpellingSession(id: string, generation: DataGeneration): Promise<SpellingSessionView>
listResumableSpellingSessions(): Promise<{ generation: DataGeneration; sessions: SpellingSession[] }>
getSpellingSummary(id: string): Promise<SpellingSummary>
getSpellingRoundReview(id: string, expectedGeneration?: DataGeneration): Promise<SpellingRoundReview>
getSpellingStatistics(options?: SpellingStatisticsOptions): Promise<SpellingStatistics>
```

- `SpellingTrainingOptions.prompt` 是 `translation` 或 `dictation`。选词 `selection` 支持 `daily`、`randomLearned`、`unpracticed`、`incorrect`、`manual`。可传正整数 `limit`。手动模式传 `wordIds`，按请求顺序去重并取当前本成员。已背诵按背诵卡的首次学习时间判断，随机训练用均匀洗牌。错词训练取最新结果为错误的卡片，按其最近评分时间倒序。
- 候选返回当前 `wordbookId`、`generation`、`plan`、`wordIds` 和 `unavailableWordIds`。释义采用个人或内置释义的首个非空行。缺少释义的候选列入 `unavailableWordIds`，可以重新请求听写。已入队的释义随后缺失时，题目返回带 `fallback: 'translation-unavailable'` 的听写信息。调用方在点击时将听写题的 `pronunciation` 交给 `src/services/pronunciation.ts` 的 `playWordPronunciation`。该服务默认使用现有设备本地英音、美音，可注入其他音源。
- 每日目标取当日计划、默认目标或 0。更新时保留新词、背诵复习目标和既有流水。普通每日评分按实际学习日和 `WordId` 全局去重。每日候选优先取已到期卡，按 FSRS 可提取性、到期时间、单词标识排序，再按词本顺序补未拼写词。已学未到期的卡片不加入普通每日任务。选词范围为 `daily` 以外的训练无此额度限制。
- `StartSpelling` 在选项之外接收 `requestId`、`wordbookId` 和 `studyDate`。为一次开始动作生成一个请求 ID 并保留原代次。相同请求重试返回同一会话的当前状态，参数冲突返回 `request-conflict`。有意开始另一轮使用新 ID。空候选返回 `null` 且不创建会话，该 ID 再次请求会重新取候选。首次开始在写事务内校验当前本和学习日。
- 新会话的 `queue` 是固定的 `WordId[]`。读取当前题为只读操作。恢复或离开会保存跳过失效项后的游标。移出成员后跳过其未答项，已跳过的项即使重新加入也不会倒退。切本返回 `book-changed`，调回原本可续学。删除原本返回 `book-deleted`，保留断点和历史。跨本共享卡片及流水。普通每日断点会跳过当天已计入完成量或变为未到期的词，额度不足时返回 `quota-reached`，额度恢复后可继续。起始日随会话保留，流水使用评分时的学习日。
- 题目带不透明的 `operationId`，提交与提示都传该 ID、`sessionId` 和原代次。提示 `first-letter`、`length`、`partial-letters` 在返回前持久化，同类提示重复请求无额外写入。答案比较仅忽略首尾空白和大小写，错误对比使用规范化后字符串的 Unicode 码点下标。显式提交空答案会得到全遗漏和 Again。提示后答对映射 Hard，未提示答对映射 Good。Again 和 Hard 将连续次数归零，第三次连续 Good 后状态为 `mastered`。
- 同一队列项仅接受一次答案。重复提交相同规范化答案返回最初的结果，改答返回 `stale-operation`，时长采用首次成功提交值。核心校验代次、提示和游标并写入卡片、流水和断点。FSRS 在事务外初始化，事务内确认记忆保持率后计算调度。初始化期间保持率变动返回 `settings-changed`，可用同一代次重新发起同一提交。
- `getSpellingRoundSnapshot` 在同一个只读事务内验证指定代次，读取实际断点、结束状态下的总结和可选的指定反馈，返回 `{ view, summary, feedback }`。反馈复用提交结果的 `{ review, expected, comparison }` 形状。只有指定流水与会话、操作 ID、已通过的队列位置和单词匹配，而且没有更后位置评分时才返回反馈。跳过未评分项可以推进游标。流水缺失或不匹配、已有更后评分、词本已切换或删除时，反馈为 `null`。旧代次仍返回 `generation-changed`，旧会话和流水沿用原读取兼容性。
- `getSpellingRoundReview(id, expectedGeneration?)` 在单一只读事务（`runtimeState4`、`settings`、`wordbooks`、`wordbookMembers`、`learningSessions`、`spellingReviews` 及词条内容表）中通过 `[sessionId+reviewedAt]` 复合索引读取该拼写轮次的真实持久化 `spellingReviews` 记录（严禁使用 `queue.slice(0, position)`、当前 `spellingCards` 最新状态或全局错词集合代替）。返回 `SpellingRoundReview`：包含会话与词本状态（`wordbookExists`、`isActiveWordbook`、`studyDate`、`currentStudyDate`、`generation`、`prompt`）、`totalReviewCount`、`uniqueAnsweredCount`、`totalMistakeReviewCount`、`uniqueMistakeWordCount`、按 `(position, reviewedAt, id)` 排序的 `answered` 列表（不含用户错误输入 `submission.answer`，缺失词典或无法解析词条返回 `resolved: false, word: null` 而不猜测拼写，保留合法评分历史与 `inWordbook` 标记），以及按首次 `Again` 顺序去重的 `mistakes` 列表（仅 `Again` 纳入，含显式空答案；`Hard` 提示后拼对与 `Good` 无提示拼对不纳入；同词多次 `Again` 或先 `Again` 后答对均保留在本轮错词中，并区分 `againCount` 与 `latestRating`，附带 `canPracticeWithTranslation` / `canPracticeWithDictation`）。传入 `expectedGeneration` 时校验持久代次。纯只读零写入；用户主动点击「重练本轮错词」时复用既有 `startSpellingSession`（`selection: 'manual'`、不传 `limit`、绑定 `requestId`/`wordbookId`/`currentStudyDate`/`generation`），绝不自动切本或修改历史轮次。
- 调用方提交单题累计有效前台毫秒数，按每题最多 60,000 ms 记入已评分流水与会话，未评分停留不入账。会话总结提供评分分布、次数、去重词数、正确率和累计有效用时。独立统计支持 `from`、`through` 两端包含及可选 `wordbookId`，返回当前卡片状态计数、区间评分汇总和逐日汇总。按本统计取当前成员的全局拼写状态及历史，全局统计保留已删除成员或词本的卡片和历史。
- 保留 `SpellingMode` 六个旧值。新会话在旧字段写入与题型相同的 `translation` 或 `dictation`，选词范围另存在 `spelling.request`。旧会话没有提示信息，继续时起始提示为空、旧听写方式保留，其他旧模式使用释义或听写回退。既有流水保留评分，缺少来源时不计入每日额度，缺少逐题用时的历史只在原会话中保留累计时长。
- 非空 `spelling.request` 使用正式入口生成的 `spelling:<requestId>` 会话标识，手动队列必须是规范化请求词表的有序子序列。孤立流水占用的会话 ID 返回 `request-conflict`，缺少已推进断点的重放返回 `stale-operation`。统计与备份共用日历日期校验，单日区间有效。
- **3B 临时前端接入事项。** 把 `operationId` 和形成操作意图时的数据代次成对保留。恢复后禁止把旧操作 ID 与新代次重组，须重新读取题目、重新形成用户意图。听写界面须处理发音开始之后的异步失败反馈，当前同步返回值仅表示发音请求的即时结果。
- **已放弃拼写轮次语义（8C-2a）**：仅 `mode === 'spelling'` 支持 `status: 'abandoned'` 终态（背诵轮次绝不允许）。统一通过 `src/lib/session-state.ts` 判定活跃/完成/放弃。已放弃轮次从 `listResumableSpellingSessions` 排除；`getSpellingSession` 与 `getSpellingRoundSnapshot` 返回 `state: 'abandoned'`（`current: null`，附带 `summary` 供只读查看已提交记录，不返回最后答题反馈）；`leaveSpellingSession` 与 `resumeSpellingSession` 不复活也不二次写入，返回 `state: 'abandoned'`；`startSpellingSession` 收到旧 `requestId` 同参数重放返回 `state: 'abandoned'` 不重建，异参数仍抛 `request-conflict`，新 `requestId` 可正常创建独立新轮次；`getSpellingHint` 拒绝继续获取提示（`stale-operation`）；`submitSpellingAnswer` 对已合法提交的 `operationId` 同规范化答案保持幂等重放（零写入、异答案抛 `stale-operation`），对未提交的 `operationId` 一律拒绝（`stale-operation`）；`getSpellingSummary` 与 `getSpellingRoundReview` 继续只读返回放弃前真实评分。

## 未完成轮次管理与主动放弃（8C-2a）

从 `src/services/session-abandon.ts` 导入公共服务与 `SessionAbandonError`，从 `src/types/session-abandon.ts` 导入全部输入输出类型。本批仅交付数据基础设施与核心业务服务，不涉及背诵轮次放弃；正式管理界面与危险确认弹层留待 8C-2b。

```ts
listUnfinishedSpellingSessions(expectedGeneration?: DataGeneration): Promise<UnfinishedSpellingSessionList>
listUnfinishedConsolidationSessions(expectedGeneration?: DataGeneration): Promise<UnfinishedConsolidationSessionList>
previewAbandonSession(request: AbandonSessionPreviewRequest): Promise<AbandonSessionPreview>
abandonSpellingSession(input: ConfirmAbandonSessionInput, generation: DataGeneration): Promise<AbandonSessionResult>
abandonConsolidationSession(input: ConfirmAbandonSessionInput, generation: DataGeneration): Promise<AbandonSessionResult>
createSessionAbandonService(database: WordFlowDatabase, clock?: () => Date)
```

- **异步错误契约与必填代次**：全部五个公共异步函数（含三个只读查询/预览函数与两个写函数）均统一返回 Promise，参数非法时以 rejected Promise 拒绝（绝不在调用表达式阶段同步抛错，确保 `.catch()` 与 `Promise.all` 可可靠捕获）。`listUnfinishedSpellingSessions`、`listUnfinishedConsolidationSessions` 支持可选 `expectedGeneration?: DataGeneration`；`abandonSpellingSession` 与 `abandonConsolidationSession` 的 `generation: DataGeneration` 为**必填**非负安全整数，省略、`undefined`、`null` 或非法数值均拒绝为 `SessionAbandonError('invalid-input')`。
- **未完成轮次只读查询（`listUnfinishedSpellingSessions` / `listUnfinishedConsolidationSessions`）**：在单一只读事务内读取真实持久化活跃轮次（拼写基于 `[mode+scope+status]` 索引排除自然完成与已放弃；巩固读取 `completedAt === null && abandonedAt === undefined`），覆盖当前词本、非当前词本、已删除词本、历史学习日、额度耗尽、临时移出成员及 `awaiting-continuation` / `no-pending-words` 等全部不可直接续练的残留断点。零写入，绝不自动完成、裁剪或修复任何轮次。
  - 真实已答/已评分计数来自持久化 `spellingReviews`（`[sessionId+reviewedAt]` 索引）与 `consolidationRatings`（`[sessionId+position]` 索引），明确区分 `scoredCount`（真实评分次数）、`uniqueAnsweredCount` / `uniqueScoredWordCount`（唯一词数）、`remainingCount`（持久剩余队列数）与 `actionableRemainingCount`（当前可立即作答剩余数），绝不使用 `position` 冒充真实已答数，绝不暴露用户原始拼写输入 `submission.answer`。
- **放弃影响只读预览（`previewAbandonSession`）**：在单一只读事务内校验输入、持久代次（支持可选 `expectedGeneration`）及轮次状态，返回完整展示信息、当前 `generation` 与加固的 64 位无歧义结构化快照签名 `confirmation`：
  - **代次绑定**：`confirmation` 显式纳入持久 `generation`（预览采用只读事务实际读取的代次，写事务采用经 `runDataWrite` 核实后的代次），同结构全量恢复后即使业务字段完全一致，旧 `confirmation` 配合新 `generation` 亦必须失效（`preview-changed`）。
  - **完整待办资格绑定**：预览与写事务在同一事务内复用一致的有效资格计算——拼写 `wordbook` 作用域核实来源词本 `wordbookMembers`，`allWordbooks` 作用域加载完整现存词本范围核实任一现存词本成员资格（与 `listUnfinishedSpellingSessions` 及 `getSpellingSession` 保持一致；来源词本已删则 `book-deleted`），`daily` 拼写另对持久剩余有效目标绑定各自当前持久化 `SpellingCard` 状态；巩固核实 `pending` 在来源词本的成员存在性及关联 `recallCards.firstLearnedAt === snapshot.firstLearnedAt`。
  - **排除无意义噪声**：排除纯展示性的 `activeWordbookId`、自然时钟推进、自然跨学习日、无关词条成员增删、无关词本修改、无关评分、单纯因时间自然到期产生的候选变化及 `dailyPlans` 目标调整，避免无意义冲突。纯只读零写入。
- **原子放弃写入（`abandonSpellingSession` / `abandonConsolidationSession`）**：包裹在 `trackAppWrite` 与 `runDataWrite` 中，要求显式 `confirmed: true`、匹配的 `kind`、非空 `sessionId`、有效 `confirmation` 与预览绑定的必填 `generation`。拼写写事务锁定 `wordbooks`、`wordbookMembers`、`spellingCards`、`learningSessions`、`spellingReviews`（及 `runtimeState`）；巩固写事务锁定 `wordbooks`、`wordbookMembers`、`recallCards`、`consolidationSessions`、`consolidationRatings`（及 `runtimeState`）。在单一原子写事务内严格按以下错误优先级核验：
  1. 非法参数（非对象、空白/非法 `sessionId`、`kind` 与函数不匹配、`confirmed !== true`、空白 `confirmation`、省略或非法非负安全整数 `generation`）→ `SessionAbandonError('invalid-input' | 'confirmation-required')`；
  2. 持久代次变化或不可读 → `DataGenerationError('generation-changed' | 'generation-unavailable')`（绝不把代次不可读误报为已恢复）；
  3. 轮次不存在或拼写入口命中背诵会话 → `SessionAbandonError('session-not-found')`；
  4. 已自然完成 → `SessionAbandonError('already-completed')`；
  5. 已经放弃 → `SessionAbandonError('already-abandoned')`（零写入，保留首次 `abandonedAt`，绝不二次写入或伪造成功结果）；
  6. 预览后代次跨快照复用、进度/队列/有序有效待办资格/评分/提示/来源词本变化或伪造/串用确认快照 → `SessionAbandonError('preview-changed')`；
  7. 校验通过后按 `max(clock(), startedAt, updatedAt, 本轮已提交评分/巩固最大时间戳)` 生成合法 `abandonedAt`（时钟返回非合法日期/时间戳时以 `invalid-input` 拒绝且零写入），仅更新目标轮次单条记录（拼写：`status: 'abandoned', completedAt: null, abandonedAt, updatedAt: abandonedAt`，存在 `spelling` 时清空 `hintsUsed: []`，无 `spelling` 保持省略，保留原 `queue`/`position`/`startedAt`/`activeDurationMs`/`spelling.request`；巩固：`completedAt: null, abandonedAt, updatedAt: abandonedAt, continuedWordId: null`，保留 `snapshot`/`pending`/`repeating`/`position`/`lastWordId`/`activeDurationMs`）。
- **13 表零副作用隔离**：合法放弃除目标轮次单条记录外，严禁修改 `spellingCards`、`spellingReviews`、`recallCards`、`recallReviews`、`consolidationRatings`、`dailyPlans`、`wordNotes`、`settings`、`wordbooks`、`wordbookMembers`、`customWords`、其他轮次记录及 `runtimeState4.generation`；任何事务故障整笔回滚。
- **`SessionAbandonError.code`**：`'invalid-input'`、`'confirmation-required'`、`'session-not-found'`、`'already-completed'`、`'already-abandoned'`、`'preview-changed'`。

## 每日计划与首页

从 `src/services/daily-recall-plan.ts` 导入计划服务，从 `src/services/home-learning.ts` 导入首页服务。

```ts
interface DailyRecallPlan {
  studyDate: StudyDate
  targets: { newWordTarget: number; reviewTarget: number }
  completed: Record<'new' | 'review' | 'earlyReview', number>
  remaining: Record<'new' | 'review', number>
}
interface ResumableRecallSession {
  sessionId: string
  source: 'selected' | 'earlyReview'
  wordbookId: WordbookId
  wordbookName: string
  state: 'ready' | 'awaiting-continuation' | 'book-changed'
  pending: Record<RecallTask, number>
  updatedAt: number
}
getDailyRecallPlan(): Promise<DailyRecallPlan>
updateDailyRecallPlan(patch: Partial<DailyRecallPlan['targets']>, expectedStudyDate?: StudyDate, generation?: DataGeneration): Promise<DailyRecallPlan>
getHomeLearningData(): Promise<HomeLearningData>
getHomeReviewForecast(): Promise<{
  generation: DataGeneration
  wordbookId: WordbookId | null
  scope: 'wordbook' | 'allWordbooks'
  readAt: number
  studyDate: StudyDate
  dayBoundaryMinutes: number
  dueNow: number
  laterToday: number
}>
listResumableRecallSessions(): Promise<ResumableRecallSession[]>
```

- 以设备本地学习日为单位，计划对所有词本共用。已有当日计划优先，其次使用已配置的默认目标。初始新词 20、复习 100。每次可更新一项或两项，值为非负安全整数。拼写目标保留当日已有值或设置值，均缺省时以 0 填充现有记录结构。
- `completed.new` 和 `completed.review` 取普通队列在实际评分学习日内、按 `WordId` 和任务去重的流水。`completed.earlyReview` 另计所有提前复习的去重词数。调低目标时实际完成量保留，`remaining` 最小为 0。单词状态重置后历史评分仍参与原学习日的计划完成统计。
- 编辑界面将草稿绑定打开时的 `studyDate`。学习日变化时返回 `DailyRecallPlanError('study-date-changed')`，应重新读取并要求再次确认。前台刷新先发现换日时同样需要确认。无效输入返回 `invalid-input`。读写均使用当前的日界线。
- `getHomeReviewForecast` 在一个只读事务内读取 runtimeState4、settings、wordbooks、wordbookMembers、recallCards。取得快照后仅采样一次时钟，返回毫秒时间戳及按当时日界线计算的学习日。无有效当前本时返回空 ID 和两个零。单本取该本成员，跨本取现存词本成员并按 WordId 去重。只计 firstLearnedAt 非空的背诵卡，dueAt ≤ readAt 计入 dueNow，之后同一学习日计入 laterToday。无计划上限，不计拼写、历史流水或已移出全部词本的卡。
- 预测独立于首页学习队列，失败不阻塞学习。核对快照词本、学习日及持久代次后展示，generation 只用于识别只读结果。恢复后原写意图仍绑定原代次，不能以预测代次重试。密集卡片按唯一主键在原事务内分批，最坏时间随词本、成员与卡片总量线性增长。
- 首页返回 `wordbook`、`progress { total, learned, unlearned, mastered, due, percent }`、`plan` 和 `available { new, review }`。`progress` 统计当前本，`percent` 为 0–100，空本为 0。`available` 是当前时刻、范围及额度下新建普通队列的实际候选数，包含可继续巩固或重新学习的已计数词。`plan.remaining` 可为 0，此时仍应根据 `action` 启用学习入口，并使用 `available` 显示可学数量。尚未选中有效词本时返回 `wordbook: null`，进度与可学数量均为 0。
- `action` 取 `continue`、`start` 或 `none`。`continuation` 为当前本与范围的有效普通断点，包含 `sessionId`、`state` 和按任务去重的 `pending`。选继续时按 ID 打开会话，用户明确继续巩固时调用 `resumeRecallSession`。首页读取会预判断点是否仍有可用任务，实际推进和写入交给会话服务。保持率并发修改时可收到 `RecallError('settings-changed')` 并重读。
- `listResumableRecallSessions` 在只读事务中查询仍存在有效待办的活跃 `selected`（指定词学习）与 `earlyReview`（主动提前复习）背诵断点，排除已完成、成员/到期状态失效及起始单词本已删除的会话；属于非当前单词本的活跃断点以 `state: 'book-changed'` 标记，按当前词本优先及 `updatedAt` 倒序返回，供首页使用原 `sessionId` 恢复。
- 首页快照与当前本以 `wordbook.id` 核对。切本和重读期间停用依赖快照的操作。前台每 30 秒、重新可见和 `pageshow` 时重读，并合并同一上下文的在途请求。

```ts
const home = await getHomeLearningData()
const updatedPlan = await updateDailyRecallPlan({ reviewTarget: 50 }, home.plan.studyDate, generation)
```

## 完整学习词表

从 `src/services/learning-word-list.ts` 调用。

```ts
listLearningWords(wordbookId: WordbookId, options?: LearningWordListOptions): Promise<LearningWordListPage>
```

- `options.search` 为不区分大小写的子串，匹配英文拼写或简要中文释义。释义取个人释义首个非空行，缺省时取内置释义首个非空行。结果使用精确 `WordId`，仅大小写有别的条目保持独立。
- `filter` 可为 `all`、`learned`、`unlearned`、`due`、`mastered`、`unpracticed`、`practiced`、`spellingIncorrect`，默认 `all`。`sort` 可为 `alphabetical`、`importOrder`、`learnedAt`、`dueAt`、`familiarity`，默认 `importOrder`。`direction` 默认 `asc`，也可传 `desc`。相同值按导入位置和词标识稳定排列，日期缺失排在末尾。熟练程度按未学习、已学习、已熟练从低到高，同组按 FSRS 稳定性排序。
- 返回 `{ total, items }`。`total` 为整个目标本内搜索、筛选后的数量。按照筛选和排序结果分页，`offset` 默认 0，`limit` 默认 100，范围 1–500。每行有 `wordId`、`word`、`position`、`translation`、`recallStatus`、`spellingStatus`、`firstLearnedAt`、`nextReviewAt` 和 `isDue`。参数无效或词本失效时抛出对应的 `WordbookError`。
- 首页与词表共用状态口径。首次有效背诵评分后为已学习，词表 `recallStatus: 'learning'` 表示已学习且当前处于学习或重学阶段。处于 FSRS `review` 的已学词为 `mastered`，无已学卡片的词为 `unlearned`。`isDue` 表示已学习且下次复习时间 `<=` 当前时刻，可以与已熟练同时成立。首页的实际可学数量同时应用普通队列的任务归属、范围及额度规则。拼写状态取独立拼写卡，缺卡视作 `unpracticed`。
- 批量复制、移动、移出成员沿用 `copyWordbookWords`、`moveWordbookWords`、`removeWordbookWords`。传入选中的 `WordId`。移出只删当前本的成员关系，保留全局学习记录和个人内容。单词详情用 `getWordDetails` 和词历史查询，所选词学习用 `startSelectedRecallSession`。

```ts
const page = await listLearningWords(book.id, { search: 'apple', filter: 'due', sort: 'dueAt', limit: 50 })
```

## 背诵状态重置

从 `src/services/recall-reset.ts` 调用。操作前展示 `preview.affected`、其中共享卡片的全部词本和 `preview.pendingItems`。`missing` 列出已离开当前本的选择，`unchanged` 是仍在本内且没有背诵卡的词数。

```ts
previewSingleRecallReset(wordId: WordId, expected: DataGeneration): Promise<SingleRecallPreview>
resetSingleRecall(input: Pick<SingleRecallPreview, 'wordId' | 'generation' | 'confirmation'> & { confirmed: true }):
  Promise<{ reset: number; removedPending: number }>
previewRecallReset(wordbookId: WordbookId, wordIds: readonly WordId[]): Promise<RecallResetPreview>
resetWordRecall(input: Pick<RecallResetPreview, 'wordbookId' | 'wordIds' | 'confirmation'> & { confirmed: true }, generation?: DataGeneration):
  Promise<{ reset: number; removedPending: number }>
```
- DEC-02 详情页只接受一个规范 WordId，无需所属词本。只读预览返回 wordId、generation、hasCard、wordbooks（有效共享词本 id/name）、pendingItems、affectedSessions 和 confirmation。凭据为当前服务实例签发的内存对象，按引用原样传回，不可序列化、复制或跨来源使用。
- 单词提交由 trackAppWrite 跟踪。runDataWrite 先校验持久代次，再比对目标、卡片、累计评分数、有效成员、名称和相关活跃会话全值。非法输入 invalid-input，未明确确认或凭据未签发 confirmation-required，范围变化 preview-changed（重新预览并人工确认），无卡 no-card。generation-changed 终止旧意图，generation-unavailable 只读核对。原词本接口保留成员筛选和批量语义。


- 操作者明确确认当前背诵进度和排程的清除后，将原预览和 `confirmed: true` 一并提交。`confirmation` 为服务生成的不透明快照。服务在同一事务内重新核对卡片、共享词本及受影响的待办；需要重新确认时返回 `RecallResetError('preview-changed')`，缺少确认时返回 `confirmation-required`。
- 重置清除同一 `WordId` 的全局背诵卡和活跃背诵会话中该词的未评分项。评分前缀、评分历史、计划完成量、历史会话用时、拼写卡和流水、成员、词条和笔记均保留。重置词作为当前本的未学候选，若已计入当日普通 `new` 任务，再次学习沿用原完成量。界面刷新各受影响词本的进度、词表和词条详情。已打开的旧评分操作按现有 `stale-operation` 路径重新读取。

## 拼写状态重置

从 `src/services/spelling-reset.ts` 调用，公共类型从 `src/types/spelling.ts`（及本模块）导出。

```ts
previewSpellingReset(request: SpellingResetRequest): Promise<SpellingResetPreview>
resetSpellingState(input: ConfirmSpellingResetInput, generation?: DataGeneration): Promise<SpellingResetResult>
createSpellingResetService(database: WordFlowDatabase)
```

- **来源与目标规范化**：支持单词本批量来源 `{ kind: 'wordbook', wordbookId }`（校验词本存在并区分当前成员与 `missingWordIds`）与全局词条详情来源 `{ kind: 'word' }`（允许重置已不在任何词本中的全局拼写卡）。请求中的 `wordIds` 按调用顺序去重，严格校验 `WordId` 规范格式，按精确 `WordId` 区分大小写与自定义词条，绝不模糊匹配或静默截断。`source.kind === 'word'` 在规范化、合法性校验与去重后**严格仅允许单一目标**（`wordIds.length === 1`，如 `[apple]`、`[apple, apple]` 允许，`[]`、`[apple, banana]` 在预览与重置两端统一抛出 `SpellingResetError('invalid-input')`）；批量重置必须使用合法 `wordbook` 来源。
- **代次参数严格校验**：`previewSpellingReset` 的可选 `expectedGeneration` 与 `resetSpellingState` 的可选 `generation`（省略时保留既有默认 `0` 兼容语义）均严格按 `DataGeneration` 契约校验（必须为非负安全整数 `Number.isSafeInteger(v) && v >= 0`）；传入负数、`NaN`、`Infinity`、小数、超安全整数、字符串或 `null` 时统一抛出 `SpellingResetError('invalid-input')`（绝不误报 `DataGenerationError('generation-changed')`，且零写入）；真实旧代次与缺失代次记录继续分别抛出 `DataGenerationError('generation-changed')` 与 `DataGenerationError('generation-unavailable')`。
- **只读预览（`previewSpellingReset`）**：在单一只读事务内读取 `runtimeState4`、`settings`、`wordbooks`、`wordbookMembers`、`spellingCards`、`spellingReviews`、`learningSessions`，绝不初始化数据、不写入任何表、不更新时间戳。返回选择总数（`selectedCount`）、可重置拼写卡集合与数量（`resettableWordIds` / `resettableCount`，仅 `status !== 'unpracticed'` 的现存卡片）、无卡无需重置集合与数量（`unpracticedWordIds` / `unpracticedCount`）、缺失成员（`missingWordIds` / `missingCount`）、真实受影响词本与共享其他词本（`affectedWordbooks` / `sharedOtherWordbooks`）、阻断的活跃拼写轮次明细（`blockingActiveSessions`，含 `blockedWordIds` 与已临时移出该轮次来源词本但断点未推进的子集 `removedFromSessionWordbookIds`）、是否允许重置（`canReset`）、读取时的持久代次（`generation`）与结构化快照摘要（`confirmation`）。传入合法 `expectedGeneration` 且与持久代次不一致时抛出 `DataGenerationError('generation-changed')`。
- **事务原子性与并发校验（`resetSpellingState`）**：包裹在 `trackAppWrite` 与 `runDataWrite` 中，在同一写事务内顺序核对：① 持久数据代次（最高优先级，`generation-changed` / `generation-unavailable`）；② 来源词本有效性（`WordbookError('wordbook-not-found')`）；③ 活跃拼写轮次阻塞上下文（`SpellingResetError('active-session-conflict')`，批量集合含任意受阻目标即整批原子拒绝）；④ 结构化确认快照 `confirmation`（覆盖来源、成员归属、每张目标 `SpellingCard` 全字段、目标词 `spellingReviews` 计数防同毫秒重置再练 ABA 竞态、共享词本集合及阻断轮次上下文含 `removedFromSessionWordbookIds`；不依赖 `activeWordbookId`、时钟/跨日或无关词条，变更时抛出 `SpellingResetError('preview-changed')`）；⑤ 可重置数量非零（`SpellingResetError('no-resettable-words')`）。校验通过后按 1,000 条分块在同一事务内仅删除明确目标 `spellingCards`，任何异常整笔回滚。
- **数据保留与重置后语义**：合法重置仅清除目标 `WordId` 对应的全局 `spellingCards`，所有共享该词的单词本同步恢复 `unpracticed`。完整保留 `spellingReviews`、历史正确率与有效时长、当日已完成拼写计数、已完成与历史会话、8B 错词/已答记录、`recallCards`/`recallReviews`、`consolidationSessions`/`consolidationRatings`、词本与成员、自定义词条、个人笔记、`dailyPlans`、`settings` 及 `runtimeState4.generation`。下次合法拼写评分按全新拼写卡重新建立排程与连续无提示拼对次数（从 0 重新累计，绝不从历史流水拼接），且无 `spellingCard` 保留真实 `spellingReviews` 的状态与备份格式 v5 完整兼容。
- **活跃拼写轮次保守安全策略与 8C-2 衔接**：因既有拼写会话采用固定非空 `queue`、`operationId = ['spelling-v1', sessionId, position]` 与严格备份队列/位置/手动子序列校验，直接裁剪活跃拼写队列或自动推进游标会破坏 `operationId` 稳定性与备份兼容性；同时若某词仅被临时移出来源词本而 `session.position` 尚未持久推进，将其重新加入原词本后旧 `operationId` 仍可复活并重建已重置卡片。因此预览与写事务均采取保守阻断策略：只要 `isSpellingSessionActive(session)`（即 `session.mode === 'spelling'` 且 `session.status === 'active'`）、起始词本仍真实存在，且目标可重置 `WordId` 仍位于持久化 `queue.slice(Math.max(0, session.position))` 中，即必须纳入 `blockingActiveSessions` 并拒绝重置（`active-session-conflict`，零写入），不因临时移出原词本、当前不属于任何词本、已切换当前学习本、今日额度耗尽、当前未到期、已被其他轮次计入今日完成量、只读 `inspect` 临时跳过或跨学习日而放行。已自然完成轮次、**已主动放弃拼写轮次（8C-2a）**、已删除起始词本的失效轮次、持久游标已合法推进越过目标的轮次以及活跃轮次中已评分且不再待答（`index < position` 且未出现在后续待答中）的词条均正常放行；当同一单词被多个活跃拼写轮次引用时，仅放弃其中一个轮次不会解除其余仍活跃轮次的阻断。管理界面引导入口由 **8C-2b** 承接。
- **前端提交后代次核实与反馈语义**：`WordDetailPage` 与 `WordbookDetailPage` 在 `resetSpellingState` 成功返回后、向用户展示成功提示、通知父视图或把重读结果写入 React 状态前，均先后两次核实持久 `getDataGeneration()`（读取前与读取后），严格区分五类状态：① 写前恢复（`数据已恢复，旧操作未执行`）；② 写后恢复（终态最高优先级：`数据已恢复，刚才提交的重置可能已被恢复覆盖。请重新打开页面并核对当前数据。`，绝不弹出成功 Toast 或把 `G+1` 数据拼入 `G` 页面，且不可被迟到错误/刷新覆盖）；③ 写后代次暂时不可读（明确提示无法核实代次并提供严格只读重核，绝不误报已恢复或重复触发写事务）；④ 写后普通业务重读失败（保留已提交语义与只读重核，绝不误报写失败）；⑤ 同代次确认成功（准确提示并同步最新状态；若同代次下他页已重新练习建卡则如实展示最新卡片且绝不再次删除）。
- **`SpellingResetError.code`**：区分 `'invalid-input'`、`'confirmation-required'`、`'no-resettable-words'`、`'active-session-conflict'`、`'preview-changed'`；来源词本不存在抛出 `WordbookError('wordbook-not-found')`，代次异常抛出 `DataGenerationError`。

## 学习总结与单词历史

从 `src/services/recall-summary.ts` 和 `src/services/word-learning-history.ts` 分别导入。

```ts
getRecallSessionSummary(sessionId: string): Promise<RecallSessionSummary>
getWordLearningHistory(wordId: WordId, options?: {
  recall?: { offset?: number; limit?: number }
  spelling?: { offset?: number; limit?: number }
}): Promise<WordLearningHistory>
```

- `summary.newLearned` 是该会话内有效 `new` 评分覆盖的词数。复习 `reviewed` 按词去重并包含 `earlyReviewed`。`ratings` 统计每次成功提交的评分，包括同一词的巩固评分。`activeDurationMs` 为持久化会话前台时长，跨日仍按会话累计。`studyDate` 是会话起始日，`todayPlan` 给出读取时的学习日目标和剩余目标。
- 总结还提供 `state` 和未评分 `pending`，按 new、review、earlyReview 各自去重。暂停或删除起始本时，使用保存的断点；当前可继续时，按最新成员、卡片和额度计算。已提交的历史可在删除起始本后查询。
- 词历史在同一只读事务中返回 `recallCard: RecallCard | null`、`spellingCard: SpellingCard | null` 和 `recall`、`spelling` 两个独立的 `{ total, items }`。当前卡片缺失时对应值为 `null`。确认背诵重置后 `recallCard` 为 `null`，仍可读取背诵与拼写流水，以及已有的 `spellingCard`。两个分页分别设置，默认从 0 取 50 条，各允许 1–500。流水按评分时间倒序，同一时间按流水 ID 倒序，背诵流水附带 `source`。按精确标识查询，成员或词本移除后仍可读取保留的数据。

## 综合学习统计

从 `src/services/learning-statistics.ts` 导入。阶段 4A 已确认下列只读接口。

```ts
type StatisticsRange = '7d' | '30d' | '90d' | 'all'
getLearningStatistics(range?: StatisticsRange): Promise<LearningStatisticsSnapshot>
subscribeLearningStatistics(
  range: StatisticsRange,
  onSnapshot: (snapshot: LearningStatisticsSnapshot) => void,
  onError: (reason: unknown) => void,
): () => void
```

- `getLearningStatistics` 默认读取最近 7 天。四个选项均以单个只读事务返回，包含 `generation`、读取时刻 `readAt` 和按当前设置求得的 `studyDate`。无效范围以 `RangeError` 拒绝。订阅先报告初次结果，再在相关本地存储变化时重读，返回取消订阅函数。读取错误报告给 `onError`，显式重读可重新订阅。界面在重新可见、前台返回和学习日切换时刷新，并沿用应用的恢复通知。
- `current` 和 `wordbooks[]` 反映当前成员的总数、背诵已学、未学、熟练数，以及已拼写和四种当前拼写状态。各词本独立、全局按 `WordId` 去重。背诵熟练沿用 FSRS `review` 状态。拼写熟练为三次连续无提示拼对后的独立卡片状态。
- `lifetime` 是存留的累计评分历史。`history` 包含 `range`、`from`、`through`、`days` 和区间内的背诵、拼写评分汇总。每日与区间各自按 `WordId` 去重，同时返回实际评分次数。复习合计包含 `earlyReview`，提前复习另有次数及词数。拼写的 `correctCount` 为 `Hard` 加 `Good`，`accuracy` 在没有评分时为 `null`，有评分时为 0 至 1 的比率。移出成员、删除词本或重置背诵卡不影响保留的评分历史。
- 最近 N 天包含当前学习日，按流水保存的 `studyDate` 取闭区间，每天均有记录行。全部时间涵盖保存的最早和最晚记录及当前学习日，返回有记录日期和当前日，区间内其余日期按零记录呈现。`streak` 含当前及最长连续天数、有效学习日数与最后有效日期。以有效背诵或拼写评分的学习日并集计算，当前连续段可结束于当前日或昨日。巩固评分独立归属，每日返回评分次数、去重词数、评分分布、有效用时与该日评分覆盖的轮次。
- `history.time` 区分可日归属用时和缺少可日归属用时的评分次数，时长均为毫秒。背诵只在评分数与会话已完成位置匹配、累计用时符合单题 60 秒上限、起始日及全部评分保存日一致时将会话累计值归入该日。拼写采用保存的逐题时长。`lifetime.unallocatedRecallMs` 和 `unallocatedSpellingMs` 分别保留全库无法按日分配的已知会话时长，拼写按会话累计值扣除该会话已有逐题时长。今日巩固使用单独的逐题有效用时。
- `forecast` 分背诵、拼写，使用当前成员已学或已练卡片的 `fsrs.dueAt`。`dueNow` 包含 `overdue`，后者的到期学习日早于当前日。`laterToday` 为今天尚未到时刻的数量。`days` 涵盖明日起连续 30 个学习日，包含零到期日期。预测以读取时的排程为准，实际后续训练会改变数量。每日计划额度不参与这些计数。
- 沿用现有统计服务返回契约，统计仅读取当前数据库结构 v4 逻辑表（兼容备份格式 v5）和持久代次，未加载内置词典；已放弃的拼写与巩固轮次仅保留已实际提交的评分与用时，不伪造未完成评分。

## 独立数据导出

从 `src/services/export.ts` 导入纯只读服务与 `ExportError`，从 `src/types/export.ts` 导入导出数据类型。独立数据导出仅供查看、分享或个人归档，不能替代完整备份，无法用于恢复全部学习数据，且永不调用 `confirmBackupSaved` 或修改 `lastBackupAt` 及任何用户数据表。

```ts
previewWordbookExport(options: WordbookExportOptions): Promise<WordbookExportPreview>
exportWordbook(options: WordbookExportOptions, signal?: AbortSignal): Promise<WordbookExportResult>
previewLearningRecordsExport(options: LearningRecordsExportOptions): Promise<LearningRecordsExportPreview>
exportLearningRecords(options: LearningRecordsExportOptions, signal?: AbortSignal): Promise<LearningRecordsExportResult>
createExportService(database: WordFlowDatabase, clock?: () => Date, appVersion?: string)
```

### 单独导出单词本

- 必须显式绑定目标 `wordbookId`，支持导出当前词本与非当前词本，绝不改变 `activeWordbookId`。目标词本不存在时抛出 `ExportError('wordbook-not-found')`，绝不回退到其他词本。
- 在单一只读事务（`r!`）内读取 `runtimeState4`、`wordbooks`、`wordbookMembers`、`dictionaryImports`、`dictionary`、`customWords` 及按需读取 `wordNotes`、`recallCards`、`spellingCards`，事务结束后在内存中完成格式化。
- **TXT 格式（`text/plain;charset=utf-8`，无 BOM）**：按词本成员 `position` 升序每行输出一个真实拼写，保留原始大小写、连字符、空格与合法 Unicode，不附加序号、释义或标题，不合并不同 `WordId` 的大小写变体。
- **CSV 格式（`text/csv;charset=utf-8`，带 UTF-8 BOM `\uFEFF`，CRLF 换行）**：支持字段 `word`（必选）、`phonetic`、`translation`、`inflections`、`noteText`、`noteExamples`、`recallStatus`、`spellingStatus`、`recallNextReviewAt`、`spellingNextReviewAt`。默认仅勾选 `['word', 'phonetic', 'translation']`；个人笔记、个人例句及私人学习状态默认关闭。音标与中文释义沿用词条详情的自定义优先规则（忽略已被内置词条覆盖的导入空白占位）。背诵状态（`未学习` / `学习中` / `重学中` / `复习阶段`）与拼写状态（`未拼写` / `拼写错误` / `拼写正确` / `拼写熟练`）及各自下次复习时间分别独立读取，无卡、未学、未拼写或无有效时间戳时统一输出空字符串 `""`。
- **缺失词条与词典不可用**：仅将内置有效词典或 `customWords` 中实际存在拼写的成员视作可解析词条；绝不联网下载词典，绝不从 `WordId` 反向猜测拼写。预览与导出明确返回 `totalCount`、`exportableCount`、`unresolvedCount`、`unresolvedSignature`（覆盖全部无法解析成员的 `(position, wordId)` 确定性结构化签名，无缺失时为 `null`）与 `dictionaryAvailable`。存在无法解析词条且未显式传入 `includeResolvableOnly: true` 时抛出 `ExportError('unresolved-words')`；传入 `includeResolvableOnly: true` 与 `expectedUnresolvedSignature` 时在只读事务内校验当前无法解析集合未发生变化，不匹配则抛出 `ExportError('unresolved-changed')` 并拒绝生成；校验通过后导出有效子集并标记 `partial: true` 与 `skippedUnresolvedCount`。空词本或无可解析词条抛出 `ExportError('empty-export')`。
- **完整业务快照签名（`snapshotSignature`）**：词本导出签名使用长度前缀、类型标注的无歧义结构化哈希，覆盖全部成员身份/顺序、可解析与无法解析集合及全部已选输出字段（不受 `previewLimit` 限制，不含调用时刻 `at`；未选择笔记或卡片字段时不读取对应表，未选字段与无关词条变更不引发无意义失效）。

### 独立导出学习记录

- 支持任意非空组合模块 `['recall', 'spelling', 'consolidation']`，支持学习日预设 `'all'`、`'7d'`、`'30d'` 与 `'custom'`（`from` / `through` 两端包含）。历史记录严格按持久化字段 `studyDate` 过滤，不以当前日界线重算历史归属；默认包含全局合法历史（保留已删除词本、已移出成员、已重置背诵卡、缺失会话、多本共享与同日/同时间戳多次真实评分，按 `studyDate` → 时间戳 → 模块顺序 → 记录 `id` 稳定排序，绝不按词去重）。
- **CSV 格式（UTF-8 BOM，CRLF）**：每条真实评分或巩固记录一行，列包含 `学习日`、`记录时间`、`学习模块`、`单词`、可选 `词条标识`（`includeWordId: true`）、`任务或练习类型`、`原始评分`、`评分说明`、`所属词本`、`答题结果`、`答题用时（毫秒）`。背诵单题用时保持空值（禁止以会话均摊伪造）；拼写仅使用持久化 `submission.activeDurationMs`（缺失为空值）；巩固使用持久化 `activeDurationMs`；用时列输出合法纯数值。所属词本仅来自真实关联会话，跨词本会话标注跨词本，缺失会话或已删除词本保持空值，绝不按当前成员反推。严格排除用户实际输入的拼写答案（`submission.answer`）与个人笔记/例句。
- **JSON 格式（`application/json;charset=utf-8`）**：独立格式标识 `format: "wordflow-learning-records"`、`formatVersion: 1`，包含 `exportedAt`、`exportedAtIso`、`appVersion`、`notice`、`filter`、`summary` 与按模块分组的 `records.{recall, spelling, consolidation}`。不含完整备份 `tables`、`integrity`、`generation` 及敏感拼写输入或个人笔记；完整恢复入口 `validateBackup` 会以 `BackupError('invalid-format')` 明确拒绝该文件。
- **按格式完整快照签名（`snapshotSignature`）**：学习记录导出按所选格式分别计算结构化签名，CSV 覆盖全部实际输出表头与每行全部列（含 `taskLabel`、`outcome`、`wordbookLabel` 等），JSON 覆盖全部实际输出模块记录字段（含 `sessionId`、`sessionScope`、`sessionStudyDate`、`selection`、`order`、`prompt`、`legacyMode`、`source`、`hintsUsed`、`position` 等，不含 `exportedAt`）；仅影响 JSON 的元数据变更不会误失效无关 CSV 文件。

### 安全、代次与异常契约

- **CSV 公式注入防护与文本保真说明**：所有不可信文本列在 RFC 4180 转义前，对以 `=`、`+`、`-`、`@`、制表符、换行或前导空白后紧跟上述危险字符开头的内容统一前置单引号 `'`，同时完整保留原始文本中的逗号、引号、换行、中文、Unicode 与 Emoji；可信数值列（如毫秒用时）不加引号前缀以保持数值类型。若需原样文本保真，词表可选 TXT，学习记录可选 JSON。
- **文件名安全**：自动净化词本名称中的非法字符、路径分隔符、控制字符、Windows 保留名及超长内容（按 Unicode 码点截断），并附加本地时间戳与匹配 MIME 类型的扩展名。
- **持久代次与异常**：传入 `expectedGeneration` 时在只读事务内校验代次，不匹配抛出 `DataGenerationError('generation-changed')`，代次不可读抛出 `DataGenerationError('generation-unavailable')`。`ExportError.code` 区分 `'invalid-input'`、`'invalid-date-range'`、`'wordbook-not-found'`、`'empty-export'`、`'unresolved-words'`、`'unresolved-changed'`、`'aborted'`。

## 服务测试入口

背诵服务提供 `createRecallQueueService(db, clock?)`、`createRecallSessionService(db, clock?)`。可注入返回 `Date` 的时钟和独立 Dexie 连接。默认服务使用统一 Clock。

阶段 2B 的同类工厂为 `createDailyRecallPlanService(db, clock?)`、`createHomeLearningService(db, clock?)`、`createLearningWordListService(db, clock?)`、`createRecallSummaryService(db, clock?)`、`createRecallResetService(db, clock?)` 和 `createWordLearningHistoryService(db)`。

应用使用模块直接导出的默认服务。测试可通过 `createDictionaryService(db)`、`createDictionaryInitializer(db, options?)`、`createWordbookService(db)`、`createWordImportService(db)` 和 `createSettingsService(db)` 注入独立数据库。初始化测试工厂的可选设置为 `baseUrl?: string`、`fetch?: (url: string, init: RequestInit) => Promise<Response>`、`retryAttempts?: number`、`retryDelayMs?: number`。测试覆盖见 `src/services/*.test.ts`、`src/db/dictionary-import.test.ts` 及 `scripts/build-dict.test.ts`。
