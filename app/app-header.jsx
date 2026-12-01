'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

const destinations = [
  { label: 'Backtests', href: '/backtests' },
  { label: 'Batches', href: '/batches', related: ['/research-jobs', '/portfolio'] },
  { label: 'Market', href: '/market' },
  { label: 'Research', href: '/research-sources', related: ['/research-discovery', '/reports'] },
  { label: 'Strategies', href: '/strategies' },
  { label: 'Evaluations', href: '/evaluations', related: ['/scheduled-evaluations'] },
  { label: 'Portfolios', href: '/paper-books' }
];

const offlineDestinations = [
  destinations[0],
  { label: 'Portfolio backtest', href: '/portfolio' }
];

export default function AppHeader({ offline, account }) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef(null);

  useEffect(() => setMenuOpen(false), [pathname]);

  if (['/', '/my-account', '/lessons', '/stocks'].includes(pathname) || pathname.startsWith('/stocks/')) return null;

  function dismissMenu(event) {
    if (event.key === 'Escape' && menuOpen) {
      setMenuOpen(false);
      menuButton.current?.focus();
    }
  }

  return (
    <header className="app-header" onKeyDown={dismissMenu}>
      <a className="app-skip-link" href="#app-content">Skip to content</a>
      <div className="app-header-inner">
        <Link className="app-brand" href="/backtests" onClick={() => setMenuOpen(false)}>
          <span className="app-brand-mark" aria-hidden="true"><i /><i /><i /></span>
          <span>Trading Lab</span>
        </Link>
        <button
          className="app-menu-toggle"
          type="button"
          aria-expanded={menuOpen}
          aria-controls="app-primary-nav"
          onClick={() => setMenuOpen(open => !open)}
          ref={menuButton}
        >
          <span className="app-menu-icon" aria-hidden="true" />
          Menu
        </button>
        <nav id="app-primary-nav" className="app-primary-nav" data-open={menuOpen} aria-label="Primary">
          {(offline ? offlineDestinations : destinations).map(({ label, href, related }) => {
            const current = pathname === href ? 'page' : related?.includes(pathname) ? 'location' : undefined;
            return (
              <Link key={href} href={href} aria-current={current} onClick={() => setMenuOpen(false)}>
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="app-header-account">
          {account ?? <span className="app-account-label">{offline ? 'Offline demo' : 'Sign-in unavailable'}</span>}
        </div>
      </div>
    </header>
  );
}
