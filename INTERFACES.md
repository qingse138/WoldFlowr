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

- **词条标识**。用 `src/lib/word-identity.ts` 为首次保存的词生成 `WordId`。标识使用去除首尾空白、NFC 规范化后的原始大小写，以 `word:v1:` 为前缀。小写检索键用于查找候选。已有精确拼写优先，只有一个大小写候选时沿用该候选的标识和原始拼写，多候选且无精确拼写时报告歧义。已保存的标识在之后的匹配中仍是候选。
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
saveCustomWord(input: CustomWordInput): Promise<CustomWord>
saveWordNote(wordId: WordId, input: WordNoteInput): Promise<WordNote>
deleteWordNote(wordId: WordId): Promise<void>
```

- `lookupWord` 优先返回精确拼写，随后尝试唯一的大小写候选。多个候选时以 `kind: 'ambiguous'` 返回所有候选，界面应让用户选择具体的 `wordId`。已保存的成员、学习数据及个人内容中的标识也参与匹配。
- `getWordDetails` 按精确 `WordId` 查找。词典版本更新后，仍有本地记录的词可以只返回原拼写和现存个人内容。未知标识返回 `null`。词典释义和个人释义分别返回，内置词条的例句和短语缺失时隐藏对应栏目。
- 前缀和模糊结果默认 20 条，上限可设为 1–50。前缀匹配使用小写规范键，按规范键再按 `WordId` 排序。空前缀或超过 256 个 UTF-16 单元时返回空数组。模糊查询适用于 3–48 个 Unicode 码点，按 Levenshtein 编辑距离（含 0、1、2）、规范键和 `WordId` 排序。内置词典的检索键按有效版本缓存，按词长缩小候选范围并分段让出主线程。
- `saveCustomWord` 按精确拼写创建或整条替换同标识的个人内容。大小写或拼写改变会产生不同的标识。搜索摘要优先采用非空的个人释义和音标。未匹配词可以保存空白释义，供用户之后补写。
- `saveWordNote` 整条更新笔记和例句，以 `updatedAt` 记录更新时间。例句会去掉首尾空白和空行。空内容可保存，`deleteWordNote` 显式删除且可重复调用。
- `DictionaryError.code` 为 `INVALID_INPUT` 时应修正输入，为 `VERSION_CHANGED` 时可重试。读写数据库异常通过 Promise 拒绝传递。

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

## 词典初始化

从 `src/services/dictionary-init.ts` 导入。

```ts
interface DictionaryImportError {
  code: 'network' | 'manifest' | 'shard' | 'storage' | 'environment'
  message: string
}
type DictionaryImportResult =
  | { status: 'ready'; activeVersion: string; cleanupError?: DictionaryImportError }
  | { status: 'superseded'; activeVersion: string | null }
  | { status: 'failed'; activeVersion: string | null; error: DictionaryImportError }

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
```

- 服务根据 Vite 的 `BASE_URL` 请求 `dict/manifest.json`。`initializeDictionary` 复用同一页面内正在执行的初始化；已激活的同版本直接复用现有词典。已有词典时可先展示查询界面，再检查更新。
- 订阅时立即收到当前快照。`completedEntries` 和 `completedShards` 在分片数据和检查点提交后递增。界面卸载时调用返回的退订函数。关闭页面后可重新调用并从已提交的分片继续。
- 下载超时、网络错误、HTTP 408、425、429 或 5xx 默认最多尝试三次。其他 HTTP 错误、内容校验和存储错误由结果返回。手动重试可再次调用 `initializeDictionary`。多标签页竞争时，`superseded` 表示其他导入已推进，可重新获取当前有效版本。
- `activeVersion` 是可查询的版本。新版的所有分片、校验值和词条总数通过验证后才生效；随后的清理失败会返回 `cleanupError`，新版仍可供查询。首次联网初始化结束前，用户仍可以创建单词本、导入及编辑自定义词。此时导入中的未收录项按未匹配保存。

```ts
const unsubscribe = subscribeDictionaryImport(renderDictionaryProgress)
const result = await initializeDictionary()
if (result.status === 'failed') showDictionaryError(result.error, result.activeVersion)
// 在 React effect 的清理函数中调用 unsubscribe。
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
interface WordImportInputOptions { csvDelimiter?: ',' | ';' | '\t'; csvHeader?: boolean }
interface WordImportInput extends WordImportInputOptions { format: WordImportFormat; text: string }
interface WordImportFileOptions extends WordImportInputOptions {
  encoding?: 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030'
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
importWordInput(wordbookId: WordbookId, input: WordImportInput, options?: WordImportOptions): Promise<WordImportResult>
importWordFile(wordbookId: WordbookId, file: File, options?: WordImportFileOptions & WordImportOptions): Promise<WordImportResult>
importWords(wordbookId: WordbookId, spellings: readonly string[], options?: WordImportOptions): Promise<WordImportResult>
```

- 两个 `parse` 函数仅解析，可供确认页预览。手动输入把整项视为一个拼写。粘贴和 TXT 使用换行、空格、英文及全角逗号和分号分隔。CSV 支持标准引号和转义，默认逗号分隔。识别首个非空记录中的 `word`、`单词` 或 `英文` 表头并仅取其列，无表头时按单元格读取。可用 `csvHeader: false` 保留首行数据，或用 `csvHeader: true` 指定首行为表头。
- JSON 可使用 `["apple", {"word":"pear"}]` 或 `{"words":["apple"]}`。只读取拼写字段。文件依据扩展名识别 TXT、CSV、JSON。默认使用 UTF-8，识别 UTF-16 BOM，也可用 `encoding` 明确指定；Excel 文件先另存为 CSV。
- 清理空白并进行 NFC 规范化后开始匹配。已有精确拼写优先，其次是唯一的大小写候选。初次保存的未匹配词沿用输入拼写并生成空释义自定义词条。可通过 `saveCustomWord` 编辑释义，或通过 `removeWordbookWords` 移除该成员。已有个人释义会保留。
- `items` 与清理后的输入一一对应。新增数量 `added = matched + unmatched`，`total = added + duplicate + ambiguous`。多候选项暂不写入，其他项同一事务提交；用户选择后可仅重提歧义项。选择以 `item.input` 为键，提交时重新验证候选。
- `WordImportError.code` 为 `invalid-input`、`unsupported-format`、`invalid-encoding` 或 `invalid-selection`。单词本已删除时返回 `WordbookError`。格式错误、失效候选或写入失败使本次导入整体失败；异常前的成员和自定义词条写入会回滚。

```ts
const result = await importWordInput(book.id, { format: 'paste', text: pastedWords })
const pending = result.items.filter((item) => item.status === 'ambiguous')
// selections 是界面根据用户选择组装的 Map<item.input, WordId>。
await importWords(book.id, pending.map((item) => item.input), { selections })
```

## 服务测试入口

应用使用模块直接导出的默认服务。测试可通过 `createDictionaryService(db)`、`createDictionaryInitializer(db, options?)`、`createWordbookService(db)` 和 `createWordImportService(db)` 注入独立数据库。初始化测试工厂的可选设置为 `baseUrl?: string`、`fetch?: (url: string, init: RequestInit) => Promise<Response>`、`retryAttempts?: number`、`retryDelayMs?: number`。测试覆盖见 `src/services/*.test.ts`、`src/db/dictionary-import.test.ts` 及 `scripts/build-dict.test.ts`。
