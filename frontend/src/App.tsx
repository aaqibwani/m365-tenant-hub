import { AuthenticatedTemplate, UnauthenticatedTemplate, useMsal } from '@azure/msal-react';
import { SERVICES, type ServiceKey } from '@hub/shared';
import {
  Activity, Cloud, CreditCard, FileCheck, Globe, KeyRound, Laptop,
  LayoutDashboard, Mail, ShieldCheck, Users, type LucideIcon,
} from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { dashboardClient } from './data/client';
import { apiScopes } from './msal';
import Overview from './pages/Overview';
import Onboarding from './pages/Onboarding';
import ServicePage from './pages/ServicePage';

const ICONS: Record<ServiceKey, LucideIcon> = {
  exchange: Mail,
  sharepoint: Globe,
  onedrive: Cloud,
  teams: Users,
  entra: KeyRound,
  defender: ShieldCheck,
  intune: Laptop,
  purview: FileCheck,
  licensing: CreditCard,
  health: Activity,
};

const groups = [...new Set(SERVICES.map((s) => s.group))];
const active = ({ isActive }: { isActive: boolean }) => (isActive ? 'on' : '');

interface OnboardingData {
  tenantStatus: 'pending' | 'active' | 'revoked';
  hasRole: boolean;
  consentUrl: string;
}

function TenantGate({ children }: { children: ReactNode }) {
  const { instance, accounts } = useMsal();
  const location = useLocation();

  const setupQuery = useQuery({
    queryKey: ['onboarding'],
    queryFn: () => api<OnboardingData>('/onboarding'),
    retry: 1,
    refetchOnWindowFocus: true,
  });

  const account = instance.getActiveAccount() ?? accounts[0];
  const consentFailed = new URLSearchParams(location.search).get('consent') === 'failed';

  const signOut = () => instance.logoutPopup({ account });

  if (setupQuery.isLoading) {
    return (
      <main className="main">
        <section className="card">
          <h1>Checking organization setup…</h1>
          <p className="sub">Verifying tenant connection and dashboard access.</p>
        </section>
      </main>
    );
  }

  if (setupQuery.error || !setupQuery.data) {
    return (
      <main className="main">
        <section className="card err" role="alert">
          <h1>Setup check failed</h1>
          <p>{(setupQuery.error as Error)?.message ?? 'Could not retrieve organization setup.'}</p>
          <button
            className="btn p"
            type="button"
            onClick={() => setupQuery.refetch()}
            disabled={setupQuery.isFetching}
          >
            {setupQuery.isFetching ? 'Checking…' : 'Try again'}
          </button>
          <button className="btn" type="button" onClick={signOut}>Sign out</button>
        </section>
      </main>
    );
  }

  const setup = setupQuery.data;

  if (setup.tenantStatus !== 'active' || !setup.hasRole) {
    return (
      <Onboarding
        setup={setup}
        accountName={account?.name ?? undefined}
        accountUsername={account?.username}
        onRefresh={() => { void setupQuery.refetch(); }}
        onSignOut={signOut}
        busy={setupQuery.isFetching}
        error={consentFailed ? 'Microsoft did not complete the admin consent process. Ask an administrator to review the request and try again.' : undefined}
      />
    );
  }

  return <>{children}</>;
}

function SignIn() {
  const { instance } = useMsal();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const signIn = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await instance.loginPopup({ scopes: apiScopes });
      instance.setActiveAccount(result.account);
    } catch (e) {
      setError((e as Error).message || 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="main">
      <section className="card">
        <h1>M365 Tenant Hub</h1>
        <p className="sub">
          Sign in with a work account to see the health of your Microsoft 365 tenant.
        </p>
        {error && <p className="err" role="alert">{error}</p>}
        <button
          type="button"
          className="btn p"
          onClick={signIn}
          disabled={busy}
        >
          {busy ? 'Signing in…' : 'Sign in with Microsoft'}
        </button>
      </section>
    </main>
  );
}

function Shell() {
  const { instance, accounts } = useMsal();
  const account = instance.getActiveAccount() ?? accounts[0];

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <LayoutDashboard />
          <div>
            M365 Tenant Hub
            <small>Multi-tenant admin insights</small>
          </div>
        </div>

        <nav className="nav" aria-label="Services">
          <NavLink to="/" end className={active}>
            <LayoutDashboard />
            <span>Overview</span>
          </NavLink>

          {groups.map((group) => (
            <Fragment key={group}>
              <div className="lbl">{group}</div>
              {SERVICES.filter((service) => service.group === group).map((service) => {
                const Icon = ICONS[service.key];
                return (
                  <NavLink
                    key={service.key}
                    to={`/${service.key}`}
                    className={active}
                  >
                    <Icon />
                    <span>{service.label}</span>
                  </NavLink>
                );
              })}
            </Fragment>
          ))}
        </nav>
      </aside>

      <div className="content">
        <header className="tb">
          <span className="crumb">
            Signed in as <b>{account?.name ?? account?.username ?? 'User'}</b>
          </span>
          <span className="sp" />
          <button
            type="button"
            className="btn"
            onClick={() => instance.logoutPopup({ account })}
          >
            Sign out
          </button>
        </header>

        {dashboardClient.isDemo && (
          <div className="demo-banner" role="status">Demo data — illustrative only; not live tenant information.</div>
        )}
        <main className="main">
          <Routes>
            <Route path="/" element={<Overview />} />
            <Route path="/:key" element={<ServicePage />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <>
      <UnauthenticatedTemplate>
        <SignIn />
      </UnauthenticatedTemplate>

      <AuthenticatedTemplate>
        <TenantGate>
          <Shell />
        </TenantGate>
      </AuthenticatedTemplate>
    </>
  );
}
