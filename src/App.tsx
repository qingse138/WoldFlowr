import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { AppLayout } from './components/AppLayout';
import { ToastProvider, useToast } from './components/Toast';
import { DataGenerationProvider } from './hooks/useDataGeneration';
import { DictionaryProvider } from './hooks/useDictionaryStatus';
import { SettingsProvider, useSettings } from './hooks/useSettings';
import { WordbooksProvider, useWordbooks } from './hooks/useWordbooks';
import { CustomWordEditorPage } from './pages/CustomWordEditorPage';
import { ConsolidationPage } from './pages/ConsolidationPage';
import { ConsolidationRoundPage } from './pages/ConsolidationRoundPage';
import { HomePage } from './pages/HomePage';
import { ImportPage } from './pages/ImportPage';
import { LearningRecordsExportPage } from './pages/LearningRecordsExportPage';
import { RecallStudyPage } from './pages/RecallStudyPage';
import { RecallSummaryPage } from './pages/RecallSummaryPage';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import { SpellingPage } from './pages/SpellingPage';
import { SpellingRoundPage } from './pages/SpellingRoundPage';
import { StatisticsPage } from './pages/StatisticsPage';
import { WordbookDetailPage } from './pages/WordbookDetailPage';
import { WordbooksPage } from './pages/WordbooksPage';
import { WordDetailPage } from './pages/WordDetailPage';
import { getDataRestoreRevision, getDataRestoreSyncWarning, subscribeDataRestore } from './services/backup';
import './styles/tokens.css';
import './styles/global.css';

export default function App() {
  return (
    <ToastProvider>
      <DictionaryProvider>
        <UserDataRoutes />
      </DictionaryProvider>
    </ToastProvider>
  );
}

function UserDataRoutes() {
  const revision = useSyncExternalStore(subscribeDataRestore, getDataRestoreRevision);
  const initialRevision = useRef(revision);
  const previousRevision = useRef(revision);
  const restored = previousRevision.current !== revision;
  const { pathname } = useLocation();
  const returnToHome = restored && (pathname === '/study' || pathname.startsWith('/study/') ||
    pathname === '/consolidation' || pathname.startsWith('/consolidation/') ||
    pathname === '/spelling' || pathname.startsWith('/spelling/'));
  useEffect(() => {
    if (restored && !returnToHome) previousRevision.current = revision;
  }, [restored, returnToHome, revision]);

  // Opening a study route can reconcile and persist the checkpoint. Let the user
  // explicitly resume the recovered session from the refreshed home screen.
  if (returnToHome) return <Navigate to="/" replace />;

  return (
    <DataGenerationProvider key={revision} restored={revision !== initialRevision.current}>
      <SettingsProvider>
        <WordbooksProvider>
          {revision !== initialRevision.current && <RestoreFeedback />}
          <Routes>
            <Route element={<AppLayout />}>
              <Route index element={<HomePage />} />
              <Route path="books" element={<WordbooksPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="search" element={<SearchPage />} />
              <Route path="word/:wordId" element={<WordDetailPage />} />
              <Route path="custom/new" element={<CustomWordEditorPage />} />
              <Route path="custom/:wordId/edit" element={<CustomWordEditorPage />} />
              <Route path="books/:bookId" element={<WordbookDetailPage />} />
              <Route path="books/:bookId/import" element={<ImportPage />} />
              <Route path="study/:sessionId/summary" element={<RecallSummaryPage />} />
              <Route path="study/:sessionId?" element={<RecallStudyPage />} />
              <Route path="consolidation" element={<ConsolidationPage />} />
              <Route path="consolidation/:sessionId" element={<ConsolidationRoundPage />} />
              <Route path="spelling" element={<SpellingPage />} />
              <Route path="spelling/:sessionId" element={<SpellingRoundPage />} />
              <Route path="statistics" element={<StatisticsPage />} />
              <Route path="export/records" element={<LearningRecordsExportPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </WordbooksProvider>
      </SettingsProvider>
    </DataGenerationProvider>
  );
}

function RestoreFeedback() {
  const { settings, error: settingsError } = useSettings();
  const { loading, error: booksError } = useWordbooks();
  const { showToast } = useToast();
  const shown = useRef(false);

  useEffect(() => {
    const failed = settingsError || booksError;
    if (shown.current || (!failed && (!settings || loading))) return;
    shown.current = true;
    if (failed) {
      showToast('备份已恢复，但页面同步失败。请重新打开 WordFlow。');
    } else {
      showToast(getDataRestoreSyncWarning()
        ? '备份已恢复。部分页面同步异常，请重新打开其他 WordFlow 页面。'
        : '已恢复备份，学习数据已重新加载。');
    }
  }, [settings, settingsError, loading, booksError, showToast]);
  return null;
}
