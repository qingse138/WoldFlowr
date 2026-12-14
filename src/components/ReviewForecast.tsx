import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { getDataGeneration } from '../services/data-generation';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { getHomeReviewForecast, type HomeLearningData } from '../services/home-learning';

export function ReviewForecast({ home }: { home: HomeLearningData }) {
  const generation = useDataGeneration();
  const [result, setResult] = useState<{ home: HomeLearningData; text: string; reopen?: boolean }>();
  useEffect(() => {
    let active = true;
    async function read() {
      const forecast = await getHomeReviewForecast();
      if (!active) return;
      if (forecast.generation !== generation || await getDataGeneration() !== generation) {
        if (active) setResult({ home, text: '数据已恢复，请重新打开首页核对学习安排。', reopen: true });
        return;
      }
      if (forecast.wordbookId !== home.wordbook?.id || forecast.studyDate !== home.plan.studyDate) {
        throw new Error('home-changed');
      }
      const scope = forecast.scope === 'allWordbooks' ? '跨本复习' : '本词本';
      if (active) setResult({ home,
        text: `${scope} · 已到期 ${forecast.dueNow} 词 · 今天稍后预计到期 ${forecast.laterToday} 词` });
    }
    void read().catch(() => { if (active) setResult({ home, text: '到期预测暂时不可用' }); });
    return () => { active = false; };
  }, [home, generation]);
  if (result?.home === home && result.reopen) return <p role="alert">{result.text}
    <Link to="/" target="_blank" rel="noopener noreferrer">在新页面打开首页</Link>
  </p>;
  return <p>{result?.home === home ? result.text : '正在读取到期安排…'}</p>;
}
