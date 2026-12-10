import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { getDataGeneration, subscribeDatabaseBlocked, type DataGeneration } from '../services/data-generation';

const GenerationContext = createContext<DataGeneration | null>(null);

export function DataGenerationProvider({ children, restored }: { children: ReactNode; restored: boolean }) {
  const [generation, setGeneration] = useState<DataGeneration | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeDatabaseBlocked(() => { if (active) setBlocked(true); });
    void getDataGeneration().then(value => {
      if (!active) return;
      setGeneration(value);
    }, () => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  if (failed || (generation === null && blocked)) {
    return <p role="alert">{restored ? '备份已恢复，但页面同步失败。' : '本地数据库暂时无法打开。'}
      {' '}请关闭其他 WordFlow 页面及旧版主屏幕窗口，更新 WordFlow 后重新打开。</p>;
  }
  if (generation === null) return <p role="status">正在读取本地数据…</p>;
  return <GenerationContext.Provider value={generation}>{children}</GenerationContext.Provider>;
}

export function useDataGeneration(): DataGeneration {
  const generation = useContext(GenerationContext);
  if (generation === null) throw new Error('DataGenerationProvider is required.');
  return generation;
}
