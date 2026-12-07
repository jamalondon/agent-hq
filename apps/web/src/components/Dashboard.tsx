import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { AGENT_IDS, AGENT_NAMES, type AgentId, type PublicUser } from '@agent-hq/shared';
import { AGENT_THEME } from '../agents';
import { useConnection, useOfficeModel } from '../live/useHq';
import { feedOpenByDefault } from '../office/viewport';
import { ActivityFeed } from './ActivityFeed';
import { OfficeView } from './OfficeView';

type Tab = 'office' | 'chat' | 'files';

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

function AgentTabs({ selected, onSelect }: { selected: AgentId; onSelect: (a: AgentId) => void }) {
  const model = useOfficeModel();
  return (
    <div className="agent-tabs" role="tablist" aria-label="Agents">
      {AGENT_IDS.map((id) => {
        const theme = AGENT_THEME[id];
        const active = id === selected;
        return (
          <button
            key={id}
            role="tab"
            aria-selected={active}
            className={`agent-tab ${id}`}
            style={{ background: active ? theme.bg : 'transparent', borderColor: theme.accent, color: active ? '#fff' : theme.accent }}
            onClick={() => onSelect(id)}
          >
            <span className={`presence ${model.agents[id].presence}`} aria-label={model.agents[id].presence} />
            {AGENT_NAMES[id]}
            {id === 'hilo' && (
              <span className="g-stripe" aria-hidden>
                {theme.stripe.map((c, i) => (
                  <i key={i} style={{ background: c }} />
                ))}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** v1.1: chat UI. The hub API is ready (docs/api-contract.md §4); this is a placeholder. */
function ChatStub() {
  const [agent, setAgent] = useState<AgentId>('milo');
  return (
    <section className="stub" aria-label="Chat">
      <AgentTabs selected={agent} onSelect={setAgent} />
      <div className="stub-body" style={{ borderColor: AGENT_THEME[agent].accent }}>
        <h2>Chat with {AGENT_NAMES[agent]}</h2>
        <p className="muted">Direct chat with each agent is coming in v1.1. For now, message Milo on Discord.</p>
      </div>
    </section>
  );
}

/** v1.1: file sharing UI (API ready, §5). Placeholder. */
function FilesStub() {
  return (
    <section className="stub" aria-label="Files">
      <div className="stub-body">
        <h2>Files</h2>
        <p className="muted">
          Drag-and-drop sharing with the Dell (<code>~/HQ/Inbox</code> and <code>~/HQ/Outbox/&lt;agent&gt;</code>) is coming in v1.1.
        </p>
      </div>
    </section>
  );
}

export function Dashboard({ user, onLogout }: Props) {
  const [tab, setTab] = useState<Tab>('office');
  const [feedOpen, toggleFeed] = useFeedPanel();
  const topbar = useRef<HTMLElement>(null);
  const topbarH = useElementHeight(topbar);
  return (
    <div className={`app tab-${tab}`} style={{ '--topbar-h': `${topbarH}px` } as CSSProperties}>
      <header className="topbar" ref={topbar}>
        <h1>
          Agent <span>HQ</span>
        </h1>
        <nav className="tabs" role="tablist" aria-label="Sections">
          {(['office', 'chat', 'files'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
              {t === 'office' ? 'Office' : t === 'chat' ? 'Chat' : 'Files'}
            </button>
          ))}
        </nav>
        <div className="topbar-right">
          <ConnectionBadge />
          <button type="button" className="link" onClick={onLogout} title={`Signed in as ${user.username}`}>
            Sign out
          </button>
        </div>
      </header>
      {/* Kept mounted (just hidden) so the scene and feed don't restart on every tab switch.
          Landscape: office fills the main area, activity is a collapsible side panel.
          Portrait: office full width, agent strip 2x2 under it, activity below (see styles.css). */}
      <main className={`office-layout ${feedOpen ? 'feed-open' : 'feed-closed'}`} hidden={tab !== 'office'}>
        <OfficeView />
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
            <ActivityFeed />
          </div>
        </aside>
      </main>
      {tab === 'chat' && (
        <main className="single">
          <ChatStub />
        </main>
      )}
      {tab === 'files' && (
        <main className="single">
          <FilesStub />
        </main>
      )}
    </div>
  );
}
