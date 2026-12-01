import { AfterViewInit, ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, ViewChild } from '@angular/core';
import { CONFIG } from './config';

interface Particles {
  n: number; tx: Float32Array; ty: Float32Array; sx: Float32Array; sy: Float32Array;
  dl: Float32Array; ph: Float32Array; sp: Float32Array;
  ox: Float32Array; oy: Float32Array; vx: Float32Array; vy: Float32Array; c: Float32Array;
  bx: number; by: number; dw: number; dh: number; sz: number;
}
interface Spark { x: number; y: number; vx: number; vy: number; h: number; l: number; r: number; }
interface Ember { x: number; y: number; v: number; r: number; p: number; }

const DUR = 9; // seconds the pixels take to form the face
const cl = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

@Component({
  selector: 'app-root',
  standalone: true,
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
})
export class AppComponent implements AfterViewInit, OnDestroy {
  config = CONFIG;
  showBottom = false;
  capText = '';
  hintOn = false;
  ready = false;    // photo loaded, safe to start
  started = false;  // user tapped the gate

  @ViewChild('main', { static: true }) mainRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('glow', { static: true }) glowRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('fx', { static: true }) fxRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('under', { static: true }) underRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('bottom', { static: true }) bottomRef!: ElementRef<HTMLElement>;

  private mctx!: CanvasRenderingContext2D; private gctx!: CanvasRenderingContext2D;
  private fctx!: CanvasRenderingContext2D; private uctx!: CanvasRenderingContext2D;
  private bufC = document.createElement('canvas');
  private bctx = this.bufC.getContext('2d')!;
  private buf!: ImageData;
  private img: HTMLImageElement | HTMLCanvasElement | null = null;
  private P: Particles | null = null;
  private W = 0; private H = 0; private DPR = 1;
  private t0 = 0; private burst = false; private lastCap = '';
  private px = -9999; private py = -9999;
  private sparks: Spark[] = []; private embers: Ember[] = [];
  private raf = 0; private alive = true;
  private aud = new Audio();
  private readonly TARGET = /Android|iPhone|iPad/i.test(navigator.userAgent) ? 60000 : 110000;
  private cleanups: (() => void)[] = [];

  constructor(private zone: NgZone, private cdr: ChangeDetectorRef) {}

  ngAfterViewInit(): void {
    this.mctx = this.mainRef.nativeElement.getContext('2d')!;
    this.gctx = this.glowRef.nativeElement.getContext('2d')!;
    this.fctx = this.fxRef.nativeElement.getContext('2d')!;
    this.uctx = this.underRef.nativeElement.getContext('2d')!;
    this.aud.src = CONFIG.song; this.aud.preload = 'auto';

    this.zone.runOutsideAngular(() => {
      const on = <K extends keyof WindowEventMap>(e: K, f: (ev: WindowEventMap[K]) => void) => {
        window.addEventListener(e, f as EventListener); this.cleanups.push(() => window.removeEventListener(e, f as EventListener));
      };
      const move = (e: PointerEvent) => { this.px = e.clientX * this.DPR; this.py = e.clientY * this.DPR; };
      on('pointermove', move); on('pointerdown', move);
      on('pointerup', () => { this.px = this.py = -9999; });
      on('resize', () => this.resize());

      this.resize();
      const photo = new Image();
      // photo is ready -> show "Tap to open" (animation + music start after the tap)
      photo.onload = () => { this.img = photo; this.build(); this.ui(() => (this.ready = true)); };
      // heart if photo not found
      photo.onerror = () => { this.img = this.demoImage(); this.build(); this.ui(() => (this.ready = true)); };
      photo.src = CONFIG.photo;
      this.raf = requestAnimationFrame((t) => this.frame(t));
    });
  }

  ngOnDestroy(): void {
    this.alive = false; cancelAnimationFrame(this.raf);
    this.cleanups.forEach((c) => c()); this.aud.pause();
  }

  /** Called when the visitor taps the "Tap to open" screen. */
  begin(): void {
    if (!this.ready || this.started) return;
    this.started = true;
    this.zone.runOutsideAngular(() => this.start());
  }

