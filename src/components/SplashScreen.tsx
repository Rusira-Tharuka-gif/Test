import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { stepSmoothedWavePoints, WAVE_POINT_COUNT } from '../utils/waveMath';
import { LiquidGlassButton } from './LiquidGlassButton';

const FOREST_THEATER_IMAGE = '/assets/aistudio/1794649766228_86899eeb.jpg';
const HEADER_EMBLEM = '/assets/aistudio/surround_x_emblem.png';

const SPLASH_DISPLAY_MS = 6950;
const FADE_DURATION_MS = 550;
const HARD_FAILSAFE_MS = 8000;

const LOADING_STATUS_STEPS: { text: string; delayMs: number }[] = [
  { text: 'Initializing Spatial Audio Studio...', delayMs: 0 },
  { text: 'Initializing DSP Engine...', delayMs: 1150 },
  { text: 'Loading 48 kHz Mastering & Crossover Matrix...', delayMs: 2300 },
  { text: 'Mapping 5.1 Channels [FL, FR, C, LFE, SL, SR]...', delayMs: 3450 },
  { text: 'Calibrating Soft Limiter (-1.5 dBFS) & AC3 Encoder...', delayMs: 4600 },
  { text: 'Ready — Surround X Spatial Engine', delayMs: 5800 },
];

interface SplashScreenProps {
  onComplete: () => void;
}

