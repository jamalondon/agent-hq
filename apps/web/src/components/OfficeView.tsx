import { useEffect, useRef, useState } from 'react';
import { AGENT_IDS, AGENT_NAMES, INTERACTION_KINDS, isAgentId, type InteractionKind, type OfficeAgent } from '@agent-hq/shared';
import { AGENT_THEME } from '../agents';
import type { OfficeController } from '../office/game';
import { useLive, useOfficeModel } from '../live/useHq';

function stateText(a: OfficeAgent): string {
  if (a.presence === 'offline') return 'offline';
  const where = a.at === 'meeting' ? ' at the table' : a.at === 'other-agent' && a.withAgent ? ` at ${AGENT_NAMES[a.withAgent]}'s desk` : '';
  return `${a.state}${where}`;
}

/** The live pixel office (Phaser, lazy-loaded) plus a compact who's-doing-what strip. */
export function OfficeView() {
  const live = useLive();
  const model = useOfficeModel();
  const host = useRef<HTMLDivElement>(null);
  const ctrl = useRef<OfficeController | null>(null);
  const modelRef = useRef(model);
  modelRef.current = model;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let controller: OfficeController | null = null;
    const debug = new URLSearchParams(window.location.search).has('debug');
    import('../office/game')
      .then(({ createOfficeGame }) => {
        if (cancelled || !host.current) return;
        controller = createOfficeGame(host.current, modelRef.current, { debug });
        ctrl.current = controller;
      })
      .catch(() => setFailed(true));
    const off = live.onEvent(({ event, live: isLive }) => {
      if (!isLive || event.type !== 'agent.interaction') return;
      const kind = event.payload.kind as InteractionKind;
      if (event.agent && event.targetAgent && isAgentId(event.agent) && isAgentId(event.targetAgent) && INTERACTION_KINDS.includes(kind)) {
        ctrl.current?.interaction(event.agent, event.targetAgent, kind);
      }
    });
    return () => {
      cancelled = true;
      off();
      controller?.destroy();
      ctrl.current = null;
    };
  }, [live]);

  useEffect(() => {
    ctrl.current?.setModel(model);
  }, [model]);

  return (
    <section className="office" aria-label="Office">
      <div className="office-canvas" data-testid="office-canvas">
        {/* Phaser sizes its canvas to this inner stage (Scale.RESIZE), so the frame's border never counts. */}
        <div className="office-stage" ref={host} />
        {failed && <p className="error">The office scene failed to load. Refresh to try again.</p>}
      </div>
      <ul className="agent-strip">
        {AGENT_IDS.map((id) => {
          const a = model.agents[id];
          const s = model.status[id];
          return (
            <li key={id} style={{ borderColor: AGENT_THEME[id].accent }} className={a.state === 'blocked' ? 'blocked' : undefined}>
              <span className={`presence ${a.presence}`} title={a.presence} aria-label={a.presence} />
              <strong style={{ color: AGENT_THEME[id].accent }}>{AGENT_NAMES[id]}</strong>
              <span className="state">{stateText(a)}</span>
              {s?.detail && <span className="detail">{s.detail}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
