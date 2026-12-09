import { Navigate, Route, Routes } from 'react-router';
import { AppLayout } from './components/AppLayout';
import { ToastProvider } from './components/Toast';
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
import './styles/tokens.css';
import './styles/global.css';

export default function App() {
  return (
    <SettingsProvider>
      <DictionaryProvider>
        <WordbooksProvider>
          <ToastProvider>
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
          </ToastProvider>
        </WordbooksProvider>
      </DictionaryProvider>
    </SettingsProvider>
  );
}
