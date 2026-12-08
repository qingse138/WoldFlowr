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

## 服务接口文档模板

阶段 1 补充已实现服务的业务函数签名。每个实际公开的接口记录以下内容。

- 导出位置、用途和 TypeScript 签名。
- 输入类型、约束及返回值。
- 错误、边界情况及可重试行为。
- 数据读写副作用和相关测试位置。
