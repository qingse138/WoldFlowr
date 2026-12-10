import { useEffect, useState } from 'react';
import { Button } from './Button';

type Status = 'checking' | 'granted' | 'ungranted' | 'unsupported' | 'unknown';
const labels: Record<Status, string> = {
  checking: '正在检查', granted: '已获批', ungranted: '未获批', unsupported: '浏览器不支持', unknown: '无法确认',
};

export function StoragePersistence() {
  const storage = navigator.storage;
  const [status, setStatus] = useState<Status>('checking');
  const [requesting, setRequesting] = useState(false);

  useEffect(() => {
    if (typeof storage?.persisted !== 'function') {
      setStatus('unsupported');
      return;
    }
    let active = true;
    void storage.persisted().then(
      granted => { if (active) setStatus(granted ? 'granted' : 'ungranted'); },
      () => { if (active) setStatus('unknown'); },
    );
    return () => { active = false; };
  }, [storage]);

  async function request() {
    setRequesting(true);
    try {
      setStatus(await storage.persist() ? 'granted' : 'ungranted');
    } catch {
      setStatus('unknown');
    } finally {
      setRequesting(false);
    }
  }

  return (
    <div>
      <p>存储持久化：{labels[status]}</p>
      {typeof storage?.persist === 'function' && (status === 'ungranted' || status === 'unknown') && (
        <Button variant="secondary" busy={requesting} onClick={() => void request()}>申请持久存储</Button>
      )}
    </div>
  );
}