  replay(e: Event): void { e.stopPropagation(); this.zone.runOutsideAngular(() => this.start()); }

  private ui(fn: () => void): void { fn(); this.cdr.detectChanges(); }

  private resize(): void {
    const DPR = this.DPR = Math.min(window.devicePixelRatio || 1, 2);
    const W = this.W = Math.floor(innerWidth * DPR), H = this.H = Math.floor(innerHeight * DPR);
    for (const r of [this.mainRef, this.glowRef, this.fxRef, this.underRef]) { r.nativeElement.width = W; r.nativeElement.height = H; }
    this.bufC.width = W; this.bufC.height = H; this.buf = this.bctx.createImageData(W, H);
    this.embers = [];
    for (let i = 0; i < 110; i++) this.embers.push({ x: Math.random() * W, y: Math.random() * H, v: 0.2 + Math.random() * 0.6, r: (0.6 + Math.random() * 1.6) * DPR, p: Math.random() * 6.3 });
    if (this.img) this.build();
  }

  private demoImage(): HTMLCanvasElement {
    const c = document.createElement('canvas'); c.width = c.height = 400;
    const x = c.getContext('2d')!; x.fillStyle = '#000'; x.fillRect(0, 0, 400, 400);
    const g = x.createLinearGradient(0, 40, 400, 360);
    g.addColorStop(0, '#ff4d6d'); g.addColorStop(0.5, '#ffb347'); g.addColorStop(1, '#4dd2ff');
    x.fillStyle = g; x.beginPath(); x.moveTo(200, 350);
    x.bezierCurveTo(-40, 200, 60, 20, 200, 120); x.bezierCurveTo(340, 20, 440, 200, 200, 350); x.fill();
    return c;
  }

  private build(): void {
    const img = this.img; if (!img) return;
    const { W, H, DPR } = this;
    const iw = img.width, ih = img.height;
    const textTop = this.bottomRef.nativeElement.getBoundingClientRect().top * DPR;
    const boxTop = H * 0.07, boxBottom = Math.max(boxTop + H * 0.2, textTop - 10 * DPR), boxH = boxBottom - boxTop;
    const sc = Math.min((W * 0.92) / iw, boxH / ih);
    const dw = Math.floor(iw * sc), dh = Math.floor(ih * sc);
    const ox = Math.floor((W - dw) / 2), oy = Math.floor(boxBottom - dh);
    const off = document.createElement('canvas'); off.width = dw; off.height = dh;
    const o = off.getContext('2d', { willReadFrequently: true })!; o.drawImage(img, 0, 0, dw, dh);
    this.uctx.clearRect(0, 0, W, H); this.uctx.drawImage(off, ox, oy);
    const d = o.getImageData(0, 0, dw, dh).data;

    // auto contrast so the face is crisp
    const hist = new Uint32Array(256); let tot = 0;
    for (let i = 0; i < d.length; i += 16) { hist[(0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]) | 0]++; tot++; }
    let lo = 0, hi = 255, a = 0;
    for (let i = 0; i < 256; i++) { a += hist[i]; if (a > tot * 0.03) { lo = i; break; } }
    a = 0;
    for (let i = 255; i >= 0; i--) { a += hist[i]; if (a > tot * 0.02) { hi = i; break; } }
    const rng = Math.max(40, hi - lo), lut = new Uint8Array(256);
    for (let i = 0; i < 256; i++) lut[i] = Math.min(255, Math.pow(Math.max(0, (i - lo) / rng), 0.85) * 255);

