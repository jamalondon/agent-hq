#!/usr/bin/env node
// Dev-only fake Dell bridge: connects to a LOCAL hub's /bridge and plays a looping office story
// (agents start work, walk over, hand off, review, get blocked) so the web office has real
// hub events to animate. Never point this at production.
//
//   BRIDGE_TOKEN=<same 32+ char token the local hub uses> npm run fake-bridge -w @agent-hq/web
//   HUB_URL defaults to http://localhost:3000
import WebSocket from 'ws';

const HUB = process.env.HUB_URL ?? 'http://localhost:3000';
const TOKEN = process.env.BRIDGE_TOKEN;
const STEP_MS = Number(process.env.STEP_MS ?? 4000);

if (!TOKEN) {
  console.error('Set BRIDGE_TOKEN (the same value the local hub was started with).');
  process.exit(1);
}
const host = new URL(HUB).hostname;
if (!['localhost', '127.0.0.1', '::1'].includes(host) && process.env.ALLOW_REMOTE !== '1') {
  console.error(`Refusing to run against ${HUB}: the fake bridge is for a local hub only.`);
  process.exit(1);
}

const state = (agent, s, at = 'desk', withAgent) => ({ type: 'event', event: { type: 'agent.state', agent, state: s, at, ...(withAgent ? { withAgent } : {}) } });
const interact = (from, to, kind) => ({ type: 'event', event: { type: 'agent.interaction', from, to, kind } });
const task = (type, agent, title, extra = {}) => ({ type: 'event', event: { type, agent, board: 'personal', taskId: 't_demo', title, ...extra } });
const status = (agent, presence, detail) => ({ type: 'agent.status', agent, presence, detail: detail ?? null });

/** Each step is a list of messages sent together, STEP_MS apart. */
const STORY = [
  ['milo', 'shilo', 'rilo', 'hilo'].map((a) => status(a, 'online')),
  [task('task.created', 'shilo', 'Agent HQ web dashboard'), state('milo', 'walking', 'other-agent', 'shilo')],
  [interact('milo', 'shilo', 'handoff'), task('handoff', 'milo', 'Agent HQ web dashboard', { targetAgent: 'shilo' }), state('milo', 'talking', 'other-agent', 'shilo'), state('shilo', 'talking')],
  [state('milo', 'walking', 'desk'), task('started', 'shilo', 'Agent HQ web dashboard'), state('shilo', 'working'), status('shilo', 'busy', 'Building the office scene')],
  [state('hilo', 'working'), status('hilo', 'busy', 'Drawing sprite sheets'), state('milo', 'idle')],
  [state('rilo', 'walking', 'meeting'), state('hilo', 'walking', 'meeting')],
  [state('rilo', 'talking', 'meeting'), state('hilo', 'talking', 'meeting'), interact('rilo', 'hilo', 'chat')],
  [state('hilo', 'blocked', 'desk'), task('blocked', 'hilo', 'Final sprite sheets', { summary: 'Waiting on Vertex quota' }), state('rilo', 'idle', 'desk')],
  [task('needs_approval', 'milo', 'Deploy hq to Railway'), state('milo', 'blocked')],
  [state('shilo', 'walking', 'other-agent', 'rilo'), task('handoff', 'shilo', 'Agent HQ web dashboard', { targetAgent: 'rilo' })],
  [interact('shilo', 'rilo', 'review'), state('shilo', 'talking', 'other-agent', 'rilo'), state('rilo', 'reviewing')],
  [state('shilo', 'walking', 'desk'), task('fallback_used', 'rilo', null, { payload: { pool: 'it-anthropic', model: 'claude', costUsd: 0.42 } })],
  [state('shilo', 'idle'), status('shilo', 'online'), task('done', 'rilo', 'Agent HQ web dashboard'), state('rilo', 'idle')],
  [state('hilo', 'idle'), status('hilo', 'online'), state('milo', 'idle')],
];

let step = 0;
let ws;
let beat;
let story;

function connect() {
  const url = HUB.replace(/^http/, 'ws') + '/bridge';
  ws = new WebSocket(url, { headers: { Authorization: `Bearer ${TOKEN}` } });
  ws.on('open', () => {
    console.warn(`fake-bridge: connected to ${url}`);
    ws.send(JSON.stringify({ type: 'hello', version: 'fake-bridge/0.1' }));
    beat = setInterval(() => ws.send(JSON.stringify({ type: 'heartbeat', ts: new Date().toISOString() })), 15_000);
    story = setInterval(() => {
      const msgs = STORY[step % STORY.length];
      for (const m of msgs) ws.send(JSON.stringify(m));
      console.warn(`fake-bridge: step ${step % STORY.length} (${msgs.length} msgs)`);
      step++;
    }, STEP_MS);
  });
  ws.on('message', (data) => {
    const msg = JSON.parse(String(data));
    if (msg.type === 'error') console.error('fake-bridge: hub error', msg);
    if (msg.type === 'chat.deliver') {
      ws.send(JSON.stringify({ type: 'chat.ack', messageId: msg.message.id }));
      ws.send(JSON.stringify({ type: 'chat.reply', agent: msg.message.agent, text: `(fake bridge) got: ${msg.message.text}`, replyToId: msg.message.id }));
    }
  });
  ws.on('close', (code) => {
    clearInterval(beat);
    clearInterval(story);
    console.warn(`fake-bridge: closed (${code}); retrying in 3s`);
    setTimeout(connect, 3000);
  });
  ws.on('error', (err) => console.error('fake-bridge:', err.message));
}

connect();
