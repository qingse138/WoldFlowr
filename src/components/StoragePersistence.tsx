import { useStoragePersistence, type StoragePersistenceStatus } from '../hooks/useStoragePersistence';
import { Button } from './Button';
import styles from './StoragePersistence.module.css';

const DESCRIPTIONS: Record<StoragePersistenceStatus, string> = {
  checking: '正在向浏览器确认当前站点的持久存储状态。',
  granted: '浏览器已批准持久存储，但卸载应用、清理网站数据或更换设备仍会导致数据丢失，请定期保存完整备份。',
  ungranted: '尚未获批持久存储，存储空间不足时浏览器可能清理本地数据。可尝试主动申请，并定期保存完整备份。',
  unsupported: '当前浏览器不支持持久存储申请接口，请定期保存完整备份。',
  unknown: '暂时无法确认持久存储状态，请定期保存完整备份。',
};

export function StoragePersistence() {
  const { status, label, canRequest, requesting, request } = useStoragePersistence();

  return (
    <div className={styles.block} aria-label="存储管理">
      <div className={styles.header}>
        <p className={styles.status}>存储持久化：{label}</p>
        {canRequest && (
          <Button variant="secondary" compact busy={requesting} onClick={() => void request()}>
            申请持久存储
          </Button>
        )}
      </div>
      <p className={styles.hint}>{DESCRIPTIONS[status]}</p>
    </div>
  );
}
