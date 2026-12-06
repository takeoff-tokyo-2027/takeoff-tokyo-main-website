import { type ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { TakeoffButton } from '@takeoff-tokyo/ui';
import logo from '@takeoff-tokyo/ui/assets/takeoff_tokyo.svg';
import type { Me } from './client';
interface PanelShellProps {
  children: ReactNode;
  me: Me | null;
  email?: string;
  signOut: () => void;
}

export function PanelShell({ children, me, email, signOut }: PanelShellProps) {
  const sections = [['/account/tickets', 'My tickets']];
  if (me?.canAccessOrders) sections.push(['/account/orders', 'Orders']);

  return (
    <div className="panel-shell">
      <a className="skip-link" href="#panel-main">
        Skip to content
      </a>
      <header className="panel-header">
        <div className="site-container panel-header-inner">
          <Link to="/" aria-label="Home">
            <img className="panel-logo" src={logo} height={30} alt="Takeoff Tokyo" />
          </Link>
          <div className="ticket-actions">
            {email && (
              <>
                <span className="panel-email">{email}</span>
                <TakeoffButton variant="ghost" size="sm" onClick={signOut}>
                  Sign out
                </TakeoffButton>
              </>
            )}
          </div>
        </div>
      </header>
      <div className="site-container panel-layout">
        {me && (
          <nav className="panel-nav" aria-label={'Account navigation'}>
            <div className="panel-nav-links">
              {sections.map(([to, label]) => (
                <NavLink key={to} to={to}>
                  {label}
                </NavLink>
              ))}
            </div>
          </nav>
        )}
        <main id="panel-main" className="panel-main" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}
