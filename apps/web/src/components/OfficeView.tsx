import { useEffect, useRef, useState } from 'react';
import { INTERACTION_KINDS, isAgentId, type InteractionKind } from '@agent-hq/shared';
import type { OfficeController } from '../office/game';
import { useLive, useOfficeModel } from '../live/useHq';

/** The live pixel office (Phaser, lazy-loaded). Agents' name tags and bubbles live in the scene. */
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
        {/* Phaser sizes its canvas to this inner stage (see office/game.ts), so the frame's border never counts. */}
        <div className="office-stage" ref={host} />
        {failed && <p className="error">The office scene failed to load. Refresh to try again.</p>}
      </div>
    </section>
  );
}