    const step = Math.max(1, Math.sqrt((dw * dh) / this.TARGET)), list: number[][] = [];
    for (let y = 0; y < dh; y += step) for (let x = 0; x < dw; x += step) {
      const i = ((y | 0) * dw + (x | 0)) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
      const l = 0.3 * r + 0.59 * g + 0.11 * b, nl = lut[l | 0], k = l > 1 ? nl / l : 1;
      if (nl < 16) continue;
      list.push([ox + x, oy + y, Math.min(255, r * k * 1.15), Math.min(255, g * k * 1.15), Math.min(255, b * k * 1.15)]);
    }
    const n = list.length, F = () => new Float32Array(n);
    const P: Particles = { n, tx: F(), ty: F(), sx: F(), sy: F(), dl: F(), ph: F(), sp: F(), ox: F(), oy: F(), vx: F(), vy: F(), c: new Float32Array(n * 3), bx: ox, by: oy, dw, dh, sz: DPR > 1.4 || step > 2.2 ? 2 : 1 };
    const cx = W / 2, cy = boxTop + boxH / 2, R = Math.min(W, H) * 0.3;
    for (let k = 0; k < n; k++) {
      const p = list[k]; P.tx[k] = p[0]; P.ty[k] = p[1];
      const arm = ((Math.random() * 3) | 0) * 2.094, rr = R * Math.pow(Math.random(), 0.6), ang = arm + (rr / R) * 4 + Math.random() * 0.5;
      P.sx[k] = cx + Math.cos(ang) * rr; P.sy[k] = cy + Math.sin(ang) * rr * 0.8;
      P.dl[k] = Math.random() * 0.45; P.ph[k] = Math.random() * 6.28; P.sp[k] = (2.5 + Math.random() * 3.5) * (Math.random() < 0.5 ? 1 : -1);
      P.c[k * 3] = p[2]; P.c[k * 3 + 1] = p[3]; P.c[k * 3 + 2] = p[4];
    }
    this.P = P;
  }

  /* music: called from a user tap, so the browser allows sound. Fallback kept just in case. */
  private playSong(): void {
    const aud = this.aud;
    aud.currentTime = CONFIG.songStart; aud.muted = false; aud.volume = 0;
    aud.play().catch(() => {
      aud.muted = true; aud.play().catch(() => {});
      this.ui(() => (this.hintOn = true));
      const unlock = () => {
        aud.muted = false; aud.volume = 0; aud.play().catch(() => {});
        this.ui(() => (this.hintOn = false));
        for (const e of ['pointerdown', 'touchstart', 'keydown']) window.removeEventListener(e, unlock);
      };
      for (const e of ['pointerdown', 'touchstart', 'keydown']) window.addEventListener(e, unlock);
    });
  }

  private start(): void {
    this.t0 = performance.now(); this.burst = false; this.sparks = []; this.lastCap = '';
    this.ui(() => { this.capText = ''; this.showBottom = false; });
    this.playSong();
  }

  private doBurst(): void {
    const P = this.P; if (!P) return;
    this.burst = true; this.ui(() => (this.showBottom = true));
    for (let i = 0; i < 260; i++) {
      const a = Math.random() * 6.283, s = (2 + Math.random() * 9) * this.DPR;
      this.sparks.push({ x: this.W / 2, y: P.by + P.dh * 0.5, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 3 * this.DPR, h: Math.random() * 360, l: 1, r: (1 + Math.random() * 2.5) * this.DPR });
    }
  }

  private frame(now: number): void {
    if (!this.alive) return;
    this.raf = requestAnimationFrame((t) => this.frame(t));
    const P = this.P; if (!P) return;
    if (!this.started) return; // wait for the visitor's tap
    const { W, H, DPR, aud } = this;
    const t = (now - this.t0) / 1000, data = this.buf.data; data.fill(0);
    if (!aud.paused && aud.volume < 1) aud.volume = Math.min(1, aud.volume + 0.008);
    const sz = P.sz, u = t - DUR, after = u >= 0;
    if (after && !this.burst) this.doBurst();
    const su = after ? u % 6 : 99, sweepOn = su < 1.8, sw = P.bx + (su / 1.8) * (P.dw + 300 * DPR) - 150 * DPR, swW = 90 * DPR;
    const pr = 75 * DPR, hasPtr = this.px > -999, cy0 = P.by + P.dh / 2;
    for (let k = 0; k < P.n; k++) {
      const p = cl((t - P.dl[k] * DUR) / (DUR * 0.55)), e = 1 - Math.pow(1 - p, 3);
      const dx = (P.sx[k] - P.tx[k]) * (1 - e), dy = (P.sy[k] - P.ty[k]) * (1 - e);
      const an = (1 - e) * (1 - e) * P.sp[k], ca = Math.cos(an), sa = Math.sin(an);
      let x = P.tx[k] + dx * ca - dy * sa, y = P.ty[k] + dx * sa + dy * ca;
      if (hasPtr) {
        const ex = x + P.ox[k] - this.px, ey = y + P.oy[k] - this.py, dd = ex * ex + ey * ey;
        if (dd < pr * pr && dd > 1) { const f = ((1 - Math.sqrt(dd) / pr) * 3 * DPR) / Math.sqrt(dd); P.vx[k] += ex * f; P.vy[k] += ey * f; }
      }
      P.vx[k] = P.vx[k] * 0.86 - P.ox[k] * 0.06; P.vy[k] = P.vy[k] * 0.86 - P.oy[k] * 0.06;
      P.ox[k] += P.vx[k]; P.oy[k] += P.vy[k]; x += P.ox[k]; y += P.oy[k];
      let m = (0.3 + 0.7 * e) * (p < 1 ? 1 + 0.5 * (1 - e) : 0.9 + 0.1 * Math.sin(t * 2.2 + P.ph[k]));
      if (sweepOn) { const q = (x - sw) / swW; m += 1.4 * Math.exp(-q * q); }
      if (after && u < 1.4) { const q = (Math.hypot(x - W / 2, y - cy0) - u * W * 0.9) / (60 * DPR); m += 1.6 * Math.exp(-q * q); }
      const r = P.c[k * 3] * m, g = P.c[k * 3 + 1] * m, b = P.c[k * 3 + 2] * m;
      const xi = x | 0, yi = y | 0;
      if (xi < 0 || yi < 0 || xi >= W - sz || yi >= H - sz) continue;
      for (let j = 0; j < sz; j++) { let i = ((yi + j) * W + xi) * 4; for (let q = 0; q < sz; q++, i += 4) { data[i] += r; data[i + 1] += g; data[i + 2] += b; data[i + 3] = 255; } }
    }
    this.bctx.putImageData(this.buf, 0, 0);
    if (!after) { this.mctx.fillStyle = 'rgba(0,0,0,.3)'; this.mctx.fillRect(0, 0, W, H); this.mctx.drawImage(this.bufC, 0, 0); }
    else { this.mctx.clearRect(0, 0, W, H); this.mctx.drawImage(this.bufC, 0, 0); }
    this.gctx.clearRect(0, 0, W, H); this.gctx.drawImage(this.bufC, 0, 0);
    this.glowRef.nativeElement.style.opacity = after ? '0.55' : '1';
    this.underRef.nativeElement.style.opacity = String(0.3 * cl((t - DUR * 0.85) / 2));

    const f = this.fctx; f.clearRect(0, 0, W, H);
    for (const e of this.embers) {
      e.y -= e.v * DPR; e.x += Math.sin(t + e.p) * 0.3; if (e.y < -5) { e.y = H + 5; e.x = Math.random() * W; }
      f.fillStyle = `rgba(255,170,90,${0.15 + 0.25 * Math.sin(t * 2 + e.p) ** 2})`; f.beginPath(); f.arc(e.x, e.y, e.r, 0, 6.283); f.fill();
    }
    if (after && u < 1.6) { f.strokeStyle = `rgba(255,200,140,${1 - u / 1.6})`; f.lineWidth = 4 * DPR; f.beginPath(); f.arc(W / 2, cy0, u * W * 0.9, 0, 6.283); f.stroke(); }
    for (const s of this.sparks) {
      s.x += s.vx; s.y += s.vy; s.vy += 0.18 * DPR; s.vx *= 0.985; s.l -= 0.008;
      if (s.l > 0) { f.fillStyle = `hsla(${s.h},100%,65%,${s.l})`; f.fillRect(s.x, s.y, s.r, s.r * 1.6); }
    }
    this.sparks = this.sparks.filter((s) => s.l > 0 && s.y < H + 20);
  }
}