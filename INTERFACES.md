# 界面层接口约定

界面层通过 `src/services/` 调用业务能力。公共 TypeScript 类型以 [src/types/index.ts](src/types/index.ts) 为准。类型变更经用户确认后，应在 PR 中说明并同步本索引。

## 公共类型索引

| 用途 | 类型 |
| --- | --- |
| 标识与时间 | `WordId`、`WordbookId`、`Timestamp`、`StudyDate` |
| 词典与个人内容 | `DictionaryEntry`、`CustomWord`、`WordNote` |
| 单词本与成员 | `Wordbook`、`WordbookMember` |
| FSRS 状态 | `FsrsMemoryState`、`FsrsCardState` |
| 背诵 | `RecallRating`、`RecallCard`、`RecallTask`、`RecallReview` |
| 拼写 | `SpellingRating`、`SpellingStatus`、`SpellingCard`、`SpellingReview` |
| 每日计划与会话 | `DailyTargets`、`DailyPlan`、`LearningSession`、`LearningScope`、`SpellingMode` |
| 设置 | `AppSettings` |

## 数据约定

- **词条标识**。用 `src/lib/word-identity.ts` 为首次保存的词生成 `WordId`。标识使用去除首尾空白、NFC 规范化后的原始大小写，以 `word:v1:` 为前缀。小写检索键用于查找候选。已有精确拼写优先，只有一个大小写候选时沿用该候选的标识和原始拼写，多候选且无精确拼写时报告歧义。成员、卡片、复习流水、个人内容及未完成会话中的标识仍参与匹配。已完成会话中的复习词通过关联流水参与匹配。
- **自定义内容与笔记**。正式词条和自定义词精确同形时可共享 `WordId`，各自内容分开保存。仅大小写相同时保留各自标识和记录，待确认关联方式。成员关系、背诵卡、拼写卡和笔记均使用持久化标识。笔记以 `wordId` 为主键，更新时保存 `updatedAt`。
- **词典与备份**。词典行使用 `[version+id]`，小写候选按 `[version+normalizedWord]` 查找。设备本地 `dictionaryImports` 保存当前有效版本、待导入版本、预期分片及已提交检查点。分片的数据和检查点同一事务提交。后续导入须在所有预期分片成功后切换有效版本。用户备份和恢复的表清单排除 `dictionary`、`dictionaryImports`，恢复用户数据时保留这两张表。
- **计划与会话**。设置中的 `defaultDailyTargets` 提供默认目标，`null` 表示尚未配置。`DailyPlan` 保存某个学习日的目标。会话保存起始单词本、学习范围、队列、位置、状态和更新时间，拼写会话另存训练模式。跨本背诵仍保留起始单词本，以区分当时选中的单词本与复习范围。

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
saveCustomWord(input: CustomWordInput, expected?: CustomWord | null): Promise<CustomWord>
deleteCustomWord(wordId: WordId): Promise<boolean>
saveWordNote(wordId: WordId, input: WordNoteInput): Promise<WordNote>
deleteWordNote(wordId: WordId): Promise<void>
deleteWordNote(wordId: WordId, expected: WordNote): Promise<boolean>
```

- `lookupWord` 优先返回精确拼写，随后尝试唯一的大小写候选。多个候选时以 `kind: 'ambiguous'` 返回所有候选，界面应让用户选择具体的 `wordId`。已保存的成员、学习数据及个人内容中的标识也参与匹配。
- `getWordDetails` 按精确 `WordId` 查找。词典版本更新后，仍有本地记录的词可以只返回原拼写和现存个人内容。未知标识返回 `null`。词典释义和个人释义分别返回，词性为空、例句缺失或短语缺失时可隐藏相应栏目。
- 前缀和模糊结果默认 20 条，上限可设为 1–50。前缀匹配使用小写规范键，按规范键再按 `WordId` 排序。空前缀或超过 256 个 UTF-16 单元时返回空数组。模糊查询适用于 3–48 个 Unicode 码点，按 Levenshtein 编辑距离（含 0、1、2）、规范键和 `WordId` 排序。内置词典的检索键按有效版本缓存，按词长缩小候选范围并分段让出主线程。
- `saveCustomWord` 按精确拼写创建或整条替换同标识的个人内容，缺省的可选文本字段保存为空字符串。大小写或拼写改变会产生不同的标识。搜索摘要优先采用非空的个人释义和音标。未匹配词会生成空白占位。同标识的内置词可用后，占位在详情中显示为 `custom: null`，摘要中显示为 `isCustom: false`。用户保存过的个人内容仍独立呈现。
- 编辑既有词条时可将打开表单时的 `WordDetails.custom` 作为 `expected`。服务在同一事务内比较并保存。`null` 表示当前只允许没有个人记录或仅有导入空白占位。已变更则拒绝写入并返回 `CUSTOM_WORD_CHANGED`，应保留草稿并提示用户重新核对词条。省略 `expected` 时沿用原有的整条写入行为。
- `deleteCustomWord` 显式删除该标识的个人词条，成功返回 `true`，原先不存在返回 `false`。有同标识的有效内置词可供回退时，只移除个人词条。若只存在个人词条，且成员、笔记、背诵或拼写卡片和流水、任意会话队列仍引用它，则返回 `WORD_IN_USE`。导入结果页的占位清理使用 `removeUnmatchedImportWord`。
- `saveWordNote` 整条更新笔记和例句，以 `updatedAt` 记录更新时间。正文和例句会去掉首尾空白，空例句会过滤，两者均为空时返回 `INVALID_INPUT`。清空已有笔记时用 `deleteWordNote(wordId, expected)`，在同一事务内核对打开编辑或确认窗时的笔记快照。已删除或原记录已不存在返回 `true`，内容已变更返回 `false`，保留现有记录。省略快照时沿用直接删除行为。
- `DictionaryError.code` 为 `INVALID_INPUT` 时应修正输入，为 `VERSION_CHANGED` 时可重试，为 `WORD_IN_USE` 时应向用户说明仍存在引用。读写数据库异常通过 Promise 拒绝传递。

```ts
const lookup = await lookupWord('Us')
if (lookup.kind === 'ambiguous') {
  showSpellingChoices(lookup.candidates)
} else if (lookup.kind === 'matched') {
  showDetails(lookup.entry)
} else {
  showCustomWordEditor('Us')
}

