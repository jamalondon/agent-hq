import Phaser from 'phaser';
import { AGENT_IDS, AGENT_NAMES, type AgentId, type InteractionKind, type OfficeAgent } from '@agent-hq/shared';
import { AGENT_THEME } from '../agents';
import { DESKS, MEETING, OFFICE_MAP, WANDER_POINTS, facingFor, planPath, targetFor, type Facing, type Point } from './layout';
import { fitZoom, surroundPlan, visibleWorld, type Band, type BandSide } from './viewport';

/** With an edge-repeat fill, the repeated tiles outside the map are dimmed a little so the real room still reads as the room. */
const SURROUND_TINT = 0xb4bcc8;

const WALK_SPEED = 150; // world px / second
const SPRITE_SCALE = 2;
const ART_BASE = `${import.meta.env.BASE_URL}game/`;

/** Top of the head (frames are 128 tall, art is 112 tall to the feet). Tag sits just above it so desks never hide it. */
const HEAD_Y = -48 * SPRITE_SCALE;
const TAG_Y = HEAD_Y - 18;
const ICON_Y = TAG_Y - 18;

const PRESENCE_COLOR = { online: 0x34d399, busy: 0xfbbf24, offline: 0x6b7280 } as const;

/** One agent on the floor: sprite + name tag + head icon + speech bubble. */
class Actor {
  readonly root: Phaser.GameObjects.Container;
  private readonly sprite: Phaser.GameObjects.Sprite;
  private readonly tag: Phaser.GameObjects.Container;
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
    const t = targetFor(initial);
    this.targetKey = t.key;
    this.root = scene.add.container(t.point.x, t.point.y);
    const animData = scene.cache.json.get(`agentData-${id}`);
    this.sprite = scene.add.sprite(0, 0, `agent-${id}`).setOrigin(animData?.origin?.x ?? 0.5, animData?.origin?.y ?? 0.979).setScale(SPRITE_SCALE);
    this.icon = scene.add
      .text(0, ICON_Y, '', { fontFamily: 'monospace', fontSize: '26px', fontStyle: 'bold', color: '#ffffff', stroke: '#000000', strokeThickness: 5 })
      .setOrigin(0.5, 1);

    const theme = AGENT_THEME[id];
    const label = scene.add.text(6, 0, AGENT_NAMES[id], { fontFamily: 'monospace', fontSize: '22px', fontStyle: 'bold', color: theme.accent }).setOrigin(0, 0.5);
    const w = label.width + 32;
    const bg = scene.add.rectangle(0, 0, w, 30, theme.tag, 0.92).setOrigin(0.5).setStrokeStyle(2, Phaser.Display.Color.HexStringToColor(theme.accent).color);
    this.dot = scene.add.circle(-w / 2 + 12, 0, 6, PRESENCE_COLOR[initial.presence]);
    label.setX(-w / 2 + 22);
    this.tag = scene.add.container(0, TAG_Y, [bg, this.dot, label]);

