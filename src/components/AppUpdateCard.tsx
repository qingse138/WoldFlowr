import { useRef, useState, useSyncExternalStore } from 'react';
import { useAppUpdates } from '../hooks/useAppUpdates';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { hasAppWrites, subscribeAppWrites } from '../lib/app-writes';
import { appRelease } from '../pwa/release';
import { applyAppUpdate, checkAppUpdate, deferAppUpdate } from '../services/app-updates';
import { Button } from './Button';
import { Card } from './Card';
import { ConfirmDialog } from './ConfirmDialog';
import { InlineMessage } from './InlineMessage';
import { useToast } from './Toast';
import styles from './AppUpdateCard.module.css';

export function AppUpdateCard() {
  const updates = useAppUpdates();
  const { view: dictionary } = useDictionaryStatus();
  const writesPending = useSyncExternalStore(subscribeAppWrites, hasAppWrites);
  const { showToast } = useToast();
  const [confirming, setConfirming] = useState(false);
  const [shaCopyFailed, setShaCopyFailed] = useState(false);
  const shaInputRef = useRef<HTMLInputElement>(null);
  const applyingRef = useRef(false);
  const confirmBlocked = writesPending || updates.applying;

  let offlineStatus = '正在准备应用资源。首次初始化需要联网。';
  if (!updates.supported) offlineStatus = '当前环境不支持应用离线启动。';
  else if (updates.shellReady && dictionary.localReady) offlineStatus = '可完整离线使用';
  else if (updates.shellReady) offlineStatus = '请联网完成词典初始化。';
  else if (updates.checking === 'failed') offlineStatus = '应用离线资源未就绪，请联网重新检查更新。';

  async function copyBuildSha() {
    setShaCopyFailed(false);
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('clipboard-unavailable');
      }
      await navigator.clipboard.writeText(appRelease.build);
      showToast('已复制完整构建标识');
    } catch {
      setShaCopyFailed(true);
      showToast('无法自动复制，请手动选择构建标识复制。');
    }
  }

  return (
    <section aria-label="软件与离线" className={styles.section}>
      <Card className={styles.card}>
        <div className={styles.headerBlock}>
          <p className={styles.version}>WordFlow {appRelease.version} · 构建 {appRelease.build}</p>
          <p role="status" className={styles.statusText}>{offlineStatus}</p>
        </div>

        {updates.fallbackBuild && (
          <p role="status" className={styles.statusText}>
            可从备用构建 {updates.fallbackBuild} 离线启动。联网后可修复新版。
          </p>
        )}

        {updates.supported && (
          <>
            {updates.pending && (
              <p role="status" className={styles.pendingText}>
                {updates.deferred ? '已推迟更新，新版仍可安装。' : '有新版本可用。'}
              </p>
            )}
            {updates.checking === 'current' && !updates.pending && (
              <p role="status" className={styles.statusText}>当前已是最新版本。</p>
            )}
            {updates.error && <InlineMessage tone="warning">{updates.error}</InlineMessage>}
            <div className={styles.actions}>
              <Button
                variant="secondary"
                busy={updates.checking === 'checking'}
                disabled={updates.applying}
                onClick={() => void checkAppUpdate()}
              >
                检查软件更新
              </Button>
              {updates.pending && (
                <>
                  <Button disabled={writesPending} busy={updates.applying} onClick={() => setConfirming(true)}>
                    立即更新
                  </Button>
                  {!updates.deferred && (
                    <Button variant="secondary" disabled={updates.applying} onClick={deferAppUpdate}>
                      稍后更新
                    </Button>
                  )}
                </>
              )}
            </div>
            {updates.pending && writesPending && (
              <p role="status" className={styles.statusText}>请等待保存、导入或恢复完成后再更新。</p>
            )}
          </>
        )}

        <details className={styles.buildDetails} open={shaCopyFailed || undefined}>
          <summary className={styles.buildSummary}>构建详情与完整提交哈希</summary>
          <div className={styles.buildBody}>
            <code className={styles.buildCode}>{appRelease.build}</code>
            <div className={styles.actions}>
              <Button variant="plain" compact onClick={() => void copyBuildSha()}>
                复制构建标识
              </Button>
            </div>
            {shaCopyFailed && (
              <input
                ref={shaInputRef}
                type="text"
                readOnly
                aria-label="完整构建提交哈希"
                className={styles.fallbackInput}
                value={appRelease.build}
                onFocus={(event) => event.currentTarget.select()}
              />
            )}
          </div>
        </details>
      </Card>

      <ConfirmDialog
        open={confirming}
        title="确认更新 WordFlow"
        description="确认本页操作已保存。更新会重新加载当前页面，其他标签页可继续使用。"
        notice={writesPending ? '正在执行保存、导入或恢复操作，请等待完成后再确认更新。' : null}
        confirmLabel="已保存，更新"
        cancelLabel="返回"
        busy={updates.applying}
        confirmDisabled={confirmBlocked}
        onConfirm={() => {
          if (hasAppWrites() || updates.applying || applyingRef.current) {
            return;
          }
          applyingRef.current = true;
          setConfirming(false);
          void applyAppUpdate().finally(() => {
            applyingRef.current = false;
          });
        }}
        onCancel={() => setConfirming(false)}
      />
    </section>
  );
}
