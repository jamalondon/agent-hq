import { useState } from 'react';
import { AGENT_IDS, AGENT_NAMES, type AgentId, type PublicUser } from '@agent-hq/shared';
import { AGENT_THEME } from '../agents';
import { useConnection, useOfficeModel } from '../live/useHq';
import { ActivityFeed } from './ActivityFeed';
import { OfficeView } from './OfficeView';

type Tab = 'office' | 'chat' | 'files';

interface Props {
  user: PublicUser;
  onLogout: () => void;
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
  return (
    <div className="app">
      <header className="topbar">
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
      {/* Kept mounted (just hidden) so the scene and feed don't restart on every tab switch. */}
      <main className="office-layout" hidden={tab !== 'office'}>
        <OfficeView />
        <ActivityFeed />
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
