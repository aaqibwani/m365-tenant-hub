
import { AuthenticatedTemplate, UnauthenticatedTemplate, useMsal } from '@azure/msal-react';
import { SERVICES, type ServiceKey } from '@hub/shared';
import {
  Activity, Cloud, CreditCard, FileCheck, Globe, KeyRound, Laptop, LayoutDashboard, Mail, ShieldCheck, Users,
  type LucideIcon,
} from 'lucide-react';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import { api } from './api';
import { apiScopes } from './msal';
import Overview from './pages/Overview';
import ServicePage from './pages/ServicePage';

const ICONS: Record<ServiceKey, LucideIcon> = {
  exchange: Mail, sharepoint: Globe, onedrive: Cloud, teams: Users, entra: KeyRound,
  defender: ShieldCheck, intune: Laptop, purview: FileCheck, licensing: CreditCard, health: Activity,
};
const groups = [...new Set(SERVICES.map((s) => s.group))];
const active = ({ isActive }: { isActive: boolean }) => (isActive ? 'on' : '');

interface Onboarding {
  tenantStatus: 'pending' | 'active' | 'revoked';
  hasRole: boolean;
  consentUrl: string;
}

function TenantGate({ children }: { children: ReactNode }) {
  const [setup, setSetup] = useState<Onboarding | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<Onboarding>('/onboarding').then(setSetup).catch((e: Error) => setError(e.message));
  }, []);

  if (error) return <main className="main"><section className="card err"><h1>Setup check failed</h1><p>{error}</p><button className="btn" onClick={() => window.location.reload()}>Try again</button></section></main>;
  if (!setup) return <main className="main"><section className="card"><h1>Checking organization setup…</h1><p className="sub">Verifying tenant connection and dashboard access.</p></section></main>;

  if (setup.tenantStatus !== 'active') {
    return (
      <main className="main">
        <section className="card">
          <h1>Connect your organization</h1>
          <p className="sub">A Microsoft 365 tenant administrator must approve the application permissions before M365 Tenant Hub can collect organization data.</p>
          <a className="btn p" href={setup.consentUrl}>Continue to Microsoft admin consent</a>
          <p className="sub">After approval, Microsoft will return you to this app. If you are not an administrator, ask your tenant administrator to open this link.</p>
        </section>
      </main>
    );
  }

  if (!setup.hasRole) {
    return (
      <main className="main">
        <section className="card">
          <h1>Organization connected</h1>
          <p className="sub">Administrator consent has been granted. To view tenant data, an administrator must assign you the <b>Hub.Reader</b> app role in the M365 Tenant Hub Enterprise application.</p>
        </section>
      </main>
    );
  }
  return <>{children}</>;
}

export default function App() {
  const { instance, accounts } = useMsal();
  const signIn = async () => instance.setActiveAccount((await instance.loginPopup({ scopes: apiScopes })).account);

  return (
    <>
      <UnauthenticatedTemplate>
        <main className="main">
          <section className="card">
            <h1>M365 Tenant Hub</h1>
            <p className="sub">Sign in with a work account to see the health of your Microsoft 365 tenant.</p>
            <button type="button" className="btn p" onClick={signIn}>Sign in with Microsoft</button>
          </section>
        </main>
      </UnauthenticatedTemplate>

      <AuthenticatedTemplate>
        <TenantGate>
          <div className="app">
            <aside className="side">
              <div className="brand">
                <LayoutDashboard />
                <div>M365 Tenant Hub<small>Multi-tenant admin insights</small></div>
              </div>
              <nav className="nav" aria-label="Services">
                <NavLink to="/" end className={active}><LayoutDashboard /><span>Overview</span></NavLink>
                {groups.map((g) => (
                  <Fragment key={g}>
                    <div className="lbl">{g}</div>
                    {SERVICES.filter((s) => s.group === g).map((s) => {
                      const Icon = ICONS[s.key];
                      return (
                        <NavLink key={s.key} to={`/${s.key}`} className={active}><Icon /><span>{s.label}</span></NavLink>
                      );
                    })}
                  </Fragment>
                ))}
              </nav>
            </aside>
            <div className="content">
              <header className="tb">
                <span className="crumb">Signed in as <b>{accounts[0]?.username}</b></span>
                <span className="sp" />
                <button type="button" className="btn" onClick={() => instance.logoutPopup()}>Sign out</button>
              </header>
              <main className="main">
                <Routes>
                  <Route path="/" element={<Overview />} />
                  <Route path="/:key" element={<ServicePage />} />
                </Routes>
              </main>
            </div>
          </div>
        </TenantGate>
      </AuthenticatedTemplate>
    </>
  );
}
