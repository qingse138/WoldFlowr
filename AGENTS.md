# 协作规则
开工前先读 SPEC.md、AGENTS.md、INTERFACES.md、PROGRESS.md、PROJECT_HANDOVER.md 和 DESIGN_HANDOVER.md（设计参考稿见 `docs/design/WordFlow-UX.pdf` 与 `docs/design/WordFlow-UX.html`）。

## 维护与分层
- Antigravity 接替 Codex，当前担任主要开发者，统一负责开发、修复、测试和交付；ChatGPT 担任项目经理与技术协调员；用户担任产品负责人。
- 核心层：src/db/、src/services/、src/lib/、src/types/ 及对应测试。
- 界面层：src/pages/、src/components/、src/hooks/、src/styles/、src/App.tsx 及对应测试。界面通过服务接口访问数据。
- 按 SPEC 第十四节和 PROGRESS.md 中已确认的阶段顺序推进。3A 之后依次为 2I 今日巩固前端、3B 拼写前端、4A 统计、4B 综合验收、阶段 5 统一 UI 设计与替换。核心服务独立于 React、页面和路由，每个核心模块交付时验证服务、真实持久存储及调用入口的集成。非紧急体验优化留在阶段 5。
- src/types/ 和 INTERFACES.md 是公共接口，修改须在 PR 中说明，并经用户确认
- 根目录配置文件（package.json、vite.config.ts、tsconfig.json、index.html 等）、src/main.tsx 及根目录文档按需修改，并在 PR 中说明变更原因。

## 规则
- 界面只调用 src/services/ 提供的函数，不直接 import Dexie
- 所有时间通过 src/lib/clock.ts 获取
- 完整恢复使用带保护快照的原子替换，验证与预览不得写入用户数据。备份格式版本独立于 Dexie 版本。
- 用户数据写入统一使用 `runDataWrite`。词本、导入、自定义词、笔记、设置、学习评分、会话隐式写入及今后的今日巩固、拼写、统计写入必须在取得业务状态或形成意图时保存代次，在同一写事务中校验。保留原代次直至操作完成，旧代次失败后由用户重新发起。
- 业务代码通过数据库逻辑表访问当前存储。旧物理表在迁移事务内封闭旧业务键，业务读写、备份及恢复均使用当前存储。不兼容的在线升级须先确认旧构建客户端已退出或重载，并防止旧版导航与迁移竞态。兼容更新沿用原更新入口。
- 今日巩固的快照、断点、评分和统计独立于背诵及拼写。巩固服务只读取背诵的候选依据，巩固评分事务不得写入 FSRS 卡片、原评分流水或每日计划。
- 每个任务一个分支（codex/… 或 ag/…），通过 PR 合并到 main；不得推送到 main，不得强制推送
- 提交前运行 npm test 和 npm run build，全部通过才能提交；不得伪造测试结果
- 不得擅自删除已有功能，维护核心服务与界面层的架构边界
- 每次完成任务后更新 PROGRESS.md：做了什么、关键决定、遗留问题，保证换模型后能接续
- SPEC 有矛盾或未定义之处写进 PROGRESS.md「待确认」，不要改 SPEC
- 未经用户确认，不得进入下一阶段

## 前端约定
- 函数组件 + Hooks
- 样式用 CSS Modules + CSS 变量，不引入 UI 组件库

## 补充规则

- 开工时核对工作区、origin 和 main，执行 `git fetch origin`。同步 main 仅用 `git pull --ff-only`。发现分叉、冲突、未推送提交或任务分支已存在时，停止并汇报。
- 初始化提交中，首次独立提交 SPEC.md 豁免测试和构建要求。其余提交必须运行测试与构建。
- 阶段 0 已获准首次定义公共接口及数据库结构。后续修改公共接口或数据库结构必须经用户确认。数据库升级通过 Dexie 版本迁移，并用旧版数据测试。
- 共享一个本地工作目录时，轮流修改文件和切换分支。并行开发使用独立 Git Worktree。

## 目录与本地资料

- `public/` 下的界面静态资源（如图标、图片和字体）随界面维护。
- `public/dict/` 存放词典清单和处理后分片。分发词典前核对授权并保留版权声明、许可证和来源。
- `config/`、`tsconfig*.json` 和 Vite 配置属于项目配置。修改时在 PR 说明原因。
- 原始 Word 需求文件和 `private/` 中的本地资料只保留在本机。提交前检查差异，禁止将个人资料、密钥、备份和未经授权的原始词典上传至仓库。
