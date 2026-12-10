import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router';
import App from './App';
import { startAppUpdates } from './services/app-updates';
import { initializeData } from './services/initialize-data';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Missing application root element.');
}

createRoot(root).render(
  <StrictMode>
    <HashRouter>
      <DataStartup />
    </HashRouter>
  </StrictMode>,
);

function DataStartup() {
  const [status, setStatus] = useState<'loading' | 'waiting' | 'unavailable' | 'failed' | 'ready'>('loading');
  useEffect(() => {
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const showWaiting = () => { if (active) setStatus('waiting'); };
    const open = async () => {
      try {
        const result = await initializeData(showWaiting);
        if (!active) return;
        setStatus(result);
        if (result !== 'ready') {
          startAppUpdates();
          retry = setTimeout(open, 1_000);
        }
      } catch {
        if (active) setStatus('failed');
      }
    };
    // Start after StrictMode's synchronous effect setup and cleanup.
    retry = setTimeout(open, 0);
    return () => { active = false; clearTimeout(retry); };
  }, []);

  if (status === 'ready') return <App />;
  const text = {
    loading: '正在打开本地数据…',
    waiting: '请保存学习进度，再关闭其他 WordFlow 页面或在这些页面重新载入。此页会在可以安全升级时自动继续。',
    unavailable: '暂时无法确认本地数据可安全升级。请保存学习进度、关闭其他 WordFlow 页面，再联网重新打开。',
    failed: '本地数据库暂时无法打开。请重新打开 WordFlow 后重试。',
  }[status];
  return <main aria-label="WordFlow">
    <h1>WordFlow</h1>
    <p role={status === 'loading' ? 'status' : 'alert'}>{text}</p>
    {status !== 'loading' && <button onClick={() => location.reload()}>重新载入</button>}
  </main>;
}
