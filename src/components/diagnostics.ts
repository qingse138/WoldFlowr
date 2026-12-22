import type { StoragePersistenceStatus } from '../hooks/useStoragePersistence';
import { STORAGE_PERSISTENCE_LABELS } from '../hooks/useStoragePersistence';
import type { DerivedDictionaryView } from '../hooks/useDictionaryStatus';
import type { DictionaryImportProgress } from '../services/dictionary-init';

export interface DiagnosticsInput {
  appVersion: string;
  buildSha: string;
  updates: {
    supported: boolean;
    online: boolean;
    shellReady: boolean;
    fallbackBuild: string | null;
    pending: boolean;
    deferred: boolean;
    checking: 'idle' | 'checking' | 'current' | 'failed';
    applying: boolean;
  };
  dictionary: {
    view: Pick<
      DerivedDictionaryView,
      | 'checking'
      | 'localReady'
      | 'activeVersion'
      | 'storageUnknown'
      | 'firstImport'
      | 'firstImportFailed'
      | 'updating'
      | 'updatingNewVersion'
      | 'updateFailed'
      | 'upToDate'
      | 'superseded'
      | 'knownTotalEntries'
    >;
    progress: Pick<DictionaryImportProgress, 'phase'>;
  };
  storagePersistence: StoragePersistenceStatus;
  environment?: {
    displayMode?: string;
    viewport?: string;
    language?: string;
  };
}

function describeOfflineShell(updates: DiagnosticsInput['updates'], dictionaryLocalReady: boolean): string {
  if (!updates.supported) return '不支持离线启动';
  if (updates.shellReady && dictionaryLocalReady) return '应用壳与本地词典均可离线使用';
  if (updates.shellReady) return '应用壳已就绪（本地词典未就绪）';
  if (updates.checking === 'failed') return '未就绪（检查失败）';
  return '正在准备或未就绪';
}

function describeAppUpdate(updates: DiagnosticsInput['updates']): string {
  if (!updates.supported) return '当前环境不支持';
  if (updates.applying) return '正在应用更新';
  if (updates.pending) return updates.deferred ? '有新版本待更新（已推迟）' : '有新版本待更新';
  if (updates.checking === 'checking') return '正在检查更新';
  if (updates.checking === 'current') return '当前已是最新版本';
  if (updates.checking === 'failed') return '更新检查失败';
  return '尚未检查';
}

function describeDictionaryAvailability(view: DiagnosticsInput['dictionary']['view']): string {
  if (view.checking) return '正在检查';
  if (view.storageUnknown) return '暂时无法确认';
  if (view.localReady) return '本地可用';
  if (view.firstImport) return '正在首次导入';
  if (view.firstImportFailed) return '首次初始化失败';
  return '本地不可用';
}

function describeDictionaryUpdate(
  view: DiagnosticsInput['dictionary']['view'],
  phase: DictionaryImportProgress['phase'],
): string {
  if (view.firstImport) return '正在首次导入';
  if (view.updatingNewVersion) return '正在后台更新新版本';
  if (view.updating) return '正在检查更新';
  if (view.upToDate) return '已是最新';
  if (view.updateFailed) return '更新检查失败（本地词典仍可用）';
  if (view.firstImportFailed) return '首次初始化失败';
  if (view.superseded) return '其他页面已完成更新';
  if (phase === 'idle') return '尚未检查';
  return '未知';
}

export function readSafeEnvironmentInfo(): NonNullable<DiagnosticsInput['environment']> {
  let displayMode = '未知';
  let viewport = '未知';
  let language = '未知';

  if (typeof window !== 'undefined') {
    if (typeof window.matchMedia === 'function') {
      try {
        displayMode = window.matchMedia('(display-mode: standalone)').matches
          ? '主屏幕独立模式 (standalone)'
          : '浏览器标签页';
      } catch {
        displayMode = '未知';
      }
    }
    if (
      typeof window.innerWidth === 'number' &&
      typeof window.innerHeight === 'number' &&
      window.innerWidth > 0 &&
      window.innerHeight > 0
    ) {
      viewport = `${Math.round(window.innerWidth)}×${Math.round(window.innerHeight)}`;
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.language === 'string' && navigator.language.trim()) {
    language = navigator.language.trim();
  }

  return { displayMode, viewport, language };
}

export function buildDiagnosticsText(input: DiagnosticsInput): string {
  const env = input.environment ?? readSafeEnvironmentInfo();
  const appVersion = input.appVersion.trim() || '未知';
  const buildSha = input.buildSha.trim() || '未知';
  const dictVersion = input.dictionary.view.activeVersion?.trim() || '无';

  const lines: string[] = [
    'WordFlow 诊断信息',
    `应用版本: ${appVersion}`,
    `构建 SHA: ${buildSha}`,
    `应用离线资源: ${describeOfflineShell(input.updates, input.dictionary.view.localReady)}`,
    ...(input.updates.fallbackBuild ? [`备用离线构建: ${input.updates.fallbackBuild}`] : []),
    `软件更新状态: ${describeAppUpdate(input.updates)}`,
    `网络状态: ${input.updates.online ? '在线' : '离线'}`,
    `本地词典状态: ${describeDictionaryAvailability(input.dictionary.view)}`,
    `当前词典版本: ${dictVersion}`,
    ...(input.dictionary.view.knownTotalEntries !== null
      ? [`当前词典词条数: ${input.dictionary.view.knownTotalEntries}`]
      : []),
    `词典更新状态: ${describeDictionaryUpdate(input.dictionary.view, input.dictionary.progress.phase)}`,
    `存储持久化: ${STORAGE_PERSISTENCE_LABELS[input.storagePersistence] ?? '未知'}`,
    `运行模式: ${env.displayMode || '未知'}`,
    `当前视口: ${env.viewport || '未知'}`,
    `系统语言: ${env.language || '未知'}`,
  ];

  return lines.join('\n');
}
