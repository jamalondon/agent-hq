import { useCallback, useEffect, useState } from 'react';
import { AGENT_IDS, AGENT_NAMES, EVENT_TYPES, isAgentId, type AgentId, type EventType, type HqEvent } from '@agent-hq/shared';
import { AGENT_THEME } from '../agents';
import { getEvents } from '../api';
import { ALERT_TYPES, describeEvent, isAlert, OFFICE_MOTION_TYPES, TYPE_LABELS } from '../live/eventText';
import { focusFromEvent, type Focus } from '../live/focus';
import { useLive } from '../live/useHq';

type TypeFilter = 'activity' | 'alerts' | 'all' | EventType;
type AgentFilter = 'all' | AgentId;

const MAX_ITEMS = 300;

/** Types sent to the hub for a filter (undefined = no type filter). */
export function typesFor(filter: TypeFilter): EventType[] | undefined {
  if (filter === 'all') return undefined;
  if (filter === 'alerts') return [...ALERT_TYPES];
  if (filter === 'activity') return EVENT_TYPES.filter((t) => !OFFICE_MOTION_TYPES.includes(t));
  return [filter];
}

function matches(e: HqEvent, agent: AgentFilter, types: EventType[] | undefined): boolean {
  if (types && !types.includes(e.type)) return false;
  if (agent !== 'all' && e.agent !== agent && e.targetAgent !== agent) return false;
  return true;
}

function timeLabel(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

interface Props {
  /** v1.1: clicking a card item focuses the chat on that card. */
  onSelect?: (f: Focus) => void;
  /** Task id currently focused (highlighted). */
  selectedTaskId?: string | null;
}

/** Live activity timeline (owner only): REST history + live WS events, filters, alert highlight. */
export function ActivityFeed({ onSelect, selectedTaskId = null }: Props = {}) {
  const live = useLive();
  const [agent, setAgent] = useState<AgentFilter>('all');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('activity');
  const [events, setEvents] = useState<HqEvent[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (before?: number) => {
      const types = typesFor(typeFilter);
      setLoading(true);
      setError(null);
      try {
        const res = await getEvents({
          agent: agent === 'all' ? undefined : agent,
          type: types?.join(','),
          before,
          limit: 50,
        });
        setEvents((prev) => {
          const merged = before ? [...prev, ...res.events] : res.events;
          const seen = new Set<number>();
          return merged.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true))).slice(0, MAX_ITEMS);
        });
        setNextBefore(res.nextBefore);
        const newest = res.events[0];
        if (newest) live.noteEventId(newest.id);
      } catch {
        setError('Couldn’t load activity.');
      } finally {
        setLoading(false);
      }
    },
    [agent, typeFilter, live],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const types = typesFor(typeFilter);
    return live.onEvent(({ event }) => {
      if (!matches(event, agent, types)) return;
      setEvents((prev) => (prev.some((e) => e.id === event.id) ? prev : [event, ...prev].sort((a, b) => b.id - a.id).slice(0, MAX_ITEMS)));
    });
  }, [live, agent, typeFilter]);

  const alertCount = events.filter(isAlert).length;

  return (
    <section className="feed" aria-label="Activity">
      <header className="feed-head">
        <h2>Activity</h2>
        {alertCount > 0 && (
          <button type="button" className="alert-chip" onClick={() => setTypeFilter('alerts')} title="Show only blocked / needs approval">
            {alertCount} need{alertCount === 1 ? 's' : ''} you
          </button>
        )}
      </header>
      <div className="feed-filters">
        <label>
          <span className="sr-only">Agent</span>
          <select aria-label="Filter by agent" value={agent} onChange={(e) => setAgent(e.target.value === 'all' || isAgentId(e.target.value) ? (e.target.value as AgentFilter) : 'all')}>
            <option value="all">All agents</option>
            {AGENT_IDS.map((a) => (
              <option key={a} value={a}>
                {AGENT_NAMES[a]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="sr-only">Type</span>
          <select aria-label="Filter by type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}>
            <option value="activity">Work activity</option>
            <option value="alerts">Blocked / needs approval</option>
            <option value="all">Everything</option>
            <optgroup label="Type">
              {EVENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABELS[t]}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <ol className="feed-list">
        {events.map((e) => {
          const color = e.agent ? AGENT_THEME[e.agent].accent : '#cfd6e0';
          const focus = onSelect ? focusFromEvent(e) : null;
          const cls = ['feed-item', isAlert(e) ? `alert ${e.type}` : '', focus ? 'clickable' : '', focus && e.taskId === selectedTaskId ? 'selected' : '']
            .filter(Boolean)
            .join(' ');
          const body = (
            <>
              <span className="feed-dot" style={{ background: color }} aria-hidden />
              <div className="feed-body">
                <div className="feed-line">
                  {isAlert(e) && <span className="badge">{e.type === 'blocked' ? 'Blocked' : 'Needs approval'}</span>}
                  {describeEvent(e)}
                </div>
                {e.summary && <div className="feed-summary">{e.summary}</div>}
                <div className="feed-meta">
                  <time dateTime={e.createdAt}>{timeLabel(e.createdAt)}</time>
                  {e.board && <span> · {e.board}</span>}
                  {e.taskId && <span> · {e.taskId}</span>}
                </div>
              </div>
            </>
          );
          return (
            <li key={e.id} className={cls} data-type={e.type}>
              {focus ? (
                <button
                  type="button"
                  className="feed-item-btn"
                  aria-pressed={e.taskId === selectedTaskId}
                  title={isAlert(e) ? 'Open this in chat and sort it out' : 'Chat about this card'}
                  onClick={() => onSelect!(focus)}
                >
                  {body}
                </button>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ol>
      {!loading && events.length === 0 && !error && <p className="muted empty">Nothing here yet.</p>}
      {loading && <p className="muted empty">Loading…</p>}
      {!loading && nextBefore !== null && (
        <button type="button" className="link more" onClick={() => void load(nextBefore)}>
          Load older
        </button>
      )}
    </section>
  );
}