export function SplashScreen({ onComplete }: SplashScreenProps) {
  const [fadingOut, setFadingOut] = useState(false);
  const [forestFailed, setForestFailed] = useState(false);
  const [emblemFailed, setEmblemFailed] = useState(false);
  const [statusIndex, setStatusIndex] = useState(0);

  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointsRef = useRef<Float32Array>(new Float32Array(WAVE_POINT_COUNT));
  const scratchRef = useRef<Float32Array>(new Float32Array(WAVE_POINT_COUNT));
  const completedRef = useRef(false);
  const dismissTimerRef = useRef<number | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const triggerDismiss = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    setFadingOut(true);
    if (dismissTimerRef.current !== null) {
      window.clearTimeout(dismissTimerRef.current);
    }
    dismissTimerRef.current = window.setTimeout(() => {
      dismissTimerRef.current = null;
      onCompleteRef.current();
    }, FADE_DURATION_MS);
  }, []);

  useEffect(() => {
    completedRef.current = false;
    setStatusIndex(0);
    let cancelled = false;

    let displayTimerId: number | null = null;
    let fontsCapTimerId: number | null = null;

    const minWait = new Promise<void>((resolve) => {
      displayTimerId = window.setTimeout(resolve, SPLASH_DISPLAY_MS);
    });

    const fontsReady =
      typeof document !== 'undefined' && document.fonts?.ready
        ? Promise.race([
            document.fonts.ready.then(() => undefined).catch(() => undefined),
            new Promise<void>((resolve) => {
              fontsCapTimerId = window.setTimeout(resolve, 1500);
            }),
          ])
        : Promise.resolve();

    const stepTimerIds = LOADING_STATUS_STEPS.slice(1).map((step, idx) =>
      window.setTimeout(() => {
        if (!cancelled) setStatusIndex(idx + 1);
      }, step.delayMs),
    );

    const failsafeTimerId = window.setTimeout(() => {
      if (!cancelled) triggerDismiss();
    }, HARD_FAILSAFE_MS);

    Promise.all([minWait, fontsReady]).then(() => {
      if (!cancelled) triggerDismiss();
    });

    return () => {
      cancelled = true;
      if (displayTimerId !== null) window.clearTimeout(displayTimerId);
      if (fontsCapTimerId !== null) window.clearTimeout(fontsCapTimerId);
      for (const timerId of stepTimerIds) {
        window.clearTimeout(timerId);
      }
      window.clearTimeout(failsafeTimerId);
      if (dismissTimerRef.current !== null) {
        window.clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }
    };
  }, [triggerDismiss]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = canvasWrapRef.current;
    if (!canvas || !wrap) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let cssWidth = Math.max(220, wrap.clientWidth || 520);
    let cssHeight = Math.max(48, wrap.clientHeight || 56);
    let dpr = Math.min(2, window.devicePixelRatio || 1);

    const syncCanvasSize = () => {
      const w = Math.max(220, wrap.clientWidth || 520);
      const h = Math.max(48, wrap.clientHeight || 56);
      dpr = Math.min(2, window.devicePixelRatio || 1);
      cssWidth = w;
      cssHeight = h;
      const backingW = Math.round(w * dpr);
      const backingH = Math.round(h * dpr);
      if (canvas.width !== backingW || canvas.height !== backingH) {
        canvas.width = backingW;
        canvas.height = backingH;
      }
    };

    syncCanvasSize();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            syncCanvasSize();
            if (reducedMotion) drawWave(performance.now(), true);
          })
        : null;
    resizeObserver?.observe(wrap);

    let rafId = 0;
    const mountNow = performance.now();
    let lastNow = mountNow;
    let lastPaint = 0;

    const drawWave = (now: number, force = false) => {
      if (!force && now - lastPaint < 20) {
        if (!reducedMotion) {
          rafId = requestAnimationFrame((ts) => drawWave(ts, false));
        }
        return;
      }
      lastPaint = now;

      const dtSec = Math.min(0.033, Math.max(0.006, (now - lastNow) * 0.001));
      lastNow = now;
      const t = Math.max(0, (now - mountNow) * 0.001);
      const waveEnergy = reducedMotion ? 0.2 : 0.38 + 0.1 * Math.sin(t * 2.2);

      const nextPoints = stepSmoothedWavePoints(
        pointsRef.current,
        reducedMotion ? 0.45 : t * 1.15,
        waveEnergy,
        dtSec,
        scratchRef.current,
      );
      scratchRef.current = pointsRef.current;
      pointsRef.current = nextPoints;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssWidth, cssHeight);

      const midY = cssHeight * 0.5;
      const maxExcursion = cssHeight * 0.38;
      const padX = 12;
      const spanW = Math.max(40, cssWidth - padX * 2);

      ctx.strokeStyle = 'rgba(52, 211, 153, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padX, midY);
      ctx.lineTo(cssWidth - padX, midY);
      ctx.stroke();

      const grad = ctx.createLinearGradient(padX, 0, cssWidth - padX, 0);
      grad.addColorStop(0, '#22D3EE');
      grad.addColorStop(0.5, '#34D399');
      grad.addColorStop(1, '#38BDF8');

      // Soft ambient glow halo
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.24)';
      ctx.lineWidth = 5.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const n = nextPoints.length;
      ctx.beginPath();
      ctx.moveTo(padX, midY + nextPoints[0] * maxExcursion);
      for (let i = 1; i < n - 1; i++) {
        const x = padX + (i / (n - 1)) * spanW;
        const y = midY + nextPoints[i] * maxExcursion;
        const nextX = padX + ((i + 1) / (n - 1)) * spanW;
        const nextY = midY + nextPoints[i + 1] * maxExcursion;
        ctx.quadraticCurveTo(x, y, (x + nextX) * 0.5, (y + nextY) * 0.5);
      }
      ctx.lineTo(padX + spanW, midY + nextPoints[n - 1] * maxExcursion);
      ctx.stroke();

      // Core bright ribbon
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(padX, midY + nextPoints[0] * maxExcursion);
      for (let i = 1; i < n - 1; i++) {
        const x = padX + (i / (n - 1)) * spanW;
        const y = midY + nextPoints[i] * maxExcursion;
        const nextX = padX + ((i + 1) / (n - 1)) * spanW;
        const nextY = midY + nextPoints[i + 1] * maxExcursion;
        ctx.quadraticCurveTo(x, y, (x + nextX) * 0.5, (y + nextY) * 0.5);
      }
      ctx.lineTo(padX + spanW, midY + nextPoints[n - 1] * maxExcursion);
      ctx.stroke();
      ctx.restore();

      if (!reducedMotion && document.visibilityState !== 'hidden') {
        rafId = requestAnimationFrame((ts) => drawWave(ts, false));
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && !reducedMotion) {
        if (rafId) cancelAnimationFrame(rafId);
        lastNow = performance.now();
        rafId = requestAnimationFrame((ts) => drawWave(ts, true));
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    drawWave(performance.now(), true);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', handleVisibility);
      resizeObserver?.disconnect();
    };
  }, []);

  return (
    <main
      data-testid="splash-screen"
      className={`relative z-50 h-[100dvh] min-h-[100dvh] w-full overflow-hidden bg-[#010a08] flex flex-col items-center justify-center px-4 py-6 transition-opacity duration-500 ease-out ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <h1 className="sr-only">Surround X — Stereo to 5.1 Dolby Digital Audio Studio</h1>

      {/* Atmospheric Twilight Forest Glow Orbs */}
      <div
        aria-hidden="true"
        className="animate-ambient-breathe absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[38rem] h-[30rem] rounded-full pointer-events-none"
        style={{
          background:
            'radial-gradient(circle, rgba(34, 211, 238, 0.16) 0%, rgba(16, 185, 129, 0.12) 45%, transparent 72%)',
        }}
      />

      {/* Top Floating Brand & Skip Action */}
      <div className="absolute top-4 inset-x-4 sm:top-6 sm:inset-x-8 z-20 max-w-5xl mx-auto flex items-center justify-between">
        <motion.div
          initial={{ opacity: 0, x: -8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
          className="flex items-center gap-2.5"
        >
          <span className="inline-flex items-center justify-center w-9 h-9 rounded-xl hardware-badge overflow-hidden shrink-0 shadow-[0_0_20px_rgba(34,211,238,0.28)]">
            {!emblemFailed ? (
              <img
                src={HEADER_EMBLEM}
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setEmblemFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <span className="font-display text-sm font-bold text-cyan-300">X</span>
            )}
          </span>
          <span className="font-display text-base sm:text-lg font-bold tracking-tight text-white">
            Surround <span className="text-cyan-300">X</span>
          </span>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, x: 8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
        >
          <LiquidGlassButton
            pill
            variant="clear"
            onClick={triggerDismiss}
            className="min-h-[40px] px-5 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-cyan-300"
          >
            Skip
          </LiquidGlassButton>
        </motion.div>
      </div>

      {/* Centered Forest Theater Launch Frame */}
      <motion.div
        initial={{ opacity: 0, y: 14, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="glass-panel relative z-10 w-full max-w-[min(92vw,560px)] rounded-3xl overflow-hidden"
      >
        <div className="relative w-full aspect-[16/10] bg-[#020f0c] overflow-hidden">
          {!forestFailed ? (
            <>
              <img
                src={FOREST_THEATER_IMAGE}
                alt="Surround X 5.1 Forest Home Theater Spatial Stage"
                referrerPolicy="no-referrer"
                onError={() => setForestFailed(true)}
                data-testid="splash-forest-image"
                className="w-full h-full object-cover object-center select-none pointer-events-none block"
              />
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-t from-[#02120f] via-transparent to-black/20 pointer-events-none"
              />
            </>
          ) : (
            <div className="w-full h-full px-6 py-10 flex flex-col items-center justify-center text-center bg-[#02120f]">
              <p className="font-display text-3xl font-bold tracking-tight text-white">
                Surround <span className="text-cyan-400">X</span>
              </p>
              <p className="mt-2 text-xs text-emerald-200/80">
                Stereo to 5.1 Surround &amp; 8D Audio Studio
              </p>
            </div>
          )}
        </div>

        <section
          aria-label="Loading Surround X studio"
          className="px-5 sm:px-6 pt-3.5 pb-5 border-t border-emerald-400/15"
        >
          <div
            ref={canvasWrapRef}
            className="relative w-full h-12 sm:h-14 min-w-0 max-w-full overflow-hidden"
            aria-hidden="true"
          >
            <canvas
              ref={canvasRef}
              data-testid="splash-wave-canvas"
              className="w-full h-full block pointer-events-none"
            />
          </div>

          <div className="mt-2 min-h-[1.5rem] flex items-center justify-between gap-3 text-xs">
            <div className="min-w-0 flex-1 overflow-hidden">
              <AnimatePresence mode="wait">
                <motion.span
                  key={statusIndex}
                  initial={{ opacity: 0, y: 5 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -5 }}
                  transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                  data-testid="splash-status-text"
                  className={`block font-medium leading-snug truncate ${
                    statusIndex === LOADING_STATUS_STEPS.length - 1
                      ? 'text-emerald-300'
                      : 'text-slate-100'
                  }`}
                >
                  {LOADING_STATUS_STEPS[statusIndex].text}
                </motion.span>
              </AnimatePresence>
            </div>
            <span className="font-mono tabular-nums text-[11px] text-cyan-300 whitespace-nowrap shrink-0">
              5.1 AC3
            </span>
          </div>

          <div className="relative mt-3 h-1.5 w-full rounded-full bg-[#010a08] overflow-hidden border border-emerald-500/20">
            <div className="relative h-full w-full origin-left bg-gradient-to-r from-cyan-400 via-teal-400 to-emerald-400 animate-[splash-bar_6.95s_cubic-bezier(0.22,1,0.36,1)_forwards] overflow-hidden">
              <div className="absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/45 to-transparent animate-progress-shine" />
            </div>
          </div>
        </section>
      </motion.div>

      <motion.p
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.25, duration: 0.4 }}
        className="relative z-20 mt-5 text-xs font-mono text-emerald-200/70 text-center"
      >
        Stereo to 5.1 Surround · 48 kHz Mastering Engine
      </motion.p>
    </main>
  );
}
