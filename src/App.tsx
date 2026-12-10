import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { AppLayout } from './components/AppLayout';
import { ToastProvider, useToast } from './components/Toast';
import { DictionaryProvider } from './hooks/useDictionaryStatus';
import { SettingsProvider } from './hooks/useSettings';
import { WordbooksProvider } from './hooks/useWordbooks';
import { CustomWordEditorPage } from './pages/CustomWordEditorPage';
import { HomePage } from './pages/HomePage';
import { ImportPage } from './pages/ImportPage';
import { RecallStudyPage } from './pages/RecallStudyPage';
import { RecallSummaryPage } from './pages/RecallSummaryPage';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import { WordbookDetailPage } from './pages/WordbookDetailPage';
import { WordbooksPage } from './pages/WordbooksPage';
import { WordDetailPage } from './pages/WordDetailPage';
import { getDataRestoreRevision, subscribeDataRestore } from './services/backup';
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
  const previousRevision = useRef(revision);
  const restored = previousRevision.current !== revision;
  const { pathname } = useLocation();
  const returnToHome = restored && (pathname === '/study' || pathname.startsWith('/study/'));
  const { showToast } = useToast();
  useEffect(() => {
    if (restored && !returnToHome) {
      previousRevision.current = revision;
      showToast('已恢复备份，学习数据已重新加载。');
    }
  }, [restored, returnToHome, revision, showToast]);

  // Opening a study route can reconcile and persist the checkpoint. Let the user
  // explicitly resume the recovered session from the refreshed home screen.
  if (returnToHome) return <Navigate to="/" replace />;

  return (
    <SettingsProvider key={revision}>
      <WordbooksProvider>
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
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </WordbooksProvider>
    </SettingsProvider>
  );
}
