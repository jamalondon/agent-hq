import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { AGENT_IDS, AGENT_NAMES, CHAT_LIMITS, FILE_LIMITS, type AgentId, type ChatMessage, type FileMeta } from '@agent-hq/shared';
import { AGENT_THEME } from '../agents';
import { fileDownloadUrl, sendChat, uploadFile } from '../api';
import { describeEventType } from '../live/eventText';
import { topicOf, type Focus } from '../live/focus';
import { useConversation, type TranscriptItem } from '../live/useConversation';
import { useOfficeModel } from '../live/useHq';

interface Props {
  agent: AgentId;
  onAgent: (a: AgentId) => void;
  focus: Focus | null;
  onClearFocus: () => void;
}

interface PendingFile {
  key: number;
  file: File;
  progress: number;
  meta: FileMeta | null;
  error: string | null;
  abort: AbortController;
}

let nextKey = 1;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function statusText(m: ChatMessage): string | null {
  if (m.role !== 'owner') return null;
  if (m.status === 'pending') return 'Queued (Dell offline)';
  if (m.status === 'sent') return 'Sent';
  if (m.status === 'failed') return `Failed${m.error ? `: ${m.error}` : ''}`;
  return null;
}

function AgentPicker({ agent, onAgent, focus }: { agent: AgentId; onAgent: (a: AgentId) => void; focus: Focus | null }) {
  const model = useOfficeModel();
  return (
    <div className="agent-picker" role="radiogroup" aria-label="Talk to">
      {AGENT_IDS.map((id) => {
        const theme = AGENT_THEME[id];
        const active = id === agent;
        const suggested = focus?.agent === id;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={active}
            className={`agent-pill ${active ? 'active' : ''}`}
            style={{ borderColor: theme.accent, background: active ? theme.bg : 'transparent', color: active ? '#fff' : theme.accent }}
            onClick={() => onAgent(id)}
            title={suggested ? `${AGENT_NAMES[id]} is on this card` : undefined}
          >
            <span className={`presence ${model.agents[id].presence}`} aria-hidden />
            {AGENT_NAMES[id]}
            {suggested && <span className="pill-tag">card</span>}
          </button>
        );
      })}
    </div>
  );
}

function FocusBar({ focus, onClear }: { focus: Focus; onClear: () => void }) {
  return (
    <div className={`focus-bar ${focus.alert ? 'alert' : ''}`} role="note" aria-label="Focused card">
      <div className="focus-text">
        <span className="focus-label">{focus.alert ? describeEventType(focus.type) : 'Focused on'}</span>
        <strong>{focus.title ?? (focus.board === 'kingdom-brands' ? 'Kingdom Brands card' : 'Card')}</strong>
        <span className="muted">
          {' '}
          · {focus.taskId}
          {focus.board ? ` · ${focus.board}` : ''}
        </span>
        {focus.summary && <div className="focus-summary">{focus.summary}</div>}
      </div>
      <button type="button" className="icon-btn" onClick={onClear} aria-label="Stop focusing this card" title="Back to the full conversation">
        ×
      </button>
    </div>
  );
}

function Transcript({ items, agent, typing, loading, error, hasMore, onOlder }: {
  items: TranscriptItem[];
  agent: AgentId;
  typing: boolean;
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  onOlder: () => void;
}) {
  const box = useRef<HTMLOListElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, typing]);
  const theme = AGENT_THEME[agent];
  return (
    <ol
      className="transcript"
      ref={box}
      aria-label={`Conversation with ${AGENT_NAMES[agent]}`}
      aria-live="polite"
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {hasMore && (
        <li className="older">
          <button type="button" className="link" onClick={onOlder}>
            Load older
          </button>
        </li>
      )}
      {items.map((x) => {
        if (x.kind === 'file') {
          return (
            <li key={`f-${x.file.id}`} className="msg agent">
              <div className="bubble file-bubble" style={{ borderColor: theme.accent }}>
                <span className="who" style={{ color: theme.accent }}>
                  {AGENT_NAMES[agent]} sent a file
                </span>
                <a className="file-chip" href={fileDownloadUrl(x.file.id)} download={x.file.name}>
                  ⬇ {x.file.name} <span className="muted">({formatBytes(x.file.size)})</span>
                </a>
                {x.file.note && <div className="muted">{x.file.note}</div>}
              </div>
            </li>
          );
        }
        const m = x.message;
        const st = statusText(m);
        return (
          <li key={m.id} className={`msg ${m.role} ${m.status === 'failed' ? 'failed' : ''}`}>
            <div className="bubble" style={m.role === 'agent' ? { borderColor: theme.accent } : undefined}>
              <span className="who" style={m.role === 'agent' ? { color: theme.accent } : undefined}>
                {m.role === 'owner' ? 'You' : AGENT_NAMES[m.agent]}
                <time dateTime={m.createdAt}> · {clock(m.createdAt)}</time>
              </span>
              {m.text && <div className="text">{m.text}</div>}
              {m.attachments.length > 0 && (
                <div className="attachments">
                  {m.attachments.map((a) => (
                    <a key={a.id} className="file-chip" href={fileDownloadUrl(a.id)} download={a.name}>
                      📎 {a.name} <span className="muted">({formatBytes(a.size)})</span>
                    </a>
                  ))}
                </div>
              )}
              {st && <span className="msg-status">{st}</span>}
            </div>
          </li>
        );
      })}
      {typing && (
        <li className="msg agent typing" aria-label={`${AGENT_NAMES[agent]} is working on a reply`}>
          <div className="bubble" style={{ borderColor: theme.accent }}>
            <span className="dots" aria-hidden>
              <i />
              <i />
              <i />
            </span>
          </div>
        </li>
      )}
      {!loading && !error && items.length === 0 && <li className="muted empty">No messages yet. Say hi to {AGENT_NAMES[agent]}.</li>}
      {loading && items.length === 0 && <li className="muted empty">Loading…</li>}
      {error && (
        <li className="error" role="alert">
          {error}
        </li>
      )}
    </ol>
  );
}

