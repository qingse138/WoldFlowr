import { useEffect, useState } from 'react';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { studyDateAt } from '../lib/study-day';
import type { HomeLearningData } from '../services/home-learning';
import { getLearningStatistics } from '../services/learning-statistics';
import { listLearningWords } from '../services/learning-word-list';
import { getSettings } from '../services/settings';

export function ReviewForecast({ home }: { home: HomeLearningData }) {
  const generation = useDataGeneration();
  const [result, setResult] = useState<{ home: HomeLearningData; text: string }>();
  useEffect(() => {
    let active = true;
    async function read() {
      const settings = await getSettings();
      const book = home.wordbook;
      if (!book || settings.activeWordbookId !== book.id) return;
      let due = home.progress.due;
      let later = 0;
      if (settings.reviewAcrossWordbooks) {
        const stats = await getLearningStatistics('7d');
        if (stats.generation !== generation || stats.studyDate !== home.plan.studyDate) return;
        due = stats.forecast.dueNow.recall;
        later = stats.forecast.laterToday.recall;
      } else if (home.progress.learned > due) {
        // Read only the sorted window after outstanding cards, stopping at tomorrow.
        for (let offset = due; active; offset += 500) {
          const page = await listLearningWords(book.id, { filter: 'learned', sort: 'dueAt', offset, limit: 500 });
          const today = page.items.filter(row => row.nextReviewAt !== null &&
            studyDateAt(new Date(row.nextReviewAt), settings.dayBoundaryMinutes) === home.plan.studyDate);
          const newlyDue = today.filter(row => row.isDue).length;
          due += newlyDue;
          later += today.length - newlyDue;
          if (offset + page.items.length >= page.total || today.length < page.items.length || !page.items.length) break;
        }
      }
      const scope = settings.reviewAcrossWordbooks ? '跨本复习' : '本词本';
      if (active) setResult({ home, text: `${scope} · 已到期 ${due} 词 · 今天稍后预计到期 ${later} 词` });
    }
    void read().catch(() => { if (active) setResult({ home, text: '到期预测暂时不可用' }); });
    return () => { active = false; };
  }, [home, generation]);
  return <p>{result?.home === home ? result.text : '正在读取到期安排…'}</p>;
}
