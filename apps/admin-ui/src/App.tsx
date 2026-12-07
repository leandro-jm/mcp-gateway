import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { useSession } from './api/session';
import { isStaff, Shell } from './components/Shell';
import { PageSkeleton } from './components/Skeleton';
import { useOnboarding } from './lib/onboarding';

// Pages with editors (CodeMirror) are loaded on demand.
const OnboardingPage = lazy(() => import('./pages/Onboarding').then((m) => ({ default: m.OnboardingPage })));
const ToolsPage = lazy(() => import('./pages/Tools').then((m) => ({ default: m.ToolsPage })));
const SourcesPage = lazy(() => import('./pages/Sources').then((m) => ({ default: m.SourcesPage })));
const ServersPage = lazy(() => import('./pages/Servers').then((m) => ({ default: m.ServersPage })));
const PlaygroundPage = lazy(() => import('./pages/Playground').then((m) => ({ default: m.PlaygroundPage })));
const ComposerPage = lazy(() => import('./pages/Composer').then((m) => ({ default: m.ComposerPage })));
const PoliciesPage = lazy(() => import('./pages/Policies').then((m) => ({ default: m.PoliciesPage })));
const PiiPage = lazy(() => import('./pages/Pii').then((m) => ({ default: m.PiiPage })));
const ProjectionsPage = lazy(() => import('./pages/Projections').then((m) => ({ default: m.ProjectionsPage })));
const ApprovalsPage = lazy(() => import('./pages/Approvals').then((m) => ({ default: m.ApprovalsPage })));
const DriftPage = lazy(() => import('./pages/Drift').then((m) => ({ default: m.DriftPage })));
const ObservabilityPage = lazy(() => import('./pages/Observability').then((m) => ({ default: m.ObservabilityPage })));
const CallsPage = lazy(() => import('./pages/Calls').then((m) => ({ default: m.CallsPage })));
const SessionsPage = lazy(() => import('./pages/Sessions').then((m) => ({ default: m.SessionsPage })));
const AgentsPage = lazy(() => import('./pages/Agents').then((m) => ({ default: m.AgentsPage })));
const AuditPage = lazy(() => import('./pages/Audit').then((m) => ({ default: m.AuditPage })));
const UsersPage = lazy(() => import('./pages/Users').then((m) => ({ default: m.UsersPage })));
const TenantsPage = lazy(() => import('./pages/Tenants').then((m) => ({ default: m.TenantsPage })));
const TokensPage = lazy(() => import('./pages/Tokens').then((m) => ({ default: m.TokensPage })));
const SettingsPage = lazy(() => import('./pages/Settings').then((m) => ({ default: m.SettingsPage })));

/** The app opens on the getting-started guide while its essential steps are pending (ADR-023). */
function HomeRedirect() {
  const { me } = useSession();
  const onboarding = useOnboarding();
  if (!isStaff(me)) return <Navigate to="/approvals" replace />;
  if (onboarding.isLoading) return <PageSkeleton />;
  return <Navigate to={onboarding.essentialComplete || onboarding.dismissed ? '/tools' : '/onboarding'} replace />;
}

function FallbackRedirect() {
  const { me } = useSession();
  return <Navigate to={isStaff(me) ? '/tools' : '/approvals'} replace />;
}

export function App() {
  return (
    <Shell>
      <Suspense fallback={<PageSkeleton />}>
        <Routes>
          <Route path="/" element={<HomeRedirect />} />
          <Route path="/onboarding" element={<OnboardingPage />} />
          <Route path="/tools" element={<ToolsPage />} />
          <Route path="/sources" element={<SourcesPage />} />
          <Route path="/servers" element={<ServersPage />} />
          <Route path="/playground" element={<PlaygroundPage />} />
          <Route path="/composer" element={<ComposerPage />} />
          <Route path="/policies" element={<PoliciesPage />} />
          <Route path="/pii" element={<PiiPage />} />
          <Route path="/projections" element={<ProjectionsPage />} />
          <Route path="/approvals" element={<ApprovalsPage />} />
          <Route path="/approvals/:id" element={<ApprovalsPage />} />
          <Route path="/drift" element={<DriftPage />} />
          <Route path="/observability" element={<ObservabilityPage />} />
          <Route path="/calls" element={<CallsPage />} />
          <Route path="/sessions" element={<SessionsPage />} />
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/audit" element={<AuditPage />} />
          <Route path="/users" element={<UsersPage />} />
          <Route path="/tenants" element={<TenantsPage />} />
          <Route path="/tokens" element={<TokensPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<FallbackRedirect />} />
        </Routes>
      </Suspense>
    </Shell>
  );
}
