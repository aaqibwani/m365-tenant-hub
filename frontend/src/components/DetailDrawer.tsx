import { ArrowLeft, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Going back to a URL with a hash makes Chrome clear focus right after popstate, so check again.
function moveFocus(target: HTMLElement | null | undefined) {
  target?.focus();
  setTimeout(() => {
    if (document.activeElement === document.body) target?.focus();
  });
}

interface DrawerProps {
  title: string;
  caption?: ReactNode;
  /** Changes when the content is replaced, so focus moves to the new content. */
  view: string;
  onClose: () => void;
  onBack?: () => void;
  /** Where focus goes when the view changes. Defaults to the heading. */
  viewFocus?: () => HTMLElement | null | undefined;
  /** Where focus goes after closing. Defaults to the page heading. */
  returnFocus?: () => HTMLElement | null | undefined;
  children: ReactNode;
}

/** The button that opens a list, for returning focus to it. */
export const listButton = (key: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-list]')).find((el) => el.dataset.list === key);

/** Modal panel on the right. Rendered outside #root so that the whole page behind it can be inert. */
export function DetailDrawer(props: DrawerProps) {
  const { title, caption, view, onClose, onBack, children } = props;
  const drawerRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    const root = document.getElementById('root');
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (root) root.inert = true;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // A field in the panel can use Escape first, for example to clear a search.
        if (e.defaultPrevented) return;
        e.preventDefault();
        latest.current.onClose();
        return;
      }
      if (e.key !== 'Tab' || !drawerRef.current) return;
      const items = Array.from(drawerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
      const active = document.activeElement ?? document.body;
      const side = e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
      // Wrap only when nothing is left in the direction of travel.
      if (items.some((el) => el !== active && active.compareDocumentPosition(el) & side)) return;
      e.preventDefault();
      items[e.shiftKey ? items.length - 1 : 0]?.focus();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = overflow;
      // An inert element cannot take focus, so this comes first.
      if (root) root.inert = false;
      const heading = document.querySelector<HTMLElement>('#root h1');
      if (heading) heading.tabIndex = -1;
      moveFocus(latest.current.returnFocus?.() ?? heading);
    };
  }, []);

  useEffect(() => {
    moveFocus(latest.current.viewFocus?.() ?? headingRef.current);
  }, [view]);

  return createPortal(
    <>
      <div className="detail-drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside ref={drawerRef} className="detail-drawer" role="dialog" aria-modal="true" aria-labelledby="detail-drawer-title">
        <div className="detail-drawer-header">
          {onBack && (
            <button type="button" className="icon-btn" onClick={onBack} aria-label="Back to list">
              <ArrowLeft size={18} aria-hidden="true" />
            </button>
          )}
          <div className="detail-drawer-title">
            <h2 id="detail-drawer-title" ref={headingRef} tabIndex={-1}>{title}</h2>
            {caption && <span className="caption">{caption}</span>}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close details">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="detail-drawer-body" key={view}>{children}</div>
      </aside>
    </>,
    document.body,
  );
}

/** History entries added by the drawer: one step back within it, and all steps back to the page. */
interface DrawerHistory { back: number; close: number }

const readHistory = (state: unknown): DrawerHistory => {
  const saved = (state as { drawer?: Partial<DrawerHistory> } | null)?.drawer;
  return { back: Number(saved?.back) || 0, close: Number(saved?.close) || 0 };
};

/**
 * Keeps what a drawer shows in the query string, so links, Back and Forward work.
 * Pass every parameter the drawer uses. `names` must be a constant.
 */
export function useDrawerRoute(names: readonly string[]) {
  const location = useLocation();
  const { pathname, search, hash, state } = location;
  const navigate = useNavigate();
  const handled = useRef<typeof location>();
  const params = new URLSearchParams(search);
  const history = readHistory(state);

  // A second Escape or click before the first navigation finishes would go back too far.
  const once = (run: () => void) => {
    if (handled.current === location) return;
    handled.current = location;
    run();
  };
  const go = (next: URLSearchParams, drawer: DrawerHistory, replace: boolean) =>
    navigate({ pathname, search: next.toString(), hash }, { replace, state: { drawer }, preventScrollReset: true });
  const without = (removed: readonly string[]) => {
    const next = new URLSearchParams(search);
    for (const name of removed) next.delete(name);
    return next;
  };

  return {
    params,
    open: (name: string, value: string) => once(() => {
      const isOpen = names.some((n) => params.has(n));
      const next = new URLSearchParams(search);
      next.set(name, value);
      go(next, isOpen ? { back: 1, close: history.close && history.close + 1 } : { back: 0, close: 1 }, false);
    }),
    back: (name: string) => once(() => {
      if (history.back) navigate(-history.back);
      else go(without([name]), { back: 0, close: history.close }, true);
    }),
    close: () => once(() => {
      // After a pasted link there is nothing of ours to go back to.
      if (history.close) navigate(-history.close);
      else go(without(names), { back: 0, close: 0 }, true);
    }),
  };
}
