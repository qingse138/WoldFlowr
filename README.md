# WordFlow

WordFlow 是面向考研英语的 iPhone 背单词软件，计划以可离线安装的 PWA 形式提供内置词典、自定义单词本、间隔复习和独立的拼写练习。GitHub 仓库名为 WoldFlowr。完整需求见 [SPEC.md](SPEC.md)，阶段进度见 [PROGRESS.md](PROGRESS.md)。

当前为阶段 0，页面是空壳。开发服务器和生产构建均可运行。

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

在浏览器打开预览服务地址下的 `/WoldFlowr/#/` 并刷新，确认标签页标题为 WordFlow，开发者工具的 Console 无错误，Network 中的构建资源均从 `/WoldFlowr/assets/` 加载。阶段 0 的正文预期为空。关闭预览服务后，执行 `Remove-Item Env:VITE_BASE_PATH` 可恢复本地默认路径。离线启动与安装的验证安排在 PWA 实装阶段。

## 阶段 0 直接依赖及授权

| 依赖 | 授权 |
| --- | --- |
| React、React DOM、React Router | MIT |
| Vite、`@vitejs/plugin-react`、Vitest | MIT |
| `@types/node`、`@types/react`、`@types/react-dom` | MIT |
| TypeScript、Dexie.js、fake-indexeddb | Apache-2.0 |

处理或分发 ECDICT 前须核对所用数据版本的授权范围，并保留版权声明、许可证和来源信息。原始数据目录 `data/raw/` 不纳入版本控制。