    this.root.add([this.sprite, this.tag, this.icon]);
    this.face(t.facing);
    this.applyPresence();
    this.applyPose();
  }

  get position(): Point {
    return { x: this.root.x, y: this.root.y };
  }

  /** Called every frame: y-sort and the walking bob. */
  tick(_delta: number): void {
    this.root.setDepth(this.root.y);
  }

  update(next: OfficeAgent): void {
    const prev = this.data;
    this.data = next;
    if (prev.presence !== next.presence) this.applyPresence();
    const t = targetFor(next);
    if (t.key !== this.targetKey || (this.wandering && prev.state !== next.state)) {
      this.targetKey = t.key;
      this.wandering = false;
      this.walkTo(t.point, t.facing);
    } else if (prev.state !== next.state) {
      this.applyPose();
    }
  }

  private face(f: Facing): void {
    const playAnim = (suffix: string) => {
      const animKey = `${this.id}_${suffix}`;
      if (this.sprite.anims.currentAnim?.key !== animKey) {
        this.sprite.play(animKey, true);
      }
    };
    if (this.walking) {
      if (f === 'left') playAnim('walk_left');
      else if (f === 'right') playAnim('walk_right');
      else if (f === 'back') playAnim('walk_up');
      else playAnim('walk_down');
    } else {
      if (this.data.state === 'working') playAnim('typing');
      else if (this.data.state === 'talking') playAnim('talking');
      else playAnim('idle');
    }
    this.sprite.setFlipX(false);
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
    this.sprite.setAngle(0).setScale(SPRITE_SCALE);
    this.icon.setText('').setY(ICON_Y).setColor('#ffffff');
    this.hideBubble();
  }

  /** The look for the current state while standing still. */
  private applyPose(): void {
    if (this.walking) return;
    this.clearPose();
    const t = targetFor(this.data);
    this.face(t.facing);
    const s = this.scene;
    switch (this.data.state) {
      case 'working': {
        this.poseTimers.push(s.time.addEvent({ delay: 650, loop: true, callback: () => this.floatGlyph() }));
        break;
      }
      case 'talking': {
        this.showBubble('…', 0);
        break;
      }
      case 'reviewing':
        this.icon.setText('🔍');
        this.poseTweens.push(s.tweens.add({ targets: this.icon, angle: { from: -12, to: 12 }, duration: 700, yoyo: true, repeat: -1 }));
        break;
      case 'blocked':
        this.icon.setText('!').setColor('#ff4d4f');
        this.poseTweens.push(s.tweens.add({ targets: this.icon, y: this.icon.y - 8, duration: 380, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' }));
        this.poseTweens.push(s.tweens.add({ targets: this.sprite, angle: { from: -2, to: 2 }, duration: 90, yoyo: true, repeat: 5, repeatDelay: 1600, loop: -1 }));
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
    const g = this.scene.add
      .text(this.root.x + Phaser.Math.Between(-22, 22), this.root.y - this.sprite.displayHeight * 0.55, Phaser.Utils.Array.GetRandom(glyphs), {
        fontFamily: 'monospace',
        fontSize: '14px',
        fontStyle: 'bold',
        color: AGENT_THEME[this.id].accent,
        stroke: '#000',
        strokeThickness: 3,
      })
      .setOrigin(0.5)
      .setDepth(this.root.y + 1);
    this.scene.tweens.add({ targets: g, y: g.y - 46, alpha: 0, duration: 1300, onComplete: () => g.destroy() });
  }

  /** Walk along an aisle path; the pose for the new state is applied on arrival. */
  walkTo(dest: Point, finalFacing: Facing, onArrive?: () => void): void {
    this.walkTween?.stop();
    this.clearPose();
    this.cancelWander();
    const path = planPath(this.position, dest);
    let from = this.position;
    const steps = path.map((p) => {
      const step = { x: p.x, y: p.y, from };
      from = p;
      return step;
    });
    if (steps.length === 0 || (Math.abs(dest.x - this.root.x) < 1 && Math.abs(dest.y - this.root.y) < 1)) {
      this.walking = false;
      this.face(finalFacing);
      onArrive ? onArrive() : this.applyPose();
      return;
    }
    this.walking = true;
    this.walkTween = this.scene.tweens.chain({
      targets: this.root,
      tweens: steps.map((s) => ({
        x: s.x,
        y: s.y,
        duration: Math.max(120, (Math.hypot(s.x - s.from.x, s.y - s.from.y) / WALK_SPEED) * 1000),
        ease: 'Linear',
        onStart: () => this.face(facingFor(s.x - s.from.x, s.y - s.from.y)),
      })),
      onComplete: () => {
        this.walking = false;
        this.walkTween = null;
        this.sprite.y = 0;
        this.face(finalFacing);
        if (onArrive) onArrive();
        else this.applyPose();
      },
    });
  }

  showBubble(text: string, ms: number): void {
    this.hideBubble();
    const label = this.scene.add.text(0, 0, text, { fontFamily: 'monospace', fontSize: '20px', fontStyle: 'bold', color: '#111' }).setOrigin(0.5);
    const w = Math.max(40, label.width + 18);
    const h = label.height + 10;
    const g = this.scene.add.graphics();
    g.fillStyle(0xffffff, 1).lineStyle(3, 0x111111, 1);
    g.fillRoundedRect(-w / 2, -h / 2, w, h, 8).strokeRoundedRect(-w / 2, -h / 2, w, h, 8);
    g.fillTriangle(-6, h / 2 - 1, 6, h / 2 - 1, -10, h / 2 + 10).lineBetween(-6, h / 2, -10, h / 2 + 10);
    const y = ICON_Y - h / 2 - 4;
    this.bubble = this.scene.add.container(16, y, [g, label]);
    this.root.add(this.bubble);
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
      const spot = Phaser.Utils.Array.GetRandom(WANDER_POINTS) as Point;
      this.wandering = true;
      this.walkTo(spot, 'front', () => {
        this.applyIdleAtSpot();
        this.wanderTimer = this.scene.time.delayedCall(Phaser.Math.Between(3000, 6000), () => {
          const home = targetFor(this.data);
          this.walkTo(home.point, home.facing, () => {
            this.wandering = false;
            this.applyPose();
          });
        });
      });
    });
  }

  private applyIdleAtSpot(): void {
    this.clearPose();
    this.face('front');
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
  private actors = new Map<AgentId, Actor>();
  private initData!: OfficeSceneData;
  private world: { width: number; height: number } = { width: OFFICE_MAP.width, height: OFFICE_MAP.height };
  private surround = new Map<BandSide, Phaser.GameObjects.TileSprite>();

  constructor() {
    super('office');
  }

  init(data: OfficeSceneData): void {
    this.initData = data;
  }

  preload(): void {
    this.load.image('office', `${ART_BASE}${OFFICE_MAP.image}`);
    for (const id of AGENT_IDS) {
      this.load.json(`agentData-${id}`, `${ART_BASE}sprites/${id}.json`);
      this.load.spritesheet(`agent-${id}`, `${ART_BASE}sprites/${id}.png`, { frameWidth: 32, frameHeight: 48 });
    }
  }

  create(): void {
    for (const id of AGENT_IDS) {
      const data = this.cache.json.get(`agentData-${id}`);
      if (data && data.animations) {
        for (const [anim, a] of Object.entries<any>(data.animations)) {
          this.anims.create({
            key: `${id}_${anim}`,
            frames: this.anims.generateFrameNumbers(`agent-${id}`, { start: a.start, end: a.end }),
            frameRate: a.frameRate,
            repeat: a.repeat
          });
        }
      }
    }
    // World size comes from the map image itself, so a wider/taller map just works.
    const src = this.textures.get('office').getSourceImage() as HTMLImageElement | HTMLCanvasElement;
    this.world = { width: src.width || OFFICE_MAP.width, height: src.height || OFFICE_MAP.height };
    this.add.image(0, 0, 'office').setOrigin(0, 0).setDepth(-10_000);
    // Desk fronts redrawn above seated agents.
    for (const id of AGENT_IDS) {
      const cover = DESKS[id].cover;
      if (!cover) continue;
      const [x, y, w, h] = cover;
      this.add.image(0, 0, 'office').setOrigin(0, 0).setCrop(x, y, w, h).setDepth(y + h);
    }
    for (const id of AGENT_IDS) this.actors.set(id, new Actor(this, id, this.initData.agents[id]));
    if (this.initData.debug) this.drawDebug();
    this.scale.on(Phaser.Scale.Events.RESIZE, this.fitView, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.scale.off(Phaser.Scale.Events.RESIZE, this.fitView, this));
    this.fitView();
    this.initData.onReady(this);
  }

  /**
   * Zoom so the whole map fits the canvas, centre it, and fill the leftover space by repeating the
   * map's edge tiles. Runs on every canvas resize (window resize, rotation, feed panel toggle);
   * actors and tweens are untouched, so nothing restarts.
   */
  fitView(): void {
    const { width: viewW, height: viewH } = this.scale.gameSize;
    if (viewW < 1 || viewH < 1) return; // tab hidden; refit when it is shown again
    const { width: worldW, height: worldH } = this.world;
    const cam = this.cameras.main;
    const zoom = fitZoom(viewW, viewH, worldW, worldH);
    cam.setSize(viewW, viewH).setZoom(zoom).centerOn(worldW / 2, worldH / 2);
    const plan = surroundPlan(OFFICE_MAP.fill, visibleWorld(viewW, viewH, worldW, worldH, zoom), worldW, worldH, OFFICE_MAP.tileSize);
    if (plan.background) cam.setBackgroundColor(plan.background);
    this.layoutSurround(plan.bands);
  }

  private layoutSurround(bands: Band[]): void {
    const tex = this.textures.get('office');
    const used = new Set<BandSide>();
    for (const b of bands) {
      used.add(b.side);
      const frame = `surround-${b.side}`;
      const s = b.source;
      // (Re)define the source frame each time: cheap, and stays right if the map size changes.
      if (tex.has(frame)) tex.remove(frame);
      tex.add(frame, 0, s.x, s.y, s.width, s.height);
      let band = this.surround.get(b.side);
      if (!band) {
        band = this.add.tileSprite(0, 0, b.rect.width, b.rect.height, 'office', frame).setOrigin(0, 0).setDepth(-20_000).setTint(SURROUND_TINT);
        this.surround.set(b.side, band);
      } else {
        band.setFrame(frame).setSize(b.rect.width, b.rect.height);
      }
      band.setPosition(b.rect.x, b.rect.y).setTilePosition(0, 0).setVisible(true);
    }
    for (const [side, band] of this.surround) if (!used.has(side)) band.setVisible(false);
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
        .text(a.position.x, a.position.y - 70, '📄', { fontSize: '26px' })
        .setOrigin(0.5)
        .setDepth(5000);
      this.tweens.add({
        targets: p,
        x: b.position.x,
        y: b.position.y - 70,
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

  private drawDebug(): void {
    const g = this.add.graphics().setDepth(9999);
    for (const id of AGENT_IDS) {
      const d = DESKS[id];
      g.fillStyle(0xff0000, 1).fillCircle(d.seat.x, d.seat.y, 5);
      g.fillStyle(0x00ff00, 1).fillCircle(d.aisle.x, d.aisle.y, 5);
      g.fillStyle(0x00aaff, 1).fillCircle(d.visitor.x, d.visitor.y, 5);
      if (d.cover) g.lineStyle(2, 0xffff00, 1).strokeRect(...d.cover);
    }
    for (const p of Object.values(MEETING.seats)) g.fillStyle(0xff00ff, 1).fillCircle(p.x, p.y, 5);
    for (const p of WANDER_POINTS) g.fillStyle(0xffffff, 1).fillCircle(p.x, p.y, 4);
  }

  destroyActors(): void {
    for (const a of this.actors.values()) a.destroy();
    this.actors.clear();
  }
}
