import { Link } from 'react-router';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { Button } from './Button';
import { Card } from './Card';
import { describeImportError, formatCount, shortVersion } from './format';
import { ProgressBar } from './ProgressBar';
import { Spinner } from './Spinner';
import styles from './DictionaryStatusCard.module.css';

export function DictionaryStatusCard({ alertsOnly = false }: { alertsOnly?: boolean }) {
  const { progress, view, retry } = useDictionaryStatus();

  if (view.checking) {
    return (
      <Card className={styles.card}>
        <div className={styles.statusLine}>
          <Spinner size={16} />
          <span className={styles.meta}>正在检查本地词典…</span>
        </div>
      </Card>
    );
  }

  if (view.storageUnknown) {
    return (
      <Card className={styles.card}>
        <div className={styles.statusLine}>
          <span className={`${styles.dot} ${styles.dotDanger}`} aria-hidden="true" />
          <span className={styles.title}>无法读取本地词典状态</span>
        </div>
        {view.storageError && (
          <>
            <p className={styles.meta}>{describeImportError(view.storageError.code)}</p>
            <p className={styles.detail}>{view.storageError.message}</p>
          </>
        )}
        <div className={styles.actions}>
          <Button variant="secondary" compact busy={view.running} onClick={() => void retry()}>
            重试
          </Button>
        </div>
      </Card>
    );
  }

  if (view.firstImport) {
    let subtitle = '正在获取词典清单…';
    if (progress.phase === 'retrying') {
      subtitle = `网络不稳定，正在重试（第 ${progress.attempt ?? 1} 次）…`;
    } else if (progress.phase === 'verifying') {
      subtitle = '正在校验词典数据…';
    } else if (progress.phase === 'cleaning') {
      subtitle = '正在整理本地数据…';
    } else if (progress.totalEntries > 0) {
      subtitle = `${formatCount(progress.completedEntries)} / ${formatCount(progress.totalEntries)} 词条 · 第 ${progress.completedShards}/${progress.totalShards} 片`;
    }

    return (
      <Card className={styles.card}>
        <div className={styles.row}>
          <div className={styles.statusLine}>
            <Spinner size={16} />
            <span className={styles.title}>正在准备离线词典</span>
          </div>
          {progress.totalEntries > 0 && (
            <span className={styles.meta}>
              {Math.round((progress.completedEntries / progress.totalEntries) * 100)}%
            </span>
          )}
        </div>
        <ProgressBar
          value={progress.completedEntries}
          max={progress.totalEntries}
          label="离线词典导入进度"
        />
        <p className={styles.meta}>{subtitle}</p>
        <p className={styles.note}>
          导入期间可以创建单词本和导入单词，未收录的词会先记为未匹配。
        </p>
      </Card>
    );
  }

  if (view.firstImportFailed) {
    return (
      <Card className={styles.card}>
        <div className={styles.statusLine}>
          <span className={`${styles.dot} ${styles.dotDanger}`} aria-hidden="true" />
          <span className={styles.title}>离线词典准备失败</span>
        </div>
        {view.firstImportError && (
          <>
            <p className={styles.meta}>{describeImportError(view.firstImportError.code)}</p>
            <p className={styles.detail}>{view.firstImportError.message}</p>
          </>
        )}
        <p className={styles.note}>重试会从已完成的分片继续，不会丢失已有进度。</p>
        <div className={styles.actions}>
          <Button variant="primary" compact busy={view.running} onClick={() => void retry()}>
            重试
          </Button>
        </div>
      </Card>
    );
  }

  if (view.localReady && view.activeVersion) {
    if (alertsOnly && !view.updatingNewVersion && !view.updateFailed && !view.cleanupError) return null;
    const versionText = `离线词典可用 · 版本 ${shortVersion(view.activeVersion)}${
      view.knownTotalEntries !== null ? ` · ${formatCount(view.knownTotalEntries)} 词条` : ''
    }`;

    return (
      <Card className={styles.card}>
        <div className={styles.statusLine}>
          <span className={`${styles.dot} ${styles.dotReady}`} aria-hidden="true" />
          <span className={styles.meta}>{versionText}</span>
        </div>

        {view.updatingNewVersion && (
          <div className={styles.note}>
            正在后台更新词典
            {progress.totalEntries > 0
              ? `（${formatCount(progress.completedEntries)} / ${formatCount(progress.totalEntries)}）`
              : '…'}
            ，当前可继续查词。
          </div>
        )}

        {view.updateFailed && (
          <div className={styles.updateAlert}>
            <span>词典更新检查失败，不影响查词</span>
            <Link to="/settings?panel=dictionary" className={styles.settingsLink}>
              查看设置
            </Link>
          </div>
        )}

        {view.cleanupError && (
          <p className={styles.note}>旧版词典清理未完成，不影响查词。</p>
        )}
      </Card>
    );
  }

  return (
    <Card className={styles.card}>
      <div className={styles.row}>
        <div className={styles.statusLine}>
          <span className={`${styles.dot} ${styles.dotWarning}`} aria-hidden="true" />
          <span className={styles.meta}>离线词典尚未准备就绪</span>
        </div>
        <Button variant="secondary" compact busy={view.running} onClick={() => void retry()}>
          开始下载
        </Button>
      </div>
    </Card>
  );
}
