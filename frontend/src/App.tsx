import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { ToastContainer } from './components/ToastContainer';
import { LoginPage } from './pages/LoginPage';
import { TaskListPage } from './pages/TaskListPage';
import { MapEditorPage } from './pages/MapEditorPage';
import { MapTaskPickerPage } from './pages/MapTaskPickerPage';
import { ReviewQueuePage } from './pages/ReviewQueuePage';
import { ReviewWorkspacePage } from './pages/ReviewWorkspacePage';
import { AreaStatsPage } from './pages/AreaStatsPage';
import { TaskPipelinePage } from './pages/TaskPipelinePage';
import { SurveyWorkspacePage } from './pages/SurveyWorkspacePage';
import { SurveyChangePage } from './pages/SurveyChangePage';
import { BuildingExtractionPage } from './pages/BuildingExtractionPage';
import { FieldChecksPage } from './pages/FieldChecksPage';
import { FieldDispatchBoardPage } from './pages/FieldDispatchBoardPage';
import { OperationsOverviewPage } from './pages/OperationsOverviewPage';
import { DeliveryCenterPage } from './pages/DeliveryCenterPage';
import { AdminArchivePage } from './pages/AdminArchivePage';
import { AdminSettingsPage } from './pages/AdminSettingsPage';
import { PhaseTwoPlaceholderPage } from './pages/PhaseTwoPlaceholderPage';
import { RecycleBinPage } from './pages/RecycleBinPage';
import { AuditLogPage } from './pages/AuditLogPage';
import { BoardPage } from './pages/BoardPage';
import { useAuthStore } from './stores/authStore';
import { ErrorBoundary } from './components/ErrorBoundary';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function RequireAuth({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();
  if (!user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }
  return <>{children}</>;
}

function RequireSurveyor({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();
  if (!user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }
  if (user.role === 'admin') {
    return <Navigate to="/archive" replace />;
  }
  if (user.role === 'reviewer') {
    return <Navigate to="/reviews" replace />;
  }
  return <>{children}</>;
}

function RequireReviewer({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();
  if (!user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }
  if (user.role === 'admin') {
    return <Navigate to="/archive" replace />;
  }
  if (user.role === 'surveyor') {
    return <Navigate to="/tasks" replace />;
  }
  return <>{children}</>;
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();
  if (!user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }
  if (user.role === 'reviewer') {
    return <Navigate to="/reviews" replace />;
  }
  if (user.role === 'surveyor') {
    return <Navigate to="/tasks" replace />;
  }
  return <>{children}</>;
}

function MapEditRouteGuard() {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();
  if (!user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }
  const match = location.pathname.match(/^\/tasks\/([^/]+)\/edit$/);
  if (user.role === 'reviewer') {
    return <Navigate to={match ? `/reviews/${match[1]}` : '/reviews'} replace />;
  }
  if (user.role === 'admin') {
    return <Navigate to={match ? `/archive/${match[1]}` : '/archive'} replace />;
  }
  return <MapEditorPage />;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        {/* 最外层兜底：连 AppShell 都没渲染成功（例如登录页异常）时也不白屏。 */}
        <ErrorBoundary>
          <Routes>
          {/* App Landing / Home Page: Dedicated Login & Identity Entry */}
          <Route path="/" element={<LoginPage />} />
          <Route path="/login" element={<LoginPage />} />

          {/* Dedicated Reviewer Audit Workbench & Map QC Console */}
          <Route
            path="/reviews"
            element={
              <RequireReviewer>
                <AppShell>
                  <ReviewQueuePage />
                </AppShell>
              </RequireReviewer>
            }
          />
          <Route
            path="/reviews/:id"
            element={
              <RequireReviewer>
                <ReviewWorkspacePage />
              </RequireReviewer>
            }
          />

          {/* Dedicated Admin Final Deliverables Archive & Read-Only Deliverable Map */}
          <Route
            path="/archive"
            element={
              <RequireAdmin>
                <AppShell>
                  <AdminArchivePage />
                </AppShell>
              </RequireAdmin>
            }
          />
          <Route
            path="/archive/:id"
            element={
              <RequireAdmin>
                <ReviewWorkspacePage mode="deliverable" />
              </RequireAdmin>
            }
          />

          {/* Surveyor Task List */}
          <Route
            path="/tasks"
            element={
              <RequireSurveyor>
                <AppShell>
                  <TaskListPage />
                </AppShell>
              </RequireSurveyor>
            }
          />

          {/* Surveyor Map Editor (Reviewers route to /reviews/:id, Admins route to /archive/:id) */}
          <Route
            path="/maps"
            element={
              <RequireAuth>
                <AppShell>
                  <MapTaskPickerPage />
                </AppShell>
              </RequireAuth>
            }
          />
          <Route path="/tasks/:id/edit" element={<MapEditRouteGuard />} />
          <Route path="/tasks/:id/quality" element={<RequireAuth><AppShell><SurveyWorkspacePage tool="quality" /></AppShell></RequireAuth>} />
          <Route path="/tasks/:id/delivery" element={<RequireAuth><AppShell><SurveyWorkspacePage tool="delivery" /></AppShell></RequireAuth>} />
          <Route path="/changes" element={<RequireAuth><AppShell><SurveyChangePage /></AppShell></RequireAuth>} />
          <Route path="/buildings" element={<RequireAuth><AppShell><BuildingExtractionPage /></AppShell></RequireAuth>} />
          <Route path="/field-checks" element={<RequireAuth><AppShell><FieldChecksPage /></AppShell></RequireAuth>} />
          <Route path="/field-dispatch" element={<RequireAuth><AppShell><FieldDispatchBoardPage /></AppShell></RequireAuth>} />
          <Route path="/deliveries" element={<RequireAuth><AppShell><DeliveryCenterPage /></AppShell></RequireAuth>} />
          <Route path="/operations" element={<RequireAuth><AppShell><OperationsOverviewPage /></AppShell></RequireAuth>} />
          <Route path="/trash" element={<RequireAuth><AppShell><RecycleBinPage /></AppShell></RequireAuth>} />
          <Route path="/audit" element={<RequireAuth><AppShell><AuditLogPage /></AppShell></RequireAuth>} />
          <Route path="/board" element={<RequireAuth><AppShell><BoardPage /></AppShell></RequireAuth>} />

          {/* Batch Aerial Imagery Upload & Model Inference Pipeline */}
          <Route
            path="/tasks/:id"
            element={
              <RequireAuth>
                <AppShell>
                  <TaskPipelinePage />
                </AppShell>
              </RequireAuth>
            }
          />
          <Route
            path="/tasks/:id/upload"
            element={
              <RequireAuth>
                <AppShell>
                  <TaskPipelinePage />
                </AppShell>
              </RequireAuth>
            }
          />
          <Route
            path="/stats"
            element={
              <RequireAuth>
                <AppShell>
                  <AreaStatsPage />
                </AppShell>
              </RequireAuth>
            }
          />
          <Route
            path="/tasks/:id/stats"
            element={
              <RequireAuth>
                <AppShell>
                  <AreaStatsPage />
                </AppShell>
              </RequireAuth>
            }
          />
          <Route
            path="/tasks/:id/versions"
            element={
              <RequireAuth>
                <AppShell>
                  <SurveyWorkspacePage tool="versions" />
                </AppShell>
              </RequireAuth>
            }
          />
          <Route
            path="/tasks/:id/report"
            element={
              <RequireAuth>
                <AppShell>
                  <SurveyWorkspacePage tool="report" />
                </AppShell>
              </RequireAuth>
            }
          />
          <Route
            path="/settings"
            element={
              <RequireAdmin>
                <AppShell>
                  <AdminSettingsPage />
                </AppShell>
              </RequireAdmin>
            }
          />

          {/* P10 404 */}
          <Route
            path="*"
            element={
              <AppShell>
                <PhaseTwoPlaceholderPage
                  code="404"
                  title="页面不存在"
                  description="未匹配到对应路径，请返回登录页或调查任务列表。"
                />
              </AppShell>
            }
          />
        </Routes>
        </ErrorBoundary>
        <ToastContainer />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
