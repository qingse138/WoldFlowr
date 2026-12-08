# WordFlow

WordFlow 是面向考研英语的 iPhone 背单词软件，计划以可离线安装的 PWA 形式提供内置词典、自定义单词本、间隔复习和独立的拼写练习。GitHub 仓库名为 WoldFlowr。完整需求见 [SPEC.md](SPEC.md)，阶段进度见 [PROGRESS.md](PROGRESS.md)。

当前为阶段 1A，已实现词典预处理与本地初始化、查词、自定义词条、笔记、单词本和批量导入服务。页面仍是阶段 0 的骨架，前端接入见 [INTERFACES.md](INTERFACES.md)。

## Windows 本地运行

安装 Node.js 24 LTS（24.16.0 或更新的 24.x 版本），使用它自带的 npm。CI 同样使用 Node.js 24 LTS。

在仓库根目录打开 PowerShell，执行以下命令。

```powershell
npm ci
npm run dev
```

打开终端显示的本地地址。运行下面的命令执行一次测试并生成生产构建。构建会先检查 TypeScript 类型，范围包括测试文件。

```powershell
npm test
npm run build
```

如需核对 GitHub Pages 仓库子路径，在 PowerShell 设置 `VITE_BASE_PATH` 后构建并预览。

```powershell
$env:VITE_BASE_PATH = '/WoldFlowr/'
npm run build
npm run preview
```

在浏览器打开预览服务地址下的 `/WoldFlowr/#/` 并刷新，确认标签页标题为 WordFlow，开发者工具的 Console 无错误，Network 中的构建资源均从 `/WoldFlowr/assets/` 加载。阶段 1A 的正文预期为空。关闭预览服务后，执行 `Remove-Item Env:VITE_BASE_PATH` 可恢复本地默认路径。离线启动与安装的验证安排在 PWA 实装阶段。

## 内置词典

仓库附带 ECDICT 分片，可直接用于开发和构建。默认分片收录 **38,243** 个独立拼写，共 **8** 片，分片和 manifest 合计 **13,487,853 字节（12.86 MiB）**。来源、修订号、授权范围和数据校验值见 [来源说明](public/dict/SOURCE.md)、[MIT 许可证](public/dict/ECDICT-LICENSE.txt)和[处理报告](public/dict/processing-report.json)。

在 PowerShell 中运行以下命令可复现分片。下载受阻时，可从来源说明下载同一修订的 CSV，手动保存为 `data/raw/ecdict.csv`。原始文件只保存在本机。

```powershell
New-Item -ItemType Directory -Force data/raw | Out-Null
Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/skywind3000/ECDICT/bc015ed2e24a7abef49fc6dbbb7fe32c1dadaf8b/ecdict.csv' -OutFile data/raw/ecdict.csv
Get-FileHash -Algorithm SHA256 data/raw/ecdict.csv
npm run build:dict
```

筛选采用「考试标签非空、有一个有效词频排名在阈值内、达到 Collins 星数、属于 Oxford」四类条件取并集。默认两套词频阈值均为 30,000，最低 Collins 为 1，每片最多 5,000 条。可使用 `npm run build:dict -- --frq-limit 25000 --bnc-limit 25000 --min-collins 1 --shard-size 5000` 调整阈值和分片大小。脚本还接受 `--input`、`--output`，构建前检查授权及来源。变更正式词典时一并提交生成的 manifest、分片、处理报告和相应许可说明。

词典初始化支持正常的 HTTPS 和本地开发环境，使用 Web Crypto 核验分片。接入前端时应订阅进度，失败后可继续调用初始化。上一有效版本可在更新期间继续查询。

## 直接依赖及授权

| 依赖 | 授权 |
| --- | --- |
| React、React DOM、React Router | MIT |
| Vite、`@vitejs/plugin-react`、Vitest | MIT |
| `@types/node`、`@types/react`、`@types/react-dom` | MIT |
| TypeScript、Dexie.js、fake-indexeddb | Apache-2.0 |
