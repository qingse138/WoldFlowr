# 协作规则
开工前先读 SPEC.md、AGENTS.md、INTERFACES.md、PROGRESS.md。

## 分工（只改自己负责的目录）
- Codex：src/db/、src/services/、src/lib/、src/types/、scripts/、.github/ 及对应测试
- Antigravity（任何模型）：src/pages/、src/components/、src/styles/、src/App.tsx（骨架由 Codex 创建）
- src/types/ 和 INTERFACES.md 是公共接口，修改须在 PR 中说明，并经用户确认
- 根目录配置文件（package.json、vite.config.ts、tsconfig.json、index.html 等）、src/main.tsx 及根目录文档为共享区：阶段 0 由 Codex 初始化；后续阶段双方可按需修改，但须在 PR 中说明变更原因

## 规则
- 界面只调用 src/services/ 提供的函数，不直接 import Dexie
- 所有时间通过 src/lib/clock.ts 获取
- 每个任务一个分支（codex/… 或 ag/…），通过 PR 合并到 main；不得推送到 main，不得强制推送
- 提交前运行 npm test 和 npm run build，全部通过才能提交；不得伪造测试结果
- 不得擅自删除已有功能，不得修改其他平台负责的模块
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
- 共享一个本地工作目录时，Codex 和 Antigravity 轮流修改文件和切换分支。并行开发使用独立 Git Worktree。

## 目录与本地资料

- `src/hooks/` 及 `public/` 下的界面静态资源（如图标、图片和字体）由 Antigravity 维护。
- `public/dict/` 的词典清单和处理后分片，以及后续 PWA 与部署配置，由 Codex 维护。分发词典前核对授权并保留版权声明、许可证和来源。
- `config/`、`tsconfig*.json` 和 Vite 配置属于共享区。修改时在 PR 说明原因。
- 原始 Word 需求文件和 `private/` 中的本地资料只保留在本机。提交前检查差异，禁止将个人资料、密钥、备份和未经授权的原始词典上传至仓库。
