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
| 每日计划与会话 | `DailyPlan`、`LearningSession` |
| 设置 | `AppSettings` |

## 服务接口文档模板

阶段 1 补充已实现服务的业务函数签名。每个实际公开的接口记录以下内容。

- 导出位置、用途和 TypeScript 签名。
- 输入类型、约束及返回值。
- 错误、边界情况及可重试行为。
- 数据读写副作用和相关测试位置。
