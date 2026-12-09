import { useState, useSyncExternalStore } from 'react';
import { useAppUpdates } from '../hooks/useAppUpdates';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { hasAppWrites, subscribeAppWrites } from '../lib/app-writes';
import { appRelease } from '../pwa/release';
import { applyAppUpdate, checkAppUpdate, deferAppUpdate } from '../services/app-updates';
import { Button } from './Button';
import { Card } from './Card';
import { ConfirmDialog } from './ConfirmDialog';
import { InlineMessage } from './InlineMessage';
import styles from './AppUpdateCard.module.css';

export function AppUpdateCard() {
  const updates = useAppUpdates();
  const { view: dictionary } = useDictionaryStatus();
  const writesPending = useSyncExternalStore(subscribeAppWrites, hasAppWrites);
  const [confirming, setConfirming] = useState(false);

  let offlineStatus = '正在准备应用资源。首次初始化需要联网。';
  if (!updates.supported) offlineStatus = '当前环境不支持应用离线启动。';
  else if (updates.shellReady && dictionary.localReady) offlineStatus = '可完整离线使用';
  else if (updates.shellReady) offlineStatus = '请联网完成词典初始化。';
  else if (updates.checking === 'failed') offlineStatus = '应用离线资源未就绪，请联网重新检查更新。';

  return (
    <section aria-label="软件与离线" className={styles.section}>
      <h2>软件与离线</h2>
      <Card className={styles.card}>
        <p className={styles.version}>WordFlow {appRelease.version} · 构建 {appRelease.build}</p>
        <p role="status">{offlineStatus}</p>
        {updates.fallbackBuild && (
          <p role="status">可从备用构建 {updates.fallbackBuild} 离线启动。联网后可修复新版。</p>
        )}
        {updates.supported && (
          <>
            {updates.pending && (
              <p role="status">{updates.deferred ? '已推迟更新，新版仍可安装。' : '有新版本可用。'}</p>
            )}
            {updates.checking === 'current' && !updates.pending && <p role="status">当前已是最新版本。</p>}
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
            {updates.pending && writesPending && <p role="status">请等待保存或导入完成后再更新。</p>}
          </>
        )}
        <p>学习数据保存在当前设备的浏览器或主屏幕 Web App 中。软件更新不会跨设备同步学习数据。备份功能上线前，请仅使用测试词本。</p>
      </Card>
      <ConfirmDialog
        open={confirming}
        title="确认更新 WordFlow"
        description="确认本页操作已保存。更新会重新加载当前页面，其他标签页可继续使用。"
        confirmLabel="已保存，更新"
        cancelLabel="返回"
        onConfirm={() => {
          setConfirming(false);
          void applyAppUpdate();
        }}
        onCancel={() => setConfirming(false)}
      />
    </section>
  );
}
