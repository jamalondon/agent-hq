import { AGENT_IDS, AGENT_NAMES, type AgentId } from '@agent-hq/shared';

export { AGENT_IDS, AGENT_NAMES };
export type { AgentId };

/** Each agent's look. `accent` is used for text/borders on the dark UI, `bg` for tab fills. */
export interface AgentTheme {
  bg: string;
  accent: string;
  /** Hilo uses the four Google colours; others repeat their accent. */
  stripe: [string, string, string, string];
  /** Phaser tint-friendly number for the name tag. */
  tag: number;
}

export const AGENT_THEME: Record<AgentId, AgentTheme> = {
  milo: { bg: '#14213d', accent: '#e9b949', stripe: ['#14213d', '#e9b949', '#14213d', '#e9b949'], tag: 0x14213d },
  shilo: { bg: '#1f4d2b', accent: '#6fcf7f', stripe: ['#1f4d2b', '#6fcf7f', '#1f4d2b', '#6fcf7f'], tag: 0x1f4d2b },
  rilo: { bg: '#2b2b2e', accent: '#f28c28', stripe: ['#2b2b2e', '#f28c28', '#2b2b2e', '#f28c28'], tag: 0x2b2b2e },
  hilo: { bg: '#1a73e8', accent: '#8ab4f8', stripe: ['#4285f4', '#ea4335', '#fbbc05', '#34a853'], tag: 0x1a73e8 },
  lilo: { bg: '#3b1f6e', accent: '#2dd4bf', stripe: ['#8b5cf6', '#14b8a6', '#8b5cf6', '#14b8a6'], tag: 0x3b1f6e },
};
