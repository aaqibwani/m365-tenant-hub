import { AuthenticatedTemplate, UnauthenticatedTemplate, useMsal } from '@azure/msal-react';
import { SERVICES, type ServiceKey } from '@hub/shared';
import {
  Activity, Cloud, CreditCard, FileCheck, Globe, KeyRound, Laptop, LayoutDashboard, Mail, ShieldCheck, Users,
  type LucideIcon,
} from 'lucide-react';
import { Fragment } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import { apiScopes } from './msal';
import Overview from './pages/Overview';
import ServicePage from './pages/ServicePage';

const ICONS: Record<ServiceKey, LucideIcon> = {
  exchange: Mail, sharepoint: Globe, onedrive: Cloud, teams: Users, entra: KeyRound,
  defender: ShieldCheck, intune: Laptop, purview: FileCheck, licensing: CreditCard, health: Activity,
};
const groups = [...new Set(SERVICES.map((s) => s.group))];
const active = ({ isActive }: { isActive: boolean }) => (isActive ? 'on' : '');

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
      </AuthenticatedTemplate>
    </>
  );
}
