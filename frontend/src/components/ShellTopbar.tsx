import { Bell, Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ColorModeToggle } from './ThemeSwitcher';

function initials(name?: string, email?: string) {
  const src = (name ?? email ?? 'U').trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

export function ShellTopbar({
  displayName,
  username,
  onSignOut,
}: {
  displayName?: string;
  username?: string;
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const signOutRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const email = username ?? displayName ?? 'Signed-in user';
  const label = displayName ?? email;

  useEffect(() => {
    if (!open) return undefined;
    signOutRef.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const signOut = () => {
    setOpen(false);
    onSignOut();
  };

  return (
    <header className="topbar">
      <span className="topbar-brand-mobile">M365 Tenant Hub</span>
      <span className="sp" />
      <ColorModeToggle />
      <button type="button" className="icon-btn" aria-label="Search (coming soon)" disabled title="Search">
        <Search size={18} aria-hidden="true" />
      </button>
      <button type="button" className="icon-btn" aria-label="Notifications" disabled title="Notifications">
        <Bell size={18} aria-hidden="true" />
      </button>

      <div className="user-menu" ref={rootRef}>
        <button
          ref={triggerRef}
          type="button"
          className={`user-menu-trigger${open ? ' open' : ''}`}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-controls={menuId}
          title={label}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="user-avatar" aria-hidden="true">
            {initials(displayName, username)}
          </span>
          <span className="vh">Account menu for {label}</span>
        </button>

        {open && (
          <div id={menuId} className="user-menu-panel" role="menu" aria-label="Account">
            <div className="user-menu-identity" role="presentation">
              {displayName && displayName !== email && (
                <p className="user-menu-name">{displayName}</p>
              )}
              <p className="user-menu-email">{email}</p>
            </div>
            <button
              ref={signOutRef}
              type="button"
              role="menuitem"
              className="user-menu-signout"
              onClick={signOut}
            >
              Sign out
            </button>
          </div>
        )}
      </div>
    </header>
  );
}