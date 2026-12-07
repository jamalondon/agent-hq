import Phaser from 'phaser';
import { AGENT_IDS, AGENT_NAMES, type AgentId, type InteractionKind, type OfficeAgent } from '@agent-hq/shared';
import { AGENT_THEME } from '../agents';
import { LAYOUTS, facingFor, layoutFor, planPath, targetFor, type Facing, type OfficeLayout, type Point } from './layout';
import { fitZoom, orientationOf, surroundPlan, uiScaleFor, visibleWorld, type Orientation } from './viewport';

const ART_BASE = `${import.meta.env.BASE_URL}game/`;

/** Sprite frames are 32x32 and drawn 1:1 in world px (16 px tiles); the camera zoom does the scaling. */
const FRAME = 32;
const WALK_SPEED = 56; // world px / second (3.5 tiles)

/** Fallbacks for the sheet JSON (tools/art/sprites32/sprites.py writes the real values). */
const DEFAULT_ORIGIN = { x: 0.5, y: 31 / 32 };
const DEFAULT_HEAD_TOP_ROW = 2;

/**
 * Name tag, status icon and speech bubble live in one `ui` container above the head. It is scaled
 * by 1/zoom so text stays the same size on screen at every zoom; offsets inside it are screen px.
 */
const TAG_Y = -12;
const ICON_Y = -30;

const PRESENCE_COLOR = { online: 0x34d399, busy: 0xfbbf24, offline: 0x6b7280 } as const;
const TEXT_RES = 2;

interface SheetMeta {
  origin?: { x: number; y: number };
  footRow?: number;
  headTopRow?: number;
  animations?: Record<string, { start: number; end: number; frameRate: number; repeat: number }>;
}

/** One agent on the floor: sprite + name tag + head icon + speech bubble. */
class Actor {
  readonly root: Phaser.GameObjects.Container;
  private readonly sprite: Phaser.GameObjects.Sprite;
  private readonly ui: Phaser.GameObjects.Container;
  private readonly dot: Phaser.GameObjects.Arc;
  private readonly icon: Phaser.GameObjects.Text;
  private bubble: Phaser.GameObjects.Container | null = null;
  private data: OfficeAgent;
  private targetKey = '';
  private walking = false;
  private walkTween: Phaser.Tweens.TweenChain | null = null;
  private poseTimers: Phaser.Time.TimerEvent[] = [];
  private poseTweens: Phaser.Tweens.Tween[] = [];
  private wanderTimer: Phaser.Time.TimerEvent | null = null;
  private wandering = false;

  constructor(
    private readonly scene: OfficeScene,
    readonly id: AgentId,
    initial: OfficeAgent,
  ) {
    this.data = initial;
    const t = targetFor(scene.layout, initial);
    this.targetKey = t.key;
    this.root = scene.add.container(t.point.x, t.point.y);
    const meta = (scene.cache.json.get(`agentData-${id}`) ?? {}) as SheetMeta;
    const origin = meta.origin ?? DEFAULT_ORIGIN;
    this.sprite = scene.add.sprite(0, 0, `agent-${id}`).setOrigin(origin.x, origin.y);
    // World y of the top of the head relative to the feet.
    const headY = -(origin.y * FRAME - (meta.headTopRow ?? DEFAULT_HEAD_TOP_ROW));

    const theme = AGENT_THEME[id];
    const label = scene.add
      .text(0, 0, AGENT_NAMES[id], { fontFamily: 'monospace', fontSize: '12px', fontStyle: 'bold', color: theme.accent })
      .setResolution(TEXT_RES)
      .setOrigin(0, 0.5);
    const w = label.width + 24;
    const bg = scene.add.rectangle(0, 0, w, 18, theme.tag, 0.92).setOrigin(0.5).setStrokeStyle(1, Phaser.Display.Color.HexStringToColor(theme.accent).color);
    this.dot = scene.add.circle(-w / 2 + 8, 0, 4, PRESENCE_COLOR[initial.presence]);
    label.setX(-w / 2 + 15);
    const tag = scene.add.container(0, TAG_Y, [bg, this.dot, label]);
    this.icon = scene.add
      .text(0, ICON_Y, '', { fontFamily: 'monospace', fontSize: '16px', fontStyle: 'bold', color: '#ffffff', stroke: '#000000', strokeThickness: 3 })
      .setResolution(TEXT_RES)
      .setOrigin(0.5, 1);
    this.ui = scene.add.container(0, headY - 1, [tag, this.icon]).setScale(scene.uiScale);

    this.root.add([this.sprite, this.ui]);
    this.face(t.facing);
    this.applyPresence();
    this.applyPose();
  }

  get position(): Point {
    return { x: this.root.x, y: this.root.y };
  }

  /** Called every frame: y-sort. */
  tick(_delta: number): void {
    this.root.setDepth(this.root.y);
  }

  setUiScale(s: number): void {
    this.ui.setScale(s);
  }

  update(next: OfficeAgent): void {
    const prev = this.data;
    this.data = next;
    if (prev.presence !== next.presence) this.applyPresence();
    const t = targetFor(this.scene.layout, next);
    if (t.key !== this.targetKey || (this.wandering && prev.state !== next.state)) {
      this.targetKey = t.key;
      this.wandering = false;
      this.walkTo(t.point, t.facing);
    } else if (prev.state !== next.state) {
      this.applyPose();
    }
  }

  /** The map changed under us (orientation flip): jump straight to the same spot on the new map. */
  relayout(): void {
    this.walkTween?.stop();
    this.walkTween = null;
    this.walking = false;
    this.wandering = false;
    this.cancelWander();
    const t = targetFor(this.scene.layout, this.data);
    this.targetKey = t.key;
    this.root.setPosition(t.point.x, t.point.y);
    this.applyPose();
  }

  private face(f: Facing): void {
    const play = (anim: string): void => {
      const key = `${this.id}_${anim}`;
      if (this.sprite.anims.currentAnim?.key !== key) this.sprite.play(key, true);
    };
    if (this.walking) {
      if (f === 'left') play('walk_left');
      else if (f === 'right') play('walk_right');
      else if (f === 'back') play('walk_up');
      else play('walk_down');
    } else if (this.data.state === 'working' && this.targetKey === 'desk') play('type');
    else if (this.data.state === 'talking') play('talk');
    else play('idle');
  }

  private applyPresence(): void {
    const p = this.data.presence;
    this.dot.setFillStyle(PRESENCE_COLOR[p]);
    this.root.setAlpha(p === 'offline' ? 0.45 : 1);
    this.scheduleWander();
  }

  private clearPose(): void {
    for (const t of this.poseTimers) t.remove(false);
    for (const t of this.poseTweens) t.stop();
    this.poseTimers = [];
    this.poseTweens = [];
    this.sprite.setAngle(0);
    this.icon.setText('').setY(ICON_Y).setAngle(0).setColor('#ffffff');
    this.hideBubble();
  }

  /** The look for the current state while standing still. */
  private applyPose(): void {
    if (this.walking) return;
    this.clearPose();
    this.face(targetFor(this.scene.layout, this.data).facing);
    const s = this.scene;
    switch (this.data.state) {
      case 'working':
        this.poseTimers.push(s.time.addEvent({ delay: 650, loop: true, callback: () => this.floatGlyph() }));
        break;
      case 'talking':
        this.showBubble('…', 0);
        break;
      case 'reviewing':
        this.icon.setText('🔍');
        this.poseTweens.push(s.tweens.add({ targets: this.icon, angle: { from: -12, to: 12 }, duration: 700, yoyo: true, repeat: -1 }));
        break;
      case 'blocked':
        this.icon.setText('!').setColor('#ff4d4f');
        this.poseTweens.push(s.tweens.add({ targets: this.icon, y: ICON_Y - 6, duration: 380, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' }));
        this.poseTweens.push(s.tweens.add({ targets: this.sprite, angle: { from: -3, to: 3 }, duration: 90, yoyo: true, repeat: 5, repeatDelay: 1600, loop: -1 }));
        break;
      case 'walking':
      case 'idle':
      default:
        break;
    }
    this.scheduleWander();
  }

  private floatGlyph(): void {
    const glyphs = ['</>', '{ }', '01', ';', '#', '=>'];
    const k = this.scene.uiScale;
    const g = this.scene.add
      .text(this.root.x + Phaser.Math.Between(-10, 10), this.root.y - 22, Phaser.Utils.Array.GetRandom(glyphs), {
        fontFamily: 'monospace',
        fontSize: '11px',
        fontStyle: 'bold',
        color: AGENT_THEME[this.id].accent,
        stroke: '#000',
        strokeThickness: 3,
      })
      .setResolution(TEXT_RES)
      .setScale(k)
      .setOrigin(0.5)
      .setDepth(this.root.y + 1);
    this.scene.tweens.add({ targets: g, y: g.y - 18, alpha: 0, duration: 1300, onComplete: () => g.destroy() });
  }

  /** Walk along a tile path; the pose for the new state is applied on arrival. */
  walkTo(dest: Point, finalFacing: Facing, onArrive?: () => void): void {
    this.walkTween?.stop();
    this.clearPose();
    this.cancelWander();
    const path = planPath(this.scene.layout, this.position, dest);
    let from = this.position;
    const steps = path.map((p) => {
      const step = { x: p.x, y: p.y, from };
      from = p;
      return step;
    });
    if (steps.length === 0 || (Math.abs(dest.x - this.root.x) < 1 && Math.abs(dest.y - this.root.y) < 1)) {
      this.walking = false;
      this.face(finalFacing);
      if (onArrive) onArrive();
      else this.applyPose();
      return;
    }
    this.walking = true;
    this.walkTween = this.scene.tweens.chain({
      targets: this.root,
      tweens: steps.map((s) => ({
        x: s.x,
        y: s.y,
        duration: Math.max(60, (Math.hypot(s.x - s.from.x, s.y - s.from.y) / WALK_SPEED) * 1000),
        ease: 'Linear',
        onStart: () => this.face(facingFor(s.x - s.from.x, s.y - s.from.y)),
      })),
      onComplete: () => {
        this.walking = false;
        this.walkTween = null;
        this.face(finalFacing);
        if (onArrive) onArrive();
        else this.applyPose();
      },
    });
  }

  showBubble(text: string, ms: number): void {
    this.hideBubble();
    const label = this.scene.add
      .text(0, 0, text, { fontFamily: 'monospace', fontSize: '14px', fontStyle: 'bold', color: '#111' })
      .setResolution(TEXT_RES)
      .setOrigin(0.5);
    const w = Math.max(28, label.width + 14);
    const h = label.height + 8;
    const g = this.scene.add.graphics();
    g.fillStyle(0xffffff, 1).lineStyle(2, 0x111111, 1);
    g.fillRoundedRect(-w / 2, -h / 2, w, h, 6).strokeRoundedRect(-w / 2, -h / 2, w, h, 6);
    g.fillTriangle(-5, h / 2 - 1, 5, h / 2 - 1, -8, h / 2 + 8).lineBetween(-5, h / 2, -8, h / 2 + 8);
    this.bubble = this.scene.add.container(14, ICON_Y - h / 2 - 6, [g, label]);
    this.ui.add(this.bubble);
    if (ms > 0) {
      const b = this.bubble;
      this.scene.time.delayedCall(ms, () => {
        if (this.bubble === b) this.hideBubble();
      });
    }
  }

  private hideBubble(): void {
    this.bubble?.destroy();
    this.bubble = null;
  }

  // ---- idle strolls (pure UI flavour; never shown as real activity) ----

  private cancelWander(): void {
    this.wanderTimer?.remove(false);
    this.wanderTimer = null;
  }

  private scheduleWander(): void {
    this.cancelWander();
    if (this.data.state !== 'idle' || this.data.presence === 'offline' || this.walking) return;
    this.wanderTimer = this.scene.time.delayedCall(Phaser.Math.Between(14_000, 30_000), () => {
      if (this.data.state !== 'idle' || this.walking) return;
      const spot = Phaser.Utils.Array.GetRandom(this.scene.layout.wander) as Point;
      this.wandering = true;
      this.walkTo(spot, 'front', () => {
        this.clearPose();
        this.face('front');
        this.wanderTimer = this.scene.time.delayedCall(Phaser.Math.Between(3000, 6000), () => {
          const home = targetFor(this.scene.layout, this.data);
          this.walkTo(home.point, home.facing, () => {
            this.wandering = false;
            this.applyPose();
          });
        });
      });
    });
  }

  destroy(): void {
    this.cancelWander();
    this.clearPose();
    this.walkTween?.stop();
    this.root.destroy();
  }
}

export interface OfficeSceneData {
  agents: Record<AgentId, OfficeAgent>;
  debug?: boolean;
  onReady: (scene: OfficeScene) => void;
}

export class OfficeScene extends Phaser.Scene {
  /** The map in use; picked from the canvas orientation in `fitView`. */
  layout: OfficeLayout = LAYOUTS.landscape;
  /** Scale for screen-sized UI (tags, icons, bubbles) inside the zoomed world: 1 / camera zoom. */
  uiScale = 1;
  private actors = new Map<AgentId, Actor>();
  private initData!: OfficeSceneData;
  private mapObjects: Phaser.GameObjects.GameObject[] = [];

  constructor() {
    super('office');
  }

  init(data: OfficeSceneData): void {
    this.initData = data;
  }

  preload(): void {
    for (const l of Object.values(LAYOUTS)) this.load.image(l.map.key, `${ART_BASE}${l.map.image}`);
    for (const id of AGENT_IDS) {
      this.load.json(`agentData-${id}`, `${ART_BASE}sprites/${id}.json`);
      this.load.spritesheet(`agent-${id}`, `${ART_BASE}sprites/${id}.png`, { frameWidth: FRAME, frameHeight: FRAME });
    }
  }

  create(): void {
    for (const id of AGENT_IDS) {
      const meta = this.cache.json.get(`agentData-${id}`) as SheetMeta | undefined;
      for (const [anim, a] of Object.entries(meta?.animations ?? {})) {
        this.anims.create({
          key: `${id}_${anim}`,
          frames: this.anims.generateFrameNumbers(`agent-${id}`, { start: a.start, end: a.end }),
          frameRate: a.frameRate,
          repeat: a.repeat,
        });
      }
    }
    const { width, height } = this.scale.gameSize;
    this.layout = layoutFor(orientationOf(width, height));
    this.uiScale = uiScaleFor(fitZoom(width, height, this.layout.world.width, this.layout.world.height));
    this.drawMap();
    for (const id of AGENT_IDS) this.actors.set(id, new Actor(this, id, this.initData.agents[id]));
    this.scale.on(Phaser.Scale.Events.RESIZE, this.fitView, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.scale.off(Phaser.Scale.Events.RESIZE, this.fitView, this));
    this.fitView();
    this.initData.onReady(this);
  }

  /** Map image, desk fronts redrawn above seated agents, and the debug overlay. */
  private drawMap(): void {
    for (const o of this.mapObjects) o.destroy();
    this.mapObjects = [];
    const key = this.layout.map.key;
    this.mapObjects.push(this.add.image(0, 0, key).setOrigin(0, 0).setDepth(-10_000));
    for (const id of AGENT_IDS) {
      const cover = this.layout.desks[id].cover;
      if (!cover) continue;
      const [x, y, w, h] = cover;
      this.mapObjects.push(this.add.image(0, 0, key).setOrigin(0, 0).setCrop(x, y, w, h).setDepth(y + h));
    }
    if (this.initData.debug) this.mapObjects.push(this.drawDebug());
  }

  /** Swap to the other map (screen rotated / panel resized past square); agents jump to their spots. */
  private useOrientation(o: Orientation): void {
    if (o === this.layout.orientation) return;
    this.layout = layoutFor(o);
    this.drawMap();
    for (const a of this.actors.values()) a.relayout();
  }

  /**
   * Pick the map for the canvas shape, zoom so it fits, and centre it. Runs on every canvas resize
   * (window resize, rotation, feed panel toggle); actors keep animating.
   */
  fitView(): void {
    const { width: viewW, height: viewH } = this.scale.gameSize;
    if (viewW < 1 || viewH < 1) return; // tab hidden; refit when it is shown again
    this.useOrientation(orientationOf(viewW, viewH));
    const { width: worldW, height: worldH } = this.layout.world;
    const cam = this.cameras.main;
    const zoom = fitZoom(viewW, viewH, worldW, worldH);
    cam.setSize(viewW, viewH).setZoom(zoom).centerOn(worldW / 2, worldH / 2);
    cam.setRoundPixels(true);
    const plan = surroundPlan(this.layout.map.fill, visibleWorld(viewW, viewH, worldW, worldH, zoom), worldW, worldH, this.layout.map.tileSize);
    if (plan.background) cam.setBackgroundColor(plan.background);
    this.uiScale = uiScaleFor(zoom);
    for (const a of this.actors.values()) a.setUiScale(this.uiScale);
  }

  override update(_time: number, delta: number): void {
    for (const a of this.actors.values()) a.tick(delta);
  }

  setAgents(agents: Record<AgentId, OfficeAgent>): void {
    for (const id of AGENT_IDS) this.actors.get(id)?.update(agents[id]);
  }

  /** One-shot animation between two agents (a real `agent.interaction` event). */
  playInteraction(from: AgentId, to: AgentId, kind: InteractionKind): void {
    const a = this.actors.get(from);
    const b = this.actors.get(to);
    if (!a || !b || from === to) return;
    const icon = kind === 'handoff' ? '📄' : kind === 'review' ? '🔍' : '💬';
    a.showBubble(icon, 2600);
    if (kind === 'handoff') {
      const p = this.add
        .text(a.position.x, a.position.y - 36, '📄', { fontSize: '18px' })
        .setResolution(TEXT_RES)
        .setScale(this.uiScale)
        .setOrigin(0.5)
        .setDepth(5000);
      this.tweens.add({
        targets: p,
        x: b.position.x,
        y: b.position.y - 36,
        duration: 900,
        ease: 'Quad.easeInOut',
        onComplete: () => {
          p.destroy();
          b.showBubble('👍', 1600);
        },
      });
    } else {
      this.time.delayedCall(900, () => b.showBubble(kind === 'review' ? '✔' : '💬', 1800));
    }
  }

  private drawDebug(): Phaser.GameObjects.Graphics {
    const l = this.layout;
    const g = this.add.graphics().setDepth(9999);
    const t = l.map.tileSize;
    l.walkable.forEach((row, r) => row.forEach((v, c) => v === 1 && g.fillStyle(0x00ff00, 0.15).fillRect(c * t, r * t, t, t)));
    for (const id of AGENT_IDS) {
      const d = l.desks[id];
      g.fillStyle(0xff0000, 1).fillCircle(d.seat.x, d.seat.y, 2);
      g.fillStyle(0x00ff00, 1).fillCircle(d.aisle.x, d.aisle.y, 2);
      for (const v of d.visitorSlots) g.fillStyle(0x00aaff, 1).fillCircle(v.x, v.y, 2);
      if (d.cover) g.lineStyle(1, 0xffff00, 1).strokeRect(...d.cover);
    }
    for (const p of Object.values(l.meeting.seats)) g.fillStyle(0xff00ff, 1).fillCircle(p.x, p.y, 2);
    g.fillStyle(0xffa500, 1).fillCircle(l.review.x, l.review.y, 2);
    for (const p of l.wander) g.fillStyle(0xffffff, 1).fillCircle(p.x, p.y, 1.5);
    return g;
  }

  destroyActors(): void {
    for (const a of this.actors.values()) a.destroy();
    this.actors.clear();
  }
}