await saveWordNote(selectedWordId, { text: '复习用法', examples: userExamples })
```

```ts
await removeWordbookWords(book.id, [mistakenWordId])
try {
  await deleteCustomWord(mistakenWordId)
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
```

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

createWordbook(name: string): Promise<Wordbook>
getWordbook(id: WordbookId): Promise<Wordbook | null>
listWordbooks(): Promise<Wordbook[]>
renameWordbook(id: WordbookId, name: string): Promise<Wordbook>
copyWordbook(id: WordbookId, name?: string): Promise<Wordbook>
deleteWordbook(id: WordbookId): Promise<{ removed: number; activeWordbookId: WordbookId | null }>
getActiveWordbook(): Promise<Wordbook | null>
setActiveWordbook(id: WordbookId): Promise<Wordbook>
listWordbookWords(id: WordbookId, options?: { offset?: number; limit?: number }): Promise<WordbookWordPage>
getWordbookStats(id: WordbookId): Promise<WordbookStats>
addWordbookWords(id: WordbookId, wordIds: readonly WordId[]): Promise<{ added: number; duplicate: number }>
removeWordbookWords(id: WordbookId, wordIds: readonly WordId[]): Promise<{ removed: number }>
copyWordbookWords(sourceId: WordbookId, destinationId: WordbookId, wordIds: readonly WordId[]): Promise<WordbookTransferResult>
moveWordbookWords(sourceId: WordbookId, destinationId: WordbookId, wordIds: readonly WordId[]): Promise<WordbookTransferResult>
```

- 名称去除首尾空白后保存，非空即可，可重名。复制默认追加「（副本）」并保持词序。单词本列表按创建时间排序。首次创建时自动选中，删除当前本时选中最早创建的剩余本，最后一本删除后返回 `null`。
- 列表按成员加入顺序分页，默认从 0 取 100 条，`limit` 为 1–500。即使词典更新移除了某个词条，成员仍可显示准确的原始拼写。无背诵或拼写卡时，相应字段为 `null`。本阶段用 `firstLearnedAt !== null` 统计已学习，已有拼写卡且状态非 `unpracticed` 时计入已拼写。
- 增加成员接受已经存在的 `WordId`，同一本重复加入计为 `duplicate`。词条尚未保存时可使用文字导入。继续使用同一标识可跨本共享全局学习记录和个人内容。
- 批量复制和移动按唯一标识统计。源本缺失的成员计为 `missing`，目标本已存在的成员计为 `alreadyInDestination`。移动在同一事务中保留目标成员并删除源成员，含目标已存在的情况。删除单词本或成员仅移除相应的本和成员关系。
- `WordbookError.code` 为 `invalid-input`、`wordbook-not-found` 或 `word-not-found`。数据库失败通过 Promise 拒绝传递。每次写入操作使用事务，异常时本次变更回滚。

```ts
const book = await createWordbook('考研英语')
await setActiveWordbook(book.id)
await addWordbookWords(book.id, [selectedWordId])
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
importWordInput(wordbookId: WordbookId, input: WordImportInput, options?: WordImportOptions): Promise<WordImportResult>
importWordFile(wordbookId: WordbookId, file: File, options?: WordImportFileOptions & WordImportOptions): Promise<WordImportResult>
importWords(wordbookId: WordbookId, spellings: readonly string[], options?: WordImportOptions): Promise<WordImportResult>
removeUnmatchedImportWord(wordbookId: WordbookId, wordId: WordId): Promise<{ removed: boolean; placeholderDeleted: boolean }>
```

- 手动输入把整项视为一个拼写。粘贴和 TXT 使用换行、空格、英文及全角逗号和分号分隔。CSV 支持标准引号和转义，默认逗号分隔，可通过 `csvDelimiter` 选择分号或制表符。
- CSV 预览返回列信息和前 10 条非空数据行，`rowCount` 是表头之外的非空记录数，`words` 是已选列的全部清理后拼写。自动选列适用于单列，或有唯一可识别单词表头的文件，例如 `Word`、`Headword`、`Vocabulary`、`英文单词` 和 `英語詞彙`。多列且无法唯一确定时，`selectedColumn` 和 `words` 为 `null`，界面可传入从 0 开始的 `csvWordColumn`。设置 `csvHeader: false` 可保留首行数据，设置 `true` 则明确首个非空记录为表头。
- JSON 可使用 `["apple", {"word":"pear"}]` 或 `{"words":["apple"]}`。只读取拼写字段。文件依据扩展名识别 TXT、CSV、JSON。默认使用严格 UTF-8，并识别 UTF-16 BOM。旧版 Excel CSV 可显式选择 `encoding: 'gb18030'`。XLSX 文件先另存为 CSV。
- 清理空白并进行 NFC 规范化后开始匹配。已有精确拼写优先，其次是唯一的大小写候选。初次保存的未匹配词沿用输入拼写并生成空释义自定义占位。可通过 `saveCustomWord` 编辑释义。
- `removeUnmatchedImportWord` 接收原导入目标本和结果中的未匹配 `wordId`。在同一写事务内移出该成员，仅清理能识别为导入生成的空白占位，并要求没有其他成员、笔记、背诵或拼写卡片及流水、任意会话队列引用。显式保存过的自定义词即使释义为空也保留。没有成员时两项均为 `false`，已移出但保留词条时只有 `removed` 为 `true`。目标本已删除时抛出 `WordbookError`。事务失败时本次成员移出和占位清理一起回滚。
- `items` 与清理后的输入一一对应。新增数量 `added = matched + unmatched`，`total = added + duplicate + ambiguous`。多候选项暂不写入，其他项同一事务提交；用户选择后可仅重提歧义项。选择以 `item.input` 为键，提交时重新验证候选。
- `WordImportError.code` 为 `invalid-input`、`unsupported-format`、`invalid-encoding`、`invalid-selection` 或 `csv-column-required`。缺少单词列时可指定列后重新导入。单词本已删除时返回 `WordbookError`。解析失败时没有写入；失效候选或事务异常导致当次导入回滚。

```ts
const result = await importWordInput(book.id, { format: 'paste', text: pastedWords })
const pending = result.items.filter((item) => item.status === 'ambiguous')
// selections 是界面根据用户选择组装的 Map<item.input, WordId>。
await importWords(book.id, pending.map((item) => item.input), { selections })
```

```ts
const options = { encoding: 'gb18030', csvHeader: true } as const
const preview = await previewWordImportCsvFile(file, options)
const column = preview.selectedColumn ?? await chooseWordColumn(preview.columns, preview.sampleRows)
await importWordFile(book.id, file, { ...options, csvWordColumn: column })
```

## 设置

从 `src/services/settings.ts` 导入。

```ts
type AppSettingsPatch = Partial<Pick<AppSettings,
  'reviewAcrossWordbooks' | 'defaultDailyTargets' | 'desiredRetention' |
  'dayBoundaryMinutes' | 'pronunciation' | 'theme' | 'backupReminderDays'
>>

getSettings(): Promise<AppSettings>
updateSettings(patch: AppSettingsPatch): Promise<AppSettings>
```

- 设置统一保存在 IndexedDB `settings` 的 `app` 记录中，可纳入后续备份。缺失字段使用默认值。默认主题为 `system`、发音为 `en-GB`、记忆保持率为 0.9、日界线为 240 分钟、备份提醒为 7 天。跨本复习默认关闭，默认日目标、当前单词本和上次备份时间初始均为 `null`。
- 更新在事务中仅合并指定字段。`theme` 为 `light`、`dark` 或 `system`，`pronunciation` 为 `en-GB` 或 `en-US`，`reviewAcrossWordbooks` 为布尔值。默认日目标接受 `null` 或三项完整的非负安全整数；记忆保持率为 0.80–0.95，日界线为 0–1439 的整数分钟，提醒天数为正安全整数。
- 未知字段、显式 `undefined` 和越界值抛出 `SettingsError`，其 `code` 为 `invalid-input`。`id`、`activeWordbookId` 和 `lastBackupAt` 由对应流程拥有，在此接口中只读。空补丁仅返回当前设置，数据库异常通过 Promise 拒绝传递。

```ts
const { theme, pronunciation } = await getSettings()
const updated = await updateSettings({ theme: 'dark', pronunciation: 'en-US' })
```

## 背诵队列与会话（阶段 2A）

从 `src/services/recall-queue.ts` 导入 `getRecallQueue`、`RecallError`，从 `src/services/recall-sessions.ts` 导入以下会话函数及类型。

```ts
getRecallQueue(wordbookId: WordbookId, earlyWords?: readonly WordId[]): Promise<RecallQueue>
startRecallSession(wordbookId: WordbookId, earlyWords?: readonly WordId[]): Promise<RecallSessionView | null>
getRecallSession(id: string): Promise<RecallSessionView>
resumeRecallSession(id: string): Promise<RecallSessionView>
rateRecall(input: RecallScore): Promise<RecallReview>
```

- `RecallQueue` 提供 `wordbookId`、`scope`、`studyDate`、`targets`（新词、复习目标）、`completed`（`new / review / earlyReview` 各自的去重完成量）和 `items: { wordId, task }[]`。目标依次取当天计划、设置默认值、20/100。完成量按设备本地学习日跨本汇总。当天计划的编辑接口留待 2B。
- 传入当前本的 ID。省略 `earlyWords` 时先取本内新词，再取本内或跨本到期词。传入数组表示用户主动选择当前本中的提前复习词，空数组产生空队列。未来到期、已学习且仍在当前本的所选词才可进入提前复习。普通队列两个额度独立，提前复习使用单独任务类型。
- `startRecallSession` 优先恢复同起始本、同范围的活跃普通会话，可跨日。主动提前复习创建独立会话，恢复它时传原会话 ID。没有候选可创建时返回 `null`。每次成功评分后调用 `getRecallSession` 读取下一步。页面重新打开也用此函数。
- `RecallSessionView` 包含持久化的 `session`。仅 `state === 'ready'` 时 `current` 有值，包含 `wordId`、`task`、不透明的 `operationId` 和按 Again、Hard、Good、Easy 排列的 `preview: { rating, fsrs }[]`。预览采用展示时刻，实际调度采用评分时刻。其他状态的 `current` 均为 `null`。
- `awaiting-continuation` 表示最后一个词仍需巩固。保持界面暂停，用户明确点击「继续巩固」后调用 `resumeRecallSession`。再次评 Again 或 Hard 可再次暂停。`completed` 表示队列已结束。`book-changed`、`scope-changed` 保留断点，切回原词本或原范围后可恢复。`book-deleted` 保留历史，需在现存本内开始其他会话。
- 评分传入 `{ sessionId, operationId, rating, activeDurationMs? }`。操作标识取自本次展示。可选时长为本次展示实际在前台的毫秒增量，非负安全整数，默认 0。重试使用原标识和评分，返回已提交的同一条流水，时长只累加一次。刷新后得到的相同展示可沿用同一个标识。
- `RecallError.code` 为 `stale-operation` 时丢弃旧展示，重新读取会话；`settings-changed` 表示调度器准备期间保持率发生变化，重新读取；`book-changed` 表示启动请求的起始本已切换；`session-not-found` 表示未找到对应背诵会话；`invalid-input` 表示评分请求无效。目标本不存在时启动和队列查询抛出既有的 `WordbookError('wordbook-not-found')`。存储失败会使整个评分事务回滚。

```ts
const view = await startRecallSession(currentBook.id)
if (view?.state === 'ready') {
  const request = { sessionId: view.session.id, operationId: view.current.operationId, rating: 'Good' } as const
  await rateRecall(request)
  const next = await getRecallSession(view.session.id)
  renderRecallState(next)
}
```

## 服务测试入口

背诵服务提供 `createRecallQueueService(db, clock?)`、`createRecallSessionService(db, clock?)`。可注入返回 `Date` 的时钟和独立 Dexie 连接。默认服务使用统一 Clock。

应用使用模块直接导出的默认服务。测试可通过 `createDictionaryService(db)`、`createDictionaryInitializer(db, options?)`、`createWordbookService(db)`、`createWordImportService(db)` 和 `createSettingsService(db)` 注入独立数据库。初始化测试工厂的可选设置为 `baseUrl?: string`、`fetch?: (url: string, init: RequestInit) => Promise<Response>`、`retryAttempts?: number`、`retryDelayMs?: number`。测试覆盖见 `src/services/*.test.ts`、`src/db/dictionary-import.test.ts` 及 `scripts/build-dict.test.ts`。
