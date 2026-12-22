import { useSearchParams } from 'react-router';
import { LearningRecordsExportPanel } from '../components/LearningRecordsExportPanel';
import { NavBar } from '../components/NavBar';
import type { LearningRecordDatePreset } from '../types/export';
import styles from '../components/ExportShared.module.css';

function parsePresetParam(raw: string | null): LearningRecordDatePreset {
  if (raw === '7d' || raw === '30d' || raw === 'all') {
    return raw;
  }
  return 'all';
}

export function LearningRecordsExportPage() {
  const [params] = useSearchParams();
  const initialPreset = parsePresetParam(params.get('preset'));

  return (
    <>
      <NavBar title="导出学习记录" fallbackPath="/statistics" />
      <main className={styles.pageWrap} aria-label="导出学习记录">
        <LearningRecordsExportPanel initialDatePreset={initialPreset} />
      </main>
    </>
  );
}