/**
 * v1.1 chat dock under the office: who you are talking to, the transcript, and one composer
 * (text + attach button + drag-and-drop anywhere on the page). Clicking an activity item focuses
 * the dock on that card: messages carry the card as their topic and the transcript shows only it.
 */
export function ChatDock({ agent, onAgent, focus, onClearFocus }: Props) {
  const taskId = focus?.taskId ?? null;
  const convo = useConversation(agent, taskId);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [open, setOpen] = useState(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  // Clicking an activity item: open the transcript and put the cursor in the box.
  useEffect(() => {
    if (!focus) return;
    setOpen(true);
    input.current?.focus();
  }, [focus]);

  const addFiles = useCallback(
    (list: File[]) => {
      setSendError(null);
      for (const file of list) {
        const key = nextKey++;
        if (file.size > FILE_LIMITS.maxBytes) {
          setFiles((prev) => [...prev, { key, file, progress: 0, meta: null, error: 'Too large (100 MB max)', abort: new AbortController() }]);
          continue;
        }
        const abort = new AbortController();
        setFiles((prev) => [...prev, { key, file, progress: 0, meta: null, error: null, abort }]);
        const patch = (p: Partial<PendingFile>) => setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, ...p } : f)));
        uploadFile(file, { agent, signal: abort.signal, onProgress: (progress) => patch({ progress }) })
          .then((meta) => patch({ meta, progress: 1 }))
          .catch((err: unknown) => {
            if ((err as Error)?.name === 'AbortError') return;
            patch({ error: err instanceof Error ? err.message : 'Upload failed' });
          });
      }
      input.current?.focus();
    },
    [agent],
  );

  // Drag-and-drop anywhere on the page.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      addFiles(Array.from(e.dataTransfer?.files ?? []));
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [addFiles]);

  const uploading = files.some((f) => !f.meta && !f.error);
  const ready = files.filter((f) => f.meta);
  const canSend = !sending && !uploading && (text.trim().length > 0 || ready.length > 0);

  const removeFile = (key: number) => {
    setFiles((prev) => {
      prev.find((f) => f.key === key)?.abort.abort();
      return prev.filter((f) => f.key !== key);
    });
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSend) return;
    setSending(true);
    setSendError(null);
    try {
      const msg = await sendChat(agent, {
        text: text.trim(),
        topic: focus ? topicOf(focus) : null,
        fileIds: ready.map((f) => f.meta!.id),
      });
      convo.upsert(msg);
      setText('');
      setFiles((prev) => prev.filter((f) => !f.meta && f.error));
      setOpen(true);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Couldn’t send.');
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  const last = [...convo.items].reverse().find((x) => x.kind === 'message');
  const typing = last?.kind === 'message' && last.message.role === 'owner' && (last.message.status === 'sent' || last.message.status === 'delivered');

  const placeholder = focus
    ? `Message ${AGENT_NAMES[agent]} about ${focus.title ? `“${focus.title}”` : focus.taskId}…`
    : `Message ${AGENT_NAMES[agent]}…`;

  return (
    <section className={`chat-dock ${open ? 'open' : 'closed'}`} aria-label="Chat">
      <div className="dock-head">
        <AgentPicker agent={agent} onAgent={onAgent} focus={focus} />
        <button type="button" className="link dock-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide chat' : 'Show chat'}
        </button>
      </div>
      {focus && <FocusBar focus={focus} onClear={onClearFocus} />}
      {open && (
        <Transcript
          items={convo.items}
          agent={agent}
          typing={typing}
          loading={convo.loading}
          error={convo.error}
          hasMore={convo.hasMore}
          onOlder={convo.loadOlder}
        />
      )}
      <form className="composer" onSubmit={(e) => void submit(e)}>
        {files.length > 0 && (
          <ul className="pending-files" aria-label="Attachments">
            {files.map((f) => (
              <li key={f.key} className={f.error ? 'error' : f.meta ? 'done' : 'uploading'}>
                <span className="name">📎 {f.file.name}</span>
                <span className="muted">
                  {f.error ? f.error : f.meta ? formatBytes(f.file.size) : `${Math.round(f.progress * 100)}%`}
                </span>
                <button type="button" className="icon-btn" aria-label={`Remove ${f.file.name}`} onClick={() => removeFile(f.key)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="composer-row">
          <button type="button" className="icon-btn attach" aria-label="Attach files" title="Attach files (or drag them anywhere)" onClick={() => picker.current?.click()}>
            📎
          </button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            data-testid="file-input"
            onChange={(e) => {
              addFiles(Array.from(e.target.files ?? []));
              e.target.value = '';
            }}
          />
          <textarea
            ref={input}
            rows={1}
            value={text}
            maxLength={CHAT_LIMITS.ownerTextMaxChars}
            placeholder={placeholder}
            aria-label="Message"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
          />
          <button type="submit" className="primary send" disabled={!canSend}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </div>
        {sendError && (
          <p className="error" role="alert">
            {sendError}
          </p>
        )}
      </form>
      {dragging && (
        <div className="drop-overlay" aria-hidden>
          <div>Drop files to send to {AGENT_NAMES[agent]}</div>
        </div>
      )}
    </section>
  );
}
