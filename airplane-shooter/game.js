(() => {
  'use strict';

  // =============================
  // 配置常量（集中定义便于调参）
  // =============================
  const CONFIG = {
    DEV: false, // 开发日志开关
    DPR_MAX: 2.5, // 限制最大 DPR，避免超高像素设备过重
    BG_STARS: 140, // 背景星星数量（按层平均分配）
    BG_LAYERS: 3, // 背景层数

    PLAYER: {
      SPEED: 320, // px/s（逻辑像素，随后按 DPR 放大）
      BASE_FIRE_RATE: 7.5, // 每秒发射次数
      BULLET_SPEED: 620,
      BULLET_SIZE: { w: 4, h: 14 },
      INVULN_AFTER_HIT: 1.2, // 受击无敌（秒）
      LIVES: 3,
      HITBOX: { w: 30, h: 36 },
      SHIELD_STROKE: 3,
    },

    BULLETS_POOL: 320, // 玩家子弹池大小

    ENEMY: {
      BASE_INTERVAL: 1.25, // 初始生成间隔（秒）
      MIN_INTERVAL: 0.35,
      SPEED_RANGE: [90, 280],
      TYPES: {
        normal: { w: 28, h: 28, hp: 2, speed: 140, score: 30 },
        fast: { w: 20, h: 20, hp: 1, speed: 240, score: 45 },
        heavy: { w: 40, h: 40, hp: 6, speed: 90, score: 100 },
      }
    },

    POWERUP: {
      DROP_RATE: 0.18, // 敌机死亡掉落概率
      TYPES: {
        rapid: { label: '连发', duration: 10 }, // 提高射速
        spread: { label: '散射', duration: 12 }, // 多方向弹
        shield: { label: '护盾', duration: 0 }, // 次数型：吸收一次伤害（无时间）
        heal: { label: '回血', duration: 0 }, // +1 生命
      }
    },

    BOSS: {
      SCORE_THRESHOLD: 1800, // 或者关卡阈值
      NAME: '机甲巨像 - AURORA',
      SIZE: { w: 160, h: 120 },
      HP: 220,
      SPEED: 120,
      BULLET_COOLDOWN: 0.5,
    },

    PARTICLES: {
      POOL: 200,
      LIFE: [0.3, 0.8],
    }
  };

  // =============================
  // 工具方法
  // =============================
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rand = (min, max) => Math.random() * (max - min) + min;
  const randInt = (min, max) => Math.floor(rand(min, max));
  const now = () => performance.now() / 1000;

  function aabb(a, b) {
    return !(a.x + a.w < b.x || a.x > b.x + b.w || a.y + a.h < b.y || a.y > b.y + b.h);
  }

  // 颜色助手
  const colors = {
    white: '#ffffff',
    green: '#3fb950',
    cyan: '#13c2c2',
    yellow: '#ffdd57',
    orange: '#ff9152',
    red: '#e34d4d',
    purple: '#a97fff',
    blue: '#4ea1ff',
    gray: '#bdbdbd',
  };

  // =============================
  // 音频（Web Audio API）
  // =============================
  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.master = null;
    }
    ensure() {
      if (this.ctx) return;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.45;
      this.master.connect(this.ctx.destination);
    }
    setMuted(v) {
      this.muted = !!v;
      if (this.master) this.master.gain.value = this.muted ? 0 : 0.45;
    }
    // 简易合成：短促哔声 / 受击 / 爆炸
    beep({ freq = 680, time = 0.06, type = 'square', gain = 0.25, sweep = -220 } = {}) {
      if (!this.ctx || this.muted) return;
      const t = this.ctx.currentTime;
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      if (sweep !== 0) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + sweep), t + time);
      g.gain.value = 0.0001;
      g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + time);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + time + 0.02);
    }
    noise({ time = 0.2, gain = 0.2 } = {}) {
      if (!this.ctx || this.muted) return;
      const bufferSize = this.ctx.sampleRate * time;
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      const g = this.ctx.createGain();
      g.gain.value = gain;
      src.connect(g).connect(this.master);
      src.start();
    }
  }

  // =============================
  // 输入系统：键盘 + 触控
  // =============================
  class Input {
    constructor(canvas, fireBtn) {
      this.canvas = canvas;
      this.fireBtn = fireBtn;
      this.keys = new Set();
      this.firing = false; // 开火状态（空格/按钮/长按）
      this.dragging = false;
      this.pointerIdMove = null; // 移动指针 id
      this.pointerIdFire = null; // 开火指针 id（按钮内）
      this.pos = { x: 0, y: 0 };
      this.canvasRect = canvas.getBoundingClientRect();
      this.fireRect = fireBtn.getBoundingClientRect();

      // 键盘
      window.addEventListener('keydown', (e) => {
        const k = e.key;
        if ([ 'ArrowUp','ArrowDown','ArrowLeft','ArrowRight','w','W','a','A','s','S','d','D',' '].includes(k)) e.preventDefault();
        this.keys.add(k);
      }, { passive: false });
      window.addEventListener('keyup', (e) => { this.keys.delete(e.key); });

      // 触控/指针（移动区：Canvas 本身；按钮单独处理）
      const onPointerDown = (e) => {
        this.updateRects();
        const id = e.pointerId || e.identifier || 0;
        const x = e.clientX;
        const y = e.clientY;
        // 在开火按钮区域
        if (this.pointInRect(x, y, this.fireRect)) {
          this.pointerIdFire = id;
          this.firing = true;
        } else {
          this.pointerIdMove = id;
          this.dragging = true;
          this.pos = this.toCanvasSpace(x, y);
        }
      };
      const onPointerMove = (e) => {
        const id = e.pointerId || e.identifier || 0;
        if (this.dragging && id === this.pointerIdMove) {
          this.pos = this.toCanvasSpace(e.clientX, e.clientY);
        }
      };
      const onPointerUp = (e) => {
        const id = e.pointerId || e.identifier || 0;
        if (id === this.pointerIdMove) { this.dragging = false; this.pointerIdMove = null; }
        if (id === this.pointerIdFire) { this.firing = false; this.pointerIdFire = null; }
      };

      canvas.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);

      // 开火按钮（触控）
      fireBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.updateRects();
        this.pointerIdFire = e.pointerId;
        this.firing = true;
      });
      window.addEventListener('pointerup', (e) => {
        if (e.pointerId === this.pointerIdFire) this.firing = false;
      });
      fireBtn.addEventListener('contextmenu', (e) => e.preventDefault());

      window.addEventListener('resize', () => this.updateRects());
    }

    updateRects() {
      this.canvasRect = this.canvas.getBoundingClientRect();
      this.fireRect = this.fireBtn.getBoundingClientRect();
    }

    toCanvasSpace(clientX, clientY) {
      // 将屏幕坐标转换为 Canvas CSS 像素坐标
      return { x: clientX - this.canvasRect.left, y: clientY - this.canvasRect.top };
    }

    pointInRect(x, y, rect) {
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    }

    isDown(key) { return this.keys.has(key); }
    get moveX() {
      const left = this.isDown('ArrowLeft') || this.isDown('a') || this.isDown('A');
      const right = this.isDown('ArrowRight') || this.isDown('d') || this.isDown('D');
      return (right ? 1 : 0) - (left ? 1 : 0);
    }
    get moveY() {
      const up = this.isDown('ArrowUp') || this.isDown('w') || this.isDown('W');
      const down = this.isDown('ArrowDown') || this.isDown('s') || this.isDown('S');
      return (down ? 1 : 0) - (up ? 1 : 0);
    }
    get firingKey() { return this.isDown(' '); }
  }

  // =============================
  // 对象池：玩家子弹 / 粒子
  // =============================
  class Bullet {
    constructor() { this.active = false; this.x = 0; this.y = 0; this.vx = 0; this.vy = 0; this.w = 4; this.h = 14; this.damage = 1; }
  }
  class BulletPool {
    constructor(size) { this.items = new Array(size).fill(0).map(() => new Bullet()); }
    spawn(x, y, vx, vy, w, h, damage=1) {
      for (let i = 0; i < this.items.length; i++) {
        const b = this.items[i];
        if (!b.active) { b.active = true; b.x = x; b.y = y; b.vx = vx; b.vy = vy; b.w = w; b.h = h; b.damage = damage; return b; }
      }
      return null;
    }
    forEachActive(fn) { for (const b of this.items) if (b.active) fn(b); }
  }

  class Particle {
    constructor() { this.active = false; this.x=0; this.y=0; this.vx=0; this.vy=0; this.r=2; this.life=0; this.max=0; this.color=colors.yellow; }
  }
  class ParticlePool {
    constructor(size) { this.items = new Array(size).fill(0).map(() => new Particle()); }
    spawn(x, y, count=8, spread=1, baseColor=colors.yellow) {
      // 生成多粒子
      for (let i = 0; i < this.items.length && count > 0; i++) {
        const p = this.items[i];
        if (!p.active) {
          p.active = true; p.x = x; p.y = y;
          const ang = rand(0, Math.PI * 2);
          const spd = rand(60, 220) * spread;
          p.vx = Math.cos(ang) * spd; p.vy = Math.sin(ang) * spd;
          p.r = rand(1.5, 3.8);
          p.life = 0; p.max = rand(CONFIG.PARTICLES.LIFE[0], CONFIG.PARTICLES.LIFE[1]);
          p.color = baseColor;
          count--;
        }
      }
    }
    forEachActive(fn) { for (const p of this.items) if (p.active) fn(p); }
  }

  // =============================
  // 敌机/道具/玩家等实体
  // =============================
  class PowerUp {
    constructor(x, y, type) {
      this.x = x; this.y = y; this.type = type;
      this.w = 22; this.h = 22;
      this.vy = 90;
      this.active = true;
    }
  }

  class Enemy {
    constructor(x, y, kind) {
      const def = CONFIG.ENEMY.TYPES[kind] || CONFIG.ENEMY.TYPES.normal;
      this.kind = kind;
      this.x = x; this.y = y; this.w = def.w; this.h = def.h; this.hp = def.hp; this.speed = def.speed; this.score = def.score;
      this.active = true;
      this.hitFlash = 0;
    }
  }

  class Boss {
    constructor(arenaW) {
      this.name = CONFIG.BOSS.NAME;
      this.w = CONFIG.BOSS.SIZE.w; this.h = CONFIG.BOSS.SIZE.h;
      this.hpMax = CONFIG.BOSS.HP; this.hp = this.hpMax;
      this.x = (arenaW - this.w) / 2; this.y = -this.h; // 先从上方进入
      this.speed = CONFIG.BOSS.SPEED; this.vx = 120; this.vy = 60;
      this.cooldown = CONFIG.BOSS.BULLET_COOLDOWN; this.time = 0;
      this.phase = 1; // 1/2/3
      this.active = true;
      this.inPlace = false; // 是否已就位（进入屏幕）
    }
  }

  class Player {
    constructor() {
      this.x = 0; this.y = 0; this.w = CONFIG.PLAYER.HITBOX.w; this.h = CONFIG.PLAYER.HITBOX.h;
      this.speed = CONFIG.PLAYER.SPEED;
      this.baseFireRate = CONFIG.PLAYER.BASE_FIRE_RATE;
      this.fireCooldown = 0;
      this.lives = CONFIG.PLAYER.LIVES;
      this.invuln = 0; // 剩余无敌时间
      this.blink = 0; // 闪烁计时
      this.alive = true;
      this.hasShield = false; // 次数型护盾
      this.powerRapid = 0; // 增益剩余时间（秒）
      this.powerSpread = 0;
      this.score = 0;
    }
  }

  // =============================
  // 关卡 & 生成器
  // =============================
  class Spawner {
    constructor() {
      this.level = 1; this.wave = 1; this.timer = 0; this.interval = CONFIG.ENEMY.BASE_INTERVAL;
      this.spawned = 0; // 当前波已生成数量
      this.inBoss = false;
    }
    difficulty(timePlayed) {
      // 随时间提升难度：缩短间隔、提升速度
      const t = Math.min(1.0, timePlayed / 90); // 90s 达到峰值
      return t;
    }
  }

  // =============================
  // UI 管理
  // =============================
  class UIManager {
    constructor() {
      this.overlay = document.getElementById('overlay');
      this.startBtn = document.getElementById('startBtn');
      this.resumeBtn = document.getElementById('resumeBtn');
      this.restartBtn = document.getElementById('restartBtn');
      this.finalScore = document.getElementById('finalScore');

      this.score = document.getElementById('score');
      this.lives = document.getElementById('lives');
      this.shield = document.getElementById('shield');
      this.wave = document.getElementById('wave');
      this.muteBtn = document.getElementById('muteBtn');

      this.landscapeTip = document.getElementById('landscapeTip');

      this.setOverlayVisible(true);
    }

    setOverlayVisible(v) {
      this.overlay.style.display = v ? 'grid' : 'none';
    }

    setButtons({ start, resume, restart }) {
      this.startBtn.style.display = start ? '' : 'none';
      this.resumeBtn.style.display = resume ? '' : 'none';
      this.restartBtn.style.display = restart ? '' : 'none';
    }

    setHUD({ score, lives, shield, wave }) {
      if (score != null) this.score.textContent = `分数：${score}`;
      if (lives != null) this.lives.textContent = `生命：${lives}`;
      if (shield != null) this.shield.textContent = shield ? `护盾：${shield}` : '护盾：无';
      if (wave != null) this.wave.textContent = `关卡：${wave}`;
    }

    showFinal(score) {
      this.finalScore.style.display = '';
      this.finalScore.textContent = `本局得分：${score}`;
    }

    setLandscapeTip(show) {
      if (show) this.landscapeTip.classList.add('show');
      else this.landscapeTip.classList.remove('show');
    }

    setMuteIcon(muted) { this.muteBtn.textContent = muted ? '🔇' : '🔊'; }
  }

  // =============================
  // Game 主体
  // =============================
  class Game {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.dpr = clamp(window.devicePixelRatio || 1, 1, CONFIG.DPR_MAX);
      this.width = 0; this.height = 0; // 逻辑像素
      this._last = 0;
      this.running = false;
      this.state = 'MENU'; // MENU, PLAYING, PAUSED, GAME_OVER
      this.timePlayed = 0;

      // systems
      this.ui = new UIManager();
      this.audio = new AudioEngine();
      const fireBtn = document.getElementById('fireBtn');
      this.input = new Input(canvas, fireBtn);

      // pools
      this.bullets = new BulletPool(CONFIG.BULLETS_POOL);
      this.particles = new ParticlePool(CONFIG.PARTICLES.POOL);

      // scene arrays
      this.player = new Player();
      this.enemies = [];
      this.powerups = [];
      this.boss = null;
      this.spawner = new Spawner();

      // 背景星空
      this.stars = this.createStars();

      this.bindUI();
      this.resize();
      window.addEventListener('resize', () => this.resize());
      this.loop = this.loop.bind(this);

      // 键盘快捷键
      window.addEventListener('keydown', (e) => {
        if (e.key === 'p' || e.key === 'P') {
          if (this.state === 'PLAYING') this.pause();
          else if (this.state === 'PAUSED') this.resume();
        } else if (e.key === 'm' || e.key === 'M') {
          this.toggleMute();
        } else if (e.key === 'r' || e.key === 'R') {
          this.restart();
        }
      });

      // 初始 UI
      this.ui.setButtons({ start: true, resume: false, restart: false });
      this.ui.setHUD({ score: 0, lives: this.player.lives, shield: '', wave: '1-1' });
      this.checkLandscape();
      window.addEventListener('orientationchange', () => this.checkLandscape());
      window.addEventListener('resize', () => this.checkLandscape());
    }

    bindUI() {
      this.ui.startBtn.addEventListener('click', () => { this.audio.ensure(); this.start(); this.audio.beep({ freq: 520, time: 0.08 }); });
      this.ui.resumeBtn.addEventListener('click', () => { this.audio.ensure(); this.resume(); this.audio.beep({ freq: 480, time: 0.06 }); });
      this.ui.restartBtn.addEventListener('click', () => { this.audio.ensure(); this.restart(); this.audio.beep({ freq: 500, time: 0.08 }); });
      this.ui.muteBtn.addEventListener('click', () => { this.toggleMute(); });

      // 首次用户交互激活音频
      const unlock = () => { this.audio.ensure(); window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
      window.addEventListener('pointerdown', unlock, { once: true });
      window.addEventListener('keydown', unlock, { once: true });
    }

    toggleMute() {
      this.audio.ensure();
      this.audio.setMuted(!this.audio.muted);
      this.ui.setMuteIcon(this.audio.muted);
    }

    createStars() {
      const total = CONFIG.BG_STARS;
      const layers = CONFIG.BG_LAYERS;
      const stars = [];
      for (let l = 0; l < layers; l++) {
        const layer = [];
        const count = Math.floor(total / layers);
        for (let i = 0; i < count; i++) {
          layer.push({ x: Math.random(), y: Math.random(), size: rand(0.8, 1.8) * (1 + l*0.3), speed: rand(20 + l*30, 60 + l*40) });
        }
        stars.push(layer);
      }
      return stars;
    }

    resize() {
      // 设置画布尺寸（CSS 像素），并按 DPR 缩放物理像素
      const w = Math.floor(window.innerWidth);
      const h = Math.floor(window.innerHeight);
      this.canvas.style.width = w + 'px';
      this.canvas.style.height = h + 'px';
      this.dpr = clamp(window.devicePixelRatio || 1, 1, CONFIG.DPR_MAX);
      this.canvas.width = Math.floor(w * this.dpr);
      this.canvas.height = Math.floor(h * this.dpr);
      this.width = w; this.height = h;
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); // 将逻辑像素映射到 CSS 像素
    }

    start() {
      this.state = 'PLAYING';
      this.ui.setOverlayVisible(false);
      this.ui.setButtons({ start: false, resume: false, restart: false });
      this.timePlayed = 0;
      this._last = now();
      this.running = true;
      this.resetScene();
      requestAnimationFrame(this.loop);
    }
    pause() { if (this.state !== 'PLAYING') return; this.state = 'PAUSED'; this.ui.setOverlayVisible(true); this.ui.setButtons({ start: false, resume: true, restart: true }); }
    resume() { if (this.state !== 'PAUSED') return; this.state = 'PLAYING'; this.ui.setOverlayVisible(false); this._last = now(); requestAnimationFrame(this.loop); }
    gameOver() { this.state = 'GAME_OVER'; this.ui.setOverlayVisible(true); this.ui.setButtons({ start: false, resume: false, restart: true }); this.ui.showFinal(this.player.score); this.running = false; }
    restart() { this.resetScene(); this.ui.showFinal(''); this.start(); }

    resetScene() {
      this.player = new Player();
      this.player.x = (this.width - this.player.w) / 2;
      this.player.y = this.height - 120;
      this.enemies.length = 0;
      this.powerups.length = 0;
      this.boss = null;
      this.spawner = new Spawner();
      this.bullets.items.forEach(b => { b.active = false; });
      this.particles.items.forEach(p => { p.active = false; });
      this.ui.setHUD({ score: 0, lives: this.player.lives, shield: this.player.hasShield ? '有' : '', wave: `${this.spawner.level}-${this.spawner.wave}` });
    }

    checkLandscape() {
      const isLandscape = window.innerWidth > window.innerHeight;
      this.ui.setLandscapeTip(isLandscape);
    }

    loop() {
      if (!this.running) return;
      const t = now();
      let dt = t - this._last; this._last = t;
      dt = Math.min(0.05, Math.max(0.0, dt)); // 限制 delta，防止切换标签页导致巨帧

      try {
        if (this.state === 'PLAYING') this.update(dt);
        this.render();
      } catch (err) {
        if (CONFIG.DEV) console.error(err);
      }

      if (this.state === 'PLAYING') requestAnimationFrame(this.loop);
    }

    update(dt) {
      this.timePlayed += dt;

      // 背景星空滚动
      for (let l = 0; l < this.stars.length; l++) {
        const layer = this.stars[l];
        for (const s of layer) {
          s.y += (s.speed * dt) / this.height; // 归一化到 0..1
          if (s.y > 1) s.y -= 1;
        }
      }

      // 输入：PC 按键 & 触控
      const speed = this.player.speed;
      let mx = this.input.moveX;
      let my = this.input.moveY;
      if (this.input.dragging) {
        // 触控拖拽：直接将玩家位置吸附到指针位置（加一点平滑）
        const tx = this.input.pos.x - this.player.w / 2;
        const ty = this.input.pos.y - this.player.h / 2;
        this.player.x += (tx - this.player.x) * Math.min(1, dt * 16);
        this.player.y += (ty - this.player.y) * Math.min(1, dt * 16);
      } else {
        this.player.x += mx * speed * dt;
        this.player.y += my * speed * dt;
      }
      // 边界限制
      this.player.x = clamp(this.player.x, 2, this.width - this.player.w - 2);
      this.player.y = clamp(this.player.y, 2, this.height - this.player.h - 2);

      // 开火判定（空格/按钮/长按）
      const wantFire = this.input.firing || this.input.firingKey;
      if (this.player.alive) this.handleShooting(dt, wantFire);

      // 更新无敌与闪烁
      if (this.player.invuln > 0) { this.player.invuln -= dt; this.player.blink += dt * 20; }

      // 生成敌人/关卡推进
      this.updateSpawner(dt);

      // 更新敌人
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        e.y += e.speed * dt;
        if (e.hitFlash > 0) e.hitFlash -= dt;
        if (e.y > this.height + 60 || e.hp <= 0) {
          if (e.hp <= 0) {
            this.addScore(e.score);
            // 粒子效果 & 掉落
            this.particles.spawn(e.x + e.w/2, e.y + e.h/2, 14, 1, colors.yellow);
            if (Math.random() < CONFIG.POWERUP.DROP_RATE) this.dropPowerUp(e.x + e.w/2, e.y + e.h/2);
            this.audio.beep({ freq: 160, time: 0.08, type: 'sawtooth', sweep: -140 });
          }
          this.enemies.splice(i, 1);
        }
      }

      // Boss 更新
      if (this.boss) this.updateBoss(dt);

      // 子弹移动与回收
      this.bullets.forEachActive((b) => {
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        if (b.y < -40 || b.y > this.height + 80 || b.x < -80 || b.x > this.width + 80) b.active = false;
      });

      // 粒子更新
      this.particles.forEachActive(p => {
        p.life += dt; if (p.life >= p.max) { p.active = false; return; }
        p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.98; p.vy *= 0.98;
      });

      // 道具下落
      for (let i = this.powerups.length - 1; i >= 0; i--) {
        const u = this.powerups[i];
        u.y += u.vy * dt;
        if (u.y > this.height + 40) this.powerups.splice(i, 1);
      }

      // 碰撞：玩家子弹 vs 敌机/Boss
      this.bullets.forEachActive((b) => {
        if (!b.active || b.vy >= 0) return; // 只处理玩家子弹（向上）
        // 敌机
        for (const e of this.enemies) {
          if (!e.active) continue;
          if (aabb({ x: b.x, y: b.y, w: b.w, h: b.h }, e)) {
            e.hp -= b.damage; e.hitFlash = 0.12; b.active = false; break;
          }
        }
        if (b.active && this.boss && this.boss.active && this.boss.inPlace) {
          const bx = { x: b.x, y: b.y, w: b.w, h: b.h };
          const bb = { x: this.boss.x, y: this.boss.y, w: this.boss.w, h: this.boss.h };
          if (aabb(bx, bb)) { this.boss.hp -= b.damage; b.active = false; this.audio.beep({ freq: 220, time: 0.04, type: 'sine' }); }
        }
      });

      // 碰撞：敌机 vs 玩家
      if (this.player.alive && this.player.invuln <= 0) {
        const me = this.player;
        const pb = { x: me.x, y: me.y, w: me.w, h: me.h };
        let hit = false;
        for (const e of this.enemies) {
          if (aabb(pb, e)) { hit = true; break; }
        }
        if (!hit && this.boss && this.boss.active) {
          const bb = { x: this.boss.x, y: this.boss.y, w: this.boss.w, h: this.boss.h };
          if (aabb(pb, bb)) hit = true;
        }
        if (hit) this.onPlayerHit();
      }

      // 碰撞：道具 vs 玩家
      for (let i = this.powerups.length - 1; i >= 0; i--) {
        const u = this.powerups[i];
        const pb = { x: this.player.x, y: this.player.y, w: this.player.w, h: this.player.h };
        if (aabb(pb, u)) { this.onPickup(u); this.powerups.splice(i, 1); }
      }

      // 增益计时
      if (this.player.powerRapid > 0) this.player.powerRapid = Math.max(0, this.player.powerRapid - dt);
      if (this.player.powerSpread > 0) this.player.powerSpread = Math.max(0, this.player.powerSpread - dt);

      // HUD 更新
      this.ui.setHUD({
        score: this.player.score,
        lives: this.player.lives,
        shield: this.player.hasShield ? '有' : '',
        wave: `${this.spawner.level}-${this.spawner.wave}`
      });

      // 游戏结束
      if (!this.player.alive && this.state === 'PLAYING') this.gameOver();
    }

    addScore(s) { this.player.score += s; }

    dropPowerUp(x, y) {
      const pool = ['rapid','spread','shield','heal'];
      const t = pool[randInt(0, pool.length)];
      this.powerups.push(new PowerUp(x-11, y-11, t));
    }

    onPickup(u) {
      this.audio.beep({ freq: 780, time: 0.08, type: 'triangle' });
      switch (u.type) {
        case 'rapid':
          this.player.powerRapid = Math.max(this.player.powerRapid, CONFIG.POWERUP.TYPES.rapid.duration);
          break;
        case 'spread':
          this.player.powerSpread = Math.max(this.player.powerSpread, CONFIG.POWERUP.TYPES.spread.duration);
          break;
        case 'shield':
          this.player.hasShield = true;
          break;
        case 'heal':
          this.player.lives += 1;
          break;
      }
    }

    onPlayerHit() {
      if (this.player.hasShield) {
        // 护盾抵挡一次
        this.player.hasShield = false;
        this.player.invuln = 0.6;
        this.audio.beep({ freq: 260, time: 0.08, type: 'sawtooth' });
        this.particles.spawn(this.player.x + this.player.w/2, this.player.y + this.player.h/2, 16, 1, colors.cyan);
        return;
      }
      this.player.lives -= 1;
      this.player.invuln = CONFIG.PLAYER.INVULN_AFTER_HIT;
      this.particles.spawn(this.player.x + this.player.w/2, this.player.y + this.player.h/2, 18, 1.2, colors.orange);
      this.audio.noise({ time: 0.15, gain: 0.15 });
      if (this.player.lives <= 0) {
        this.player.alive = false;
        this.audio.noise({ time: 0.3, gain: 0.22 });
      }
    }

    handleShooting(dt, wantFire) {
      const rate = this.player.baseFireRate * (this.player.powerRapid > 0 ? 1.9 : 1.0); // 连发提升射速
      const cd = 1 / rate;
      this.player.fireCooldown -= dt;
      const autoFire = wantFire;
      if (autoFire && this.player.fireCooldown <= 0) {
        this.player.fireCooldown = cd;
        const bx = this.player.x + this.player.w/2 - CONFIG.PLAYER.BULLET_SIZE.w/2;
        const by = this.player.y - 6;
        const speed = -CONFIG.PLAYER.BULLET_SPEED;
        const size = CONFIG.PLAYER.BULLET_SIZE;
        const dmg = 1;
        // 散射效果
        if (this.player.powerSpread > 0) {
          const spread = 0.22; // 角度偏移
          const vx0 = 0, vy0 = speed;
          const v1x = Math.sin(spread) * -vy0; const v1y = Math.cos(spread) * vy0;
          const v2x = -v1x; const v2y = v1y;
          this.bullets.spawn(bx, by, vx0, vy0, size.w, size.h, dmg);
          this.bullets.spawn(bx, by, v1x, v1y, size.w, size.h, dmg);
          this.bullets.spawn(bx, by, v2x, v2y, size.w, size.h, dmg);
        } else {
          this.bullets.spawn(bx, by, 0, speed, size.w, size.h, dmg);
        }
        this.audio.beep({ freq: 760, time: 0.05, type: 'square', sweep: -120 });
      }
    }

    updateSpawner(dt) {
      const s = this.spawner;
      s.timer += dt;
      const diff = s.difficulty(this.timePlayed);
      s.interval = clamp(CONFIG.ENEMY.BASE_INTERVAL - diff * 0.7, CONFIG.ENEMY.MIN_INTERVAL, 99);

      if (!this.boss && this.player.score >= CONFIG.BOSS.SCORE_THRESHOLD && !s.inBoss) {
        // 生成 Boss
        this.boss = new Boss(this.width);
        s.inBoss = true;
      }

      if (!s.inBoss) {
        if (s.timer >= s.interval) {
          s.timer = 0; s.spawned++;
          // 随机选择敌机类型与位置
          const kindRand = Math.random();
          let kind = 'normal';
          if (kindRand > 0.72) kind = 'fast';
          if (kindRand > 0.92) kind = 'heavy';
          const x = clamp(randInt(10, this.width - 50), 10, this.width - 50);
          const y = -40;
          this.enemies.push(new Enemy(x, y, kind));

          // 每一波 10 个，结束提升关卡和波次
          if (s.spawned >= 10) { s.spawned = 0; s.wave++; if (s.wave > 4) { s.wave = 1; s.level++; } }
        }
      }
    }

    updateBoss(dt) {
      const b = this.boss; if (!b) return;
      if (!b.inPlace) {
        b.y += 80 * dt;
        if (b.y >= 30) b.inPlace = true;
        return;
      }
      // 分阶段简单机动：左右摆动 + 偶尔加速
      b.time += dt; b.cooldown -= dt;
      b.x += Math.sin(b.time * 1.2) * 120 * dt;
      b.x = clamp(b.x, 10, this.width - b.w - 10);

      // 发射弹幕（简单扇形）
      if (b.cooldown <= 0) {
        b.cooldown = CONFIG.BOSS.BULLET_COOLDOWN;
        const centerX = b.x + b.w/2;
        const count = 8;
        for (let i = 0; i < count; i++) {
          const ang = (-Math.PI/2) + (i - (count-1)/2) * 0.18;
          const vx = Math.cos(ang) * 140;
          const vy = Math.sin(ang) * 140;
          // 使用池里对象，但标记为敌方子弹（vy>0）
          this.bullets.spawn(centerX, b.y + b.h - 10, vx, vy, 5, 10, 1);
        }
        this.audio.beep({ freq: 280, time: 0.06, type: 'sawtooth' });
      }

      // 敌方子弹碰到玩家
      this.bullets.forEachActive((blt) => {
        if (!blt.active || blt.vy <= 0) return; // 敌方子弹向下
        const pb = { x: this.player.x, y: this.player.y, w: this.player.w, h: this.player.h };
        const bb = { x: blt.x, y: blt.y, w: blt.w, h: blt.h };
        if (aabb(pb, bb) && this.player.invuln <= 0) { blt.active = false; this.onPlayerHit(); }
      });

      // Boss 被击败
      if (b.hp <= 0) {
        this.addScore(1200);
        this.particles.spawn(b.x + b.w/2, b.y + b.h/2, 50, 1.6, colors.red);
        this.audio.noise({ time: 0.35, gain: 0.3 });
        // 难度提升，继续游戏
        this.boss = null; this.spawner.inBoss = false; this.spawner.level++; this.spawner.wave = 1;
      }
    }

    // =============================
    // 绘制
    // =============================
    render() {
      const ctx = this.ctx;
      ctx.clearRect(0, 0, this.width, this.height);
      // 背景
      this.drawBackground(ctx);

      // 道具
      for (const u of this.powerups) this.drawPowerUp(ctx, u);

      // 敌机
      for (const e of this.enemies) this.drawEnemy(ctx, e);

      // Boss
      if (this.boss) this.drawBoss(ctx, this.boss);

      // 子弹
      this.bullets.forEachActive((b) => this.drawBullet(ctx, b));

      // 玩家
      if (this.player.alive) this.drawPlayer(ctx, this.player);

      // 粒子
      this.particles.forEachActive(p => this.drawParticle(ctx, p));

      // 若暂停/结束，叠加半透明遮罩（overlay DOM 也会出现）
      if (this.state !== 'PLAYING') {
        // 可选：在 Canvas 层做轻微暗角
      }

      // HUD 中显示增益剩余
      if (this.player.powerRapid > 0 || this.player.powerSpread > 0) {
        ctx.save();
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.font = '12px system-ui, sans-serif';
        const infos = [];
        if (this.player.powerRapid > 0) infos.push(`连发 ${(this.player.powerRapid).toFixed(0)}s`);
        if (this.player.powerSpread > 0) infos.push(`散射 ${(this.player.powerSpread).toFixed(0)}s`);
        const text = infos.join('  ');
        const w = ctx.measureText(text).width + 12;
        ctx.fillStyle = 'rgba(0,0,0,.35)';
        ctx.fillRect(8, this.height - 26, w, 20);
        ctx.fillStyle = colors.white;
        ctx.fillText(text, 12, this.height - 12);
        ctx.restore();
      }
    }

    drawBackground(ctx) {
      // 渐变天空
      const g = ctx.createLinearGradient(0, 0, 0, this.height);
      g.addColorStop(0, '#0c0f17');
      g.addColorStop(1, '#0a0c12');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, this.width, this.height);
      // 星星
      ctx.save();
      for (let l = 0; l < this.stars.length; l++) {
        const layer = this.stars[l];
        ctx.globalAlpha = 0.45 + l * 0.2;
        ctx.fillStyle = '#ffffff';
        for (const s of layer) {
          const x = s.x * this.width;
          const y = s.y * this.height;
          ctx.fillRect(Math.floor(x), Math.floor(y), s.size, s.size);
        }
      }
      ctx.restore();
      // 云层/雾（简化：顶部薄雾）
      const fog = ctx.createLinearGradient(0, 0, 0, this.height * 0.25);
      fog.addColorStop(0, 'rgba(255,255,255,0.05)');
      fog.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = fog; ctx.fillRect(0, 0, this.width, this.height * 0.25);
    }

    drawPlayer(ctx, p) {
      ctx.save();
      // 无敌时闪烁
      const blink = (p.invuln > 0) && ((p.blink % 2) < 1);
      ctx.globalAlpha = blink ? 0.35 : 1;
      // 机体（简易矢量）
      ctx.translate(p.x + p.w/2, p.y + p.h/2);
      ctx.fillStyle = colors.cyan;
      ctx.beginPath();
      ctx.moveTo(0, -p.h/2); // 顶部
      ctx.lineTo(p.w/2, p.h/2);
      ctx.lineTo(0, p.h/4);
      ctx.lineTo(-p.w/2, p.h/2);
      ctx.closePath();
      ctx.fill();
      // 机身装饰
      ctx.fillStyle = colors.blue;
      ctx.fillRect(-4, -p.h/4, 8, p.h/2);

      // 护盾描边
      if (p.hasShield) {
        ctx.strokeStyle = 'rgba(64,224,208,0.9)';
        ctx.lineWidth = CONFIG.PLAYER.SHIELD_STROKE;
        ctx.beginPath(); ctx.arc(0, 0, Math.max(p.w, p.h) * 0.72, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
    }

    drawEnemy(ctx, e) {
      ctx.save();
      ctx.translate(e.x + e.w/2, e.y + e.h/2);
      const col = e.kind === 'fast' ? colors.purple : (e.kind === 'heavy' ? colors.red : colors.yellow);
      ctx.fillStyle = col;
      const w = e.w, h = e.h;
      ctx.beginPath(); ctx.rect(-w/2, -h/2, w, h); ctx.fill();
      if (e.hitFlash > 0) { ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.fillRect(-w/2, -h/2, w, h); }
      // 小窗口
      ctx.fillStyle = '#222'; ctx.fillRect(-6, -2, 12, 6);
      ctx.restore();
    }

    drawBoss(ctx, b) {
      ctx.save();
      ctx.translate(b.x + b.w/2, b.y + b.h/2);
      // 主体
      ctx.fillStyle = '#9b2226';
      ctx.beginPath(); ctx.rect(-b.w/2, -b.h/2, b.w, b.h); ctx.fill();
      // 翼与炮口
      ctx.fillStyle = '#ff9b71';
      ctx.fillRect(-b.w/2 - 16, -b.h/4, 16, b.h/2);
      ctx.fillRect(b.w/2, -b.h/4, 16, b.h/2);
      // 装饰条
      ctx.fillStyle = '#000'; ctx.fillRect(-6, -b.h/2+10, 12, b.h-20);
      ctx.restore();

      // Boss 血条
      const pad = 10;
      const barW = this.width - pad*2;
      const barH = 10;
      const x = pad, y = pad + 26;
      const hpPct = clamp(b.hp / b.hpMax, 0, 1);
      ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.fillRect(x, y, barW, barH);
      ctx.fillStyle = colors.red; ctx.fillRect(x, y, barW * hpPct, barH);
      ctx.fillStyle = colors.white; ctx.font = 'bold 14px system-ui, sans-serif'; ctx.fillText(`${CONFIG.BOSS.NAME}`, pad, y - 8);
    }

    drawBullet(ctx, b) {
      ctx.save();
      ctx.fillStyle = b.vy < 0 ? colors.green : colors.orange;
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.restore();
    }

    drawPowerUp(ctx, u) {
      ctx.save();
      let col = colors.green;
      if (u.type === 'spread') col = colors.purple;
      else if (u.type === 'shield') col = colors.cyan;
      else if (u.type === 'heal') col = colors.yellow;
      ctx.translate(u.x + u.w/2, u.y + u.h/2);
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(0, 0, u.w/2, 0, Math.PI*2); ctx.fill();
      ctx.fillStyle = '#111'; ctx.font = 'bold 12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const label = u.type === 'rapid' ? 'R' : (u.type === 'spread' ? 'S' : (u.type === 'shield' ? '护' : '+'));
      ctx.fillText(label, 0, 1);
      ctx.restore();
    }

    drawParticle(ctx, p) {
      const t = 1 - p.life / p.max; // 1..0
      ctx.save();
      ctx.globalAlpha = t;
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (0.5 + t), 0, Math.PI*2); ctx.fill();
      ctx.restore();
    }
  }

  // 启动
  window.addEventListener('DOMContentLoaded', () => {
    const canvas = document.getElementById('game');
    const game = new Game(canvas);

    // 防止页面滚动影响体验
    ['touchmove', 'gesturestart'].forEach(evt => {
      window.addEventListener(evt, (e) => { e.preventDefault(); }, { passive: false });
    });
  });
})();
