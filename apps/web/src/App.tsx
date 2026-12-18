import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { ToastProvider } from './components/Toast.js';
import { AuthProvider, RequireAuth } from './context/AuthContext.js';
import { BookDetailPage } from './pages/BookDetailPage.js';
import { CharactersPage } from './pages/CharactersPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { ReaderPage } from './pages/ReaderPage.js';
import { ReadingStatsPage } from './pages/ReadingStatsPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { ShelfPage } from './pages/ShelfPage.js';
import { SourcesPage } from './pages/SourcesPage.js';

export function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              path="/"
              element={
                <RequireAuth>
                  <ShelfPage />
                </RequireAuth>
              }
            />
            <Route
              path="/reading"
              element={
                <RequireAuth>
                  <ReadingStatsPage />
                </RequireAuth>
              }
            />
            <Route
              path="/books/:id/people"
              element={
                <RequireAuth>
                  <CharactersPage />
                </RequireAuth>
              }
            />
            <Route
              path="/books/:id"
              element={
                <RequireAuth>
                  <BookDetailPage />
                </RequireAuth>
              }
            />
            <Route
              path="/books/:id/read"
              element={
                <RequireAuth>
                  <ReaderPage />
                </RequireAuth>
              }
            />
            <Route
              path="/books/:id/read/:chapterIndex"
              element={
                <RequireAuth>
                  <ReaderPage />
                </RequireAuth>
              }
            />
            <Route
              path="/sources"
              element={
                <RequireAuth>
                  <SourcesPage />
                </RequireAuth>
              }
            />
            <Route
              path="/settings"
              element={
                <RequireAuth>
                  <SettingsPage />
                </RequireAuth>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
