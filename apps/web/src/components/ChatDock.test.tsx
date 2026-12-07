import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChatMessage, FileMeta } from '@agent-hq/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Focus } from '../live/focus';
import { HqLive } from '../live/hqLive';
import { HqLiveContext } from '../live/useHq';
import { mockFetch } from '../test/fixtures';
import { ChatDock, formatBytes } from './ChatDock';

const { uploadFile } = vi.hoisted(() => ({ uploadFile: vi.fn() }));
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), uploadFile }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

let nextId = 100;
function msg(p: Partial<ChatMessage>): ChatMessage {
  return {
    id: nextId++,
    agent: 'rilo',
    role: 'owner',
    text: 'hi',
    status: 'sent',
    error: null,
    replyToId: null,
    topic: null,
    attachments: [],
    createdAt: new Date(Date.UTC(2026, 11, 7, 12, 0, nextId % 60)).toISOString(),
    ...p,
  };
}

const fileMeta: FileMeta = {
  id: '3f8d1a52-0000-4000-8000-000000000001',
  direction: 'in',
  agent: 'rilo',
  name: 'log.txt',
  size: 2048,
  mimeType: 'text/plain',
  sha256: 'ab'.repeat(32),
  note: null,
  createdAt: '2026-12-07T12:00:00.000Z',
  deliveredAt: null,
};

const focus: Focus = {
  taskId: 't_x1',
  board: 'personal',
  title: 'Deploy',
  agent: 'rilo',
  eventId: 1,
  type: 'blocked',
  summary: 'NEEDS JAMAL: approve',
  alert: true,
};

function setup(opts: { history?: ChatMessage[]; focus?: Focus | null } = {}) {
  const { fn, calls } = mockFetch({
    'GET /api/hq/chat/': () => ({ body: { messages: opts.history ?? [], hasMore: false } }),
    'GET /api/hq/files': () => ({ body: { files: [] } }),
    'POST /api/hq/chat/rilo/messages': ({ body }) => {
      const b = body as { text: string; topic: ChatMessage['topic']; fileIds: string[] };
      return {
        status: 201,
        body: msg({ text: b.text, topic: b.topic, attachments: b.fileIds.map((id) => ({ id, name: 'log.txt', size: 2048 })) }),
      };
    },
  });
  vi.stubGlobal('fetch', vi.fn(fn));
  const live = new HqLive({ createSocket: () => ({}) as WebSocket });
  render(
    <HqLiveContext.Provider value={live}>
      <ChatDock agent="rilo" onAgent={vi.fn()} focus={opts.focus ?? null} onClearFocus={vi.fn()} />
    </HqLiveContext.Provider>,
  );
  return { live, calls };
}

describe('ChatDock', () => {
  it('loads the conversation and sends with Enter; live replies appear', async () => {
    const { live, calls } = setup({ history: [msg({ role: 'agent', text: 'Morning!', status: 'delivered' })] });
    expect(await screen.findByText('Morning!')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Ship it{Enter}');
    const sent = await screen.findByText('Ship it');
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ text: 'Ship it', topic: null, fileIds: [] });
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('');
    // Waiting on the agent: typing dots.
    expect(screen.getByLabelText('Rilo is working on a reply')).toBeInTheDocument();
    const reply = msg({ role: 'agent', text: 'Shipped.', status: 'delivered' });
    act(() => live.handle({ type: 'chat.message', message: reply }));
    expect(screen.getByText('Shipped.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Rilo is working on a reply')).toBeNull();
    expect(sent).toBeInTheDocument();
  });

  it('focused on a card: loads only that card, sends the topic, ignores other-topic live messages', async () => {
    const { live, calls } = setup({ focus });
    await waitFor(() => expect(calls.some((c) => c.url.includes('taskId=t_x1'))).toBe(true));
    expect(screen.getByRole('note', { name: 'Focused card' })).toHaveTextContent('Blocked');
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Approved{Enter}');
    await screen.findByText('Approved');
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ topic: { taskId: 't_x1', board: 'personal', title: 'Deploy' } });
    act(() => live.handle({ type: 'chat.message', message: msg({ role: 'agent', text: 'other card', topic: { taskId: 't_zz', board: null, title: null } }) }));
    act(() => live.handle({ type: 'chat.message', message: msg({ role: 'agent', text: 'this card', topic: { taskId: 't_x1', board: 'personal', title: 'Deploy' } }) }));
    expect(screen.queryByText('other card')).toBeNull();
    expect(screen.getByText('this card')).toBeInTheDocument();
  });

  it('attaches files (picker), blocks send until uploaded, then sends file ids', async () => {
    let finish!: (m: FileMeta) => void;
    uploadFile.mockImplementation((_f: File, o: { onProgress?: (n: number) => void }) => {
      o.onProgress?.(0.5);
      return new Promise<FileMeta>((r) => (finish = r));
    });
    const { calls } = setup();
    const user = userEvent.setup();
    await user.upload(screen.getByTestId('file-input'), new File(['x'.repeat(2048)], 'log.txt', { type: 'text/plain' }));
    const chips = screen.getByRole('list', { name: 'Attachments' });
    expect(within(chips).getByText('50%')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await act(async () => finish(fileMeta));
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ text: '', topic: null, fileIds: [fileMeta.id] });
    expect(await screen.findByRole('link', { name: /log\.txt/ })).toHaveAttribute('href', `/api/hq/files/${fileMeta.id}/download`);
    expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull();
  });

  it('drag-and-drop anywhere uploads to the selected agent; failed uploads show and can be removed', async () => {
    uploadFile.mockRejectedValue(new Error('File is too large (100 MB max)'));
    setup();
    const file = new File(['a'], 'big.bin');
    const dt = { types: ['Files'], files: [file] };
    act(() => {
      const e = new Event('dragenter', { cancelable: true }) as Event & { dataTransfer: unknown };
      e.dataTransfer = dt;
      window.dispatchEvent(e);
    });
    expect(screen.getByText('Drop files to send to Rilo')).toBeInTheDocument();
    await act(async () => {
      const e = new Event('drop', { cancelable: true }) as Event & { dataTransfer: unknown };
      e.dataTransfer = dt;
      window.dispatchEvent(e);
    });
    expect(uploadFile).toHaveBeenCalledWith(file, expect.objectContaining({ agent: 'rilo' }));
    expect(screen.queryByText('Drop files to send to Rilo')).toBeNull();
    expect(await screen.findByText('File is too large (100 MB max)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Remove big.bin' }));
    expect(screen.queryByText('big.bin', { exact: false })).toBeNull();
  });

  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});
