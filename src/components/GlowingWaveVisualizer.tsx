import { useEffect, useRef } from 'react';
import type { ChannelLevels } from '../utils/stageAudioPlayer';
import type { TrackEnergyFrame } from '../utils/channelMath';
import {
  computeEdgeTaper,
  computeWaveEnergy,
  stepFullWidthStudioWave,
  STUDIO_BAND_COUNT,
  synthesizeChannelBands,
  type FullWidthWaveState,
} from '../utils/waveMath';

export type WaveActivityMode = 'idle' | 'loaded' | 'playing' | 'converting' | 'sweeping';

interface GlowingWaveVisualizerProps {
  liveLevelsRef: React.MutableRefObject<ChannelLevels>;
  energyProfile: TrackEnergyFrame[];
  activityMode: WaveActivityMode;
}

const MODE_STATUS_LABELS: Record<WaveActivityMode, string> = {
  idle: 'Standby',
  loaded: 'Track Ready',
  playing: 'Live DSP',
  converting: 'Active Matrix Encode',
  sweeping: 'Calibration Sweep',
};

export function GlowingWaveVisualizer({
  liveLevelsRef,
  energyProfile,
  activityMode,
}: GlowingWaveVisualizerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const waveStateRef = useRef<FullWidthWaveState>({
    bands: new Float32Array(STUDIO_BAND_COUNT),
    peakCaps: new Float32Array(STUDIO_BAND_COUNT),
    primaryWave: new Float32Array(STUDIO_BAND_COUNT),
    secondaryWave: new Float32Array(STUDIO_BAND_COUNT),
    phase: 0,
  });
  const synthBandsRef = useRef<Float32Array>(new Float32Array(STUDIO_BAND_COUNT));
  const smoothedEnergyRef = useRef<number>(0);

  const stateRef = useRef({
    activityMode,
    energyProfile,
  });
  stateRef.current = {
    activityMode,
    energyProfile,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let cssWidth = Math.max(240, container.clientWidth || 640);
    let cssHeight = Math.max(60, container.clientHeight || 76);
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let cachedFillGrad: CanvasGradient | null = null;
    let cachedRibbonGrad: CanvasGradient | null = null;
    let isInViewport = true;

    const ptsX = new Float32Array(STUDIO_BAND_COUNT);
    const ptsY = new Float32Array(STUDIO_BAND_COUNT);
    const peaksY = new Float32Array(STUDIO_BAND_COUNT);

    const rebuildGradients = () => {
      const padX = 10;
      const spanW = Math.max(40, cssWidth - padX * 2);
      const baselineY = Math.round(cssHeight * 0.76);
      const maxExcursion = Math.max(20, baselineY - 8);

      const fg = ctx.createLinearGradient(padX, baselineY - maxExcursion, padX + spanW, baselineY);
      fg.addColorStop(0, 'rgba(56, 189, 248, 0.24)');
      fg.addColorStop(0.5, 'rgba(99, 102, 241, 0.2)');
      fg.addColorStop(1, 'rgba(168, 85, 247, 0.24)');
      cachedFillGrad = fg;

      const rg = ctx.createLinearGradient(padX, 0, padX + spanW, 0);
      rg.addColorStop(0, '#22D3EE');
      rg.addColorStop(0.5, '#38BDF8');
      rg.addColorStop(1, '#A78BFA');
      cachedRibbonGrad = rg;
    };

    const syncSize = () => {
      const w = Math.max(240, container.clientWidth || 640);
      const h = Math.max(60, container.clientHeight || 76);
      dpr = Math.min(2, window.devicePixelRatio || 1);
      cssWidth = w;
      cssHeight = h;
      const backingW = Math.round(w * dpr);
      const backingH = Math.round(h * dpr);
      if (canvas.width !== backingW || canvas.height !== backingH) {
        canvas.width = backingW;
        canvas.height = backingH;
      }
      rebuildGradients();
    };

    syncSize();

    let rafId = 0;
    let lastNow = performance.now();
    let lastPaint = 0;

    const scheduleIfNeeded = () => {
      const { activityMode: curMode } = stateRef.current;
      const isCurrentlyActive = curMode === 'playing' || curMode === 'sweeping' || curMode === 'converting';
      if (
        !reducedMotion &&
        isInViewport &&
        document.visibilityState !== 'hidden' &&
        (isCurrentlyActive || smoothedEnergyRef.current > 0.002)
      ) {
        rafId = requestAnimationFrame((ts) => drawFrame(ts, false));
      } else {
        rafId = 0;
      }
    };

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            syncSize();
            drawFrame(performance.now(), true);
          })
        : null;
    resizeObserver?.observe(container);

    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              const entry = entries[0];
              if (!entry) return;
              isInViewport = entry.isIntersecting;
              if (isInViewport && rafId === 0) {
                lastNow = performance.now();
                drawFrame(lastNow, true);
              } else if (!isInViewport && rafId !== 0) {
                cancelAnimationFrame(rafId);
                rafId = 0;
              }
            },
            { threshold: 0.02 },
          )
        : null;
    intersectionObserver?.observe(container);

    const drawFrame = (now: number, force = false) => {
      const { activityMode: curMode } = stateRef.current;
      const isCurrentlyActive = curMode === 'playing' || curMode === 'sweeping' || curMode === 'converting';
      const minIntervalMs = isCurrentlyActive || smoothedEnergyRef.current > 0.002 ? 22 : 120;
      if (!force && now - lastPaint < minIntervalMs) {
        scheduleIfNeeded();
        return;
      }
      lastPaint = now;

      const dtSec = Math.min(0.033, Math.max(0.004, (now - lastNow) * 0.001));
      lastNow = now;
      const t = now * 0.001;

      const { activityMode: mode, energyProfile: profile } = stateRef.current;

      let targetEnergy = 0;
      let targetBands: Float32Array | null = null;
      const isActive = mode === 'playing' || mode === 'sweeping' || mode === 'converting';

      if (mode === 'playing') {
        const levels = liveLevelsRef.current;
        targetEnergy = computeWaveEnergy(levels, true);
        if (levels.spectrum && levels.spectrum.length === STUDIO_BAND_COUNT) {
          targetBands = levels.spectrum;
        } else {
          targetBands = synthesizeChannelBands(levels, t, synthBandsRef.current);
        }
      } else if (mode === 'sweeping') {
        targetEnergy = 0.52 + 0.16 * Math.sin(t * 6);
        targetBands = synthesizeChannelBands(
          {
            FL: 0.52 + 0.18 * Math.sin(t * 4.2),
            FR: 0.52 + 0.18 * Math.cos(t * 4.2),
            C: 0.55,
            LFE: 0.62,
            SL: 0.48 + 0.16 * Math.sin(t * 3.1 + 1),
            SR: 0.48 + 0.16 * Math.cos(t * 3.1 + 1),
            lfeBeat: 0.58,
          },
          t,
          synthBandsRef.current,
        );
      } else if (mode === 'converting') {
        if (profile.length > 0) {
          const frame = profile[Math.floor((t * 10) % profile.length)];
          const frameLevels: ChannelLevels = {
            FL: frame.FL,
            FR: frame.FR,
            C: frame.C,
            LFE: frame.LFE,
            SL: frame.SL,
            SR: frame.SR,
            lfeBeat: frame.lfeBeat,
          };
          targetEnergy = computeWaveEnergy(frameLevels, true);
          targetBands = synthesizeChannelBands(frameLevels, t, synthBandsRef.current);
        } else {
          const pulse = 0.52 + 0.18 * Math.sin(t * 3.5);
          targetEnergy = pulse;
          targetBands = synthesizeChannelBands(
            {
              FL: pulse,
              FR: pulse,
              C: 0.48 + 0.12 * Math.cos(t * 2.4),
              LFE: 0.56 + 0.22 * Math.sin(t * 4.8),
              SL: 0.45 + 0.15 * Math.sin(t * 2.8 + 0.9),
              SR: 0.45 + 0.15 * Math.cos(t * 2.8 + 0.9),
              lfeBeat: 0.54 + 0.2 * Math.sin(t * 4.8),
            },
            t,
            synthBandsRef.current,
          );
        }
      }

      const prevE = smoothedEnergyRef.current;
      const eRate = targetEnergy >= prevE ? 18.0 : 4.8;
      const eAlpha = 1 - Math.exp(-dtSec * eRate);
      const smoothE = prevE + (targetEnergy - prevE) * eAlpha;
      smoothedEnergyRef.current = smoothE < 0.001 ? 0 : smoothE;

      const waveState = waveStateRef.current;
      stepFullWidthStudioWave(
        waveState,
        targetBands,
        reducedMotion ? 0.5 : t,
        reducedMotion ? 0 : smoothedEnergyRef.current,
        dtSec,
        !reducedMotion && isActive,
      );

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssWidth, cssHeight);

      const padX = 10;
      const spanW = Math.max(40, cssWidth - padX * 2);
      const baselineY = Math.round(cssHeight * 0.76);
      const maxExcursion = Math.max(20, baselineY - 8);
      const n = STUDIO_BAND_COUNT;
      const isAudiblyActive = isActive && smoothedEnergyRef.current > 0.015;

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);

      const gridLevels = [0.75, 0.38];
      for (const level of gridLevels) {
        const gy = Math.round(baselineY - maxExcursion * level);
        ctx.beginPath();
        ctx.moveTo(padX, gy);
        ctx.lineTo(padX + spanW, gy);
        ctx.stroke();
      }

      ctx.setLineDash([]);
      ctx.strokeStyle = isAudiblyActive ? 'rgba(139, 92, 246, 0.35)' : 'rgba(129, 140, 248, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padX, baselineY);
      ctx.lineTo(padX + spanW, baselineY);
      ctx.stroke();

      for (let i = 0; i < n; i++) {
        const u = n > 1 ? i / (n - 1) : 0.5;
        const taper = computeEdgeTaper(u, 0.48);
        const x = padX + u * spanW;
        ptsX[i] = x;

        const rawBand = waveState.bands[i];
        const bandAmp = isAudiblyActive ? Math.min(1.0, rawBand * taper * 1.1) : 0;
        ptsY[i] = baselineY - bandAmp * maxExcursion;

        const rawPeak = waveState.peakCaps[i];
        const peakAmp = isAudiblyActive ? Math.min(1.0, rawPeak * taper * 1.08) : 0;
        peaksY[i] = baselineY - peakAmp * maxExcursion;
      }

      if ((isAudiblyActive || smoothE > 0.005) && cachedFillGrad) {
        ctx.beginPath();
        ctx.moveTo(ptsX[0], baselineY);
        ctx.lineTo(ptsX[0], ptsY[0]);

        for (let i = 1; i < n - 1; i++) {
          const cx = (ptsX[i] + ptsX[i + 1]) * 0.5;
          const cy = (ptsY[i] + ptsY[i + 1]) * 0.5;
          ctx.quadraticCurveTo(ptsX[i], ptsY[i], cx, cy);
        }
        ctx.lineTo(ptsX[n - 1], ptsY[n - 1]);
        ctx.lineTo(ptsX[n - 1], baselineY);
        ctx.closePath();

        ctx.fillStyle = cachedFillGrad;
        ctx.fill();
      }

      const stepW = spanW / n;
      const barW = Math.max(1.5, Math.min(4.0, stepW * 0.52));

      for (let i = 0; i < n; i++) {
        const h = baselineY - ptsY[i];
        if (h <= 1.2) continue;

        const bx = ptsX[i] - barW * 0.5;
        const by = ptsY[i];
        const u = n > 1 ? i / (n - 1) : 0.5;

        let barColor = 'rgba(34, 211, 238, 0.44)';
        if (u > 0.65) {
          barColor = 'rgba(167, 139, 250, 0.45)';
        } else if (u > 0.35) {
          barColor = 'rgba(56, 189, 248, 0.42)';
        }

        ctx.fillStyle = barColor;
        ctx.fillRect(bx, by, barW, h);
      }

      if (isAudiblyActive) {
        for (let i = 0; i < n; i++) {
          const py = peaksY[i];
          const curY = ptsY[i];
          if (baselineY - py > 3 && py < curY - 2) {
            const u = n > 1 ? i / (n - 1) : 0.5;
            let peakColor = '#22D3EE';
            if (u > 0.65) peakColor = '#C084FC';
            else if (u > 0.35) peakColor = '#38BDF8';

            ctx.fillStyle = peakColor;
            const pipW = Math.max(2.5, barW * 1.25);
            const px = ptsX[i] - pipW * 0.5;
            ctx.fillRect(px, py, pipW, 1.5);
          }
        }
      }

      ctx.strokeStyle = 'rgba(34, 211, 238, 0.2)';
      ctx.lineWidth = 4.5 + smoothE * 1.4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(ptsX[0], ptsY[0]);
      for (let i = 1; i < n - 1; i++) {
        const cx = (ptsX[i] + ptsX[i + 1]) * 0.5;
        const cy = (ptsY[i] + ptsY[i + 1]) * 0.5;
        ctx.quadraticCurveTo(ptsX[i], ptsY[i], cx, cy);
      }
      ctx.lineTo(ptsX[n - 1], ptsY[n - 1]);
      ctx.stroke();

      if (cachedRibbonGrad) {
        ctx.strokeStyle = cachedRibbonGrad;
        ctx.lineWidth = 2.0 + smoothE * 0.6;
        ctx.beginPath();
        ctx.moveTo(ptsX[0], ptsY[0]);
        for (let i = 1; i < n - 1; i++) {
          const cx = (ptsX[i] + ptsX[i + 1]) * 0.5;
          const cy = (ptsY[i] + ptsY[i + 1]) * 0.5;
          ctx.quadraticCurveTo(ptsX[i], ptsY[i], cx, cy);
        }
        ctx.lineTo(ptsX[n - 1], ptsY[n - 1]);
        ctx.stroke();
      }

      ctx.restore();

      scheduleIfNeeded();
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && !reducedMotion && isInViewport) {
        if (rafId) cancelAnimationFrame(rafId);
        lastNow = performance.now();
        drawFrame(lastNow, true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    drawFrame(performance.now(), true);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', handleVisibility);
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
    };
  }, [liveLevelsRef, activityMode]);

  const statusLabel = MODE_STATUS_LABELS[activityMode] ?? 'Standby';
  const isPulseActive = activityMode === 'playing' || activityMode === 'converting' || activityMode === 'sweeping';

  return (
    <div
      data-testid="glowing-wave-visualizer"
      data-wave-mode={activityMode}
      style={{ contain: 'layout style' }}
      className={`glass-well relative w-full min-w-0 max-w-full rounded-xl overflow-hidden flex flex-col transition-colors duration-150 ${
        isPulseActive ? 'border-violet-400/50 shadow-[0_0_20px_-8px_rgba(139,92,246,0.42)]' : ''
      }`}
      aria-hidden="true"
    >
      <div className="flex items-center justify-between gap-3 px-3.5 py-2 text-[11px] font-mono select-none border-b border-indigo-400/18">
        <div className="flex items-center gap-2 text-indigo-100/85 min-w-0">
          <span className="font-semibold text-white whitespace-nowrap">Spectrum Analyzer</span>
          <span className="text-indigo-400/60 hidden sm:inline">·</span>
          <span className="text-indigo-200/70 hidden sm:inline whitespace-nowrap">64-Band Log</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isPulseActive && (
            <span className="inline-flex items-end gap-[2px] h-2.5" aria-hidden="true">
              <span className="w-[2px] h-full rounded-full bg-sky-400 animate-eq-bar-1" />
              <span className="w-[2px] h-full rounded-full bg-indigo-400 animate-eq-bar-2" />
              <span className="w-[2px] h-full rounded-full bg-purple-400 animate-eq-bar-3" />
            </span>
          )}
          <span className={`font-medium whitespace-nowrap ${isPulseActive ? 'text-sky-300' : 'text-indigo-200/70'}`}>
            {statusLabel}
          </span>
        </div>
      </div>

      <div ref={containerRef} className="relative w-full h-16 sm:h-20 min-h-[64px]">
        <canvas ref={canvasRef} className="w-full h-full block pointer-events-none" />
      </div>

      <div className="flex items-center justify-between gap-2 px-3.5 py-1.5 text-[10px] font-mono tabular-nums text-indigo-200/65 border-t border-indigo-400/18 bg-[#050510]/88 select-none">
        <span className="whitespace-nowrap">30 Hz</span>
        <span className="hidden sm:inline whitespace-nowrap">120 Hz</span>
        <span className="whitespace-nowrap">1 kHz</span>
        <span className="hidden sm:inline whitespace-nowrap">4 kHz</span>
        <span className="whitespace-nowrap">16 kHz</span>
      </div>
    </div>
  );
}
