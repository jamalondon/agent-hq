import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { AgentId, PublicUser } from '@agent-hq/shared';
import type { Focus } from '../live/focus';
import { useConnection, useOfficeModel } from '../live/useHq';
import { feedOpenByDefault } from '../office/viewport';
import { ActivityFeed } from './ActivityFeed';
import { ChatDock } from './ChatDock';
import { OfficeView } from './OfficeView';

interface Props {
  user: PublicUser;
  onLogout: () => void;
}

/**
 * Open/closed state of the landscape activity panel. Until Jamal toggles it, it follows the
 * screen width (open from 1280px); after a toggle his choice sticks for the session.
 */
function useFeedPanel(): [boolean, () => void] {
  const [wide, setWide] = useState(() => feedOpenByDefault(window.innerWidth));
  const [choice, setChoice] = useState<boolean | null>(null);
  useEffect(() => {
    const onResize = (): void => setWide(feedOpenByDefault(window.innerWidth));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const open = choice ?? wide;
  return [open, () => setChoice(!open)];
}

/** Live border-box height of an element (the top bar wraps on small screens). */
function useElementHeight(ref: RefObject<HTMLElement | null>): number {
  const [h, setH] = useState(56);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (): void => setH(Math.round(el.getBoundingClientRect().height) || 56);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return h;
}

function ConnectionBadge() {
  const conn = useConnection();
  const model = useOfficeModel();
  let label = 'Live';
  let cls = 'ok';
  if (conn !== 'open') {
    label = conn === 'connecting' ? 'Connecting…' : 'Reconnecting…';
    cls = 'warn';
  } else if (!model.bridgeConnected) {
    label = 'Dell offline';
    cls = 'bad';
  }
  return (
    <span className={`conn ${cls}`} role="status" title={model.bridgeConnected ? 'Bridge connected' : 'Bridge (Dell) not connected'}>
      <span className="conn-dot" aria-hidden />
      {label}
    </span>
  );
}

/**
 * v1.1: one screen. Office on top, chat dock (text + files) underneath, activity on the right.
 * No page tabs: the office is never hidden, so the scene never has to recover from 0x0.
 * Clicking a card in the activity feed focuses the chat on that card with the agent involved.
 */
export function Dashboard({ user, onLogout }: Props) {
  const [feedOpen, toggleFeed] = useFeedPanel();
  const [agent, setAgent] = useState<AgentId>('milo');
  const [focus, setFocus] = useState<Focus | null>(null);
  const topbar = useRef<HTMLElement>(null);
  const topbarH = useElementHeight(topbar);
  const select = (f: Focus): void => {
    setFocus(f);
    if (f.agent) setAgent(f.agent);
  };
  return (
    <div className="app" style={{ '--topbar-h': `${topbarH}px` } as CSSProperties}>
      <header className="topbar" ref={topbar}>
        <h1>
          Agent <span>HQ</span>
        </h1>
        <div className="topbar-right">
          <ConnectionBadge />
          <button type="button" className="link" onClick={onLogout} title={`Signed in as ${user.username}`}>
            Sign out
          </button>
        </div>
      </header>
      {/* Landscape: office + chat in the main column, activity a collapsible side panel.
          Portrait: office, then chat, then activity (see styles.css). */}
      <main className={`office-layout ${feedOpen ? 'feed-open' : 'feed-closed'}`}>
        <div className="main-col">
          <OfficeView />
          <ChatDock agent={agent} onAgent={setAgent} focus={focus} onClearFocus={() => setFocus(null)} />
        </div>
        <aside className="feed-panel">
          <button
            type="button"
            className="feed-toggle"
            aria-expanded={feedOpen}
            aria-controls="activity-panel"
            aria-label={feedOpen ? 'Hide activity' : 'Show activity'}
            title={feedOpen ? 'Hide activity' : 'Show activity'}
            onClick={toggleFeed}
          >
            <span aria-hidden>{feedOpen ? '›' : '‹'}</span>
            <span className="feed-toggle-label" aria-hidden>
              Activity
            </span>
          </button>
          <div className="feed-panel-body" id="activity-panel">
            <ActivityFeed onSelect={select} selectedTaskId={focus?.taskId ?? null} />
          </div>
        </aside>
      </main>
    </div>
  );
}
