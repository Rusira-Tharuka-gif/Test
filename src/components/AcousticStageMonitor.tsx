import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Radio, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import type { ChannelConfig, ChannelId, ExportFormat } from '../utils/audioTypes';
import {
  clampGainDb,
  computeEffectiveChannelGains,
  get8dAzimuthDegrees,
  MAX_GAIN_DB,
  MIN_GAIN_DB,
  wrapAzimuth180,
  wrapAzimuth360,
  type TrackEnergyFrame,
} from '../utils/channelMath';
import { ZERO_LEVELS, type ChannelLevels } from '../utils/stageAudioPlayer';
import { SpeakerStage3D, type SpeakerRingRefs } from './SpeakerStage3D';
import { GlowingWaveVisualizer } from './GlowingWaveVisualizer';
import { LiquidGlassButton } from './LiquidGlassButton';

export type StageActivityMode = 'idle' | 'loaded' | 'playing' | 'converting' | 'sweeping';
export type MobileStageSection = 'stage' | 'mixer' | 'all';

interface AcousticStageMonitorProps {
  channels: ChannelConfig[];
  liveLevelsRef: React.MutableRefObject<ChannelLevels>;
  energyProfile: TrackEnergyFrame[];
  activityMode: StageActivityMode;
  spatialMode?: ExportFormat;
  selectedChannel: ChannelId;
  activeSweepChannel: ChannelId | null;
  mobileSection?: MobileStageSection;
  onSelectChannel: (id: ChannelId) => void;
  onUpdateGain: (id: ChannelId, gainDb: number) => void;
  onToggleMute: (id: ChannelId) => void;
  onToggleSolo: (id: ChannelId) => void;
  onTriggerCalibrationTone: (id: ChannelId) => void;
  onRunSweep: () => void;
  onResetChannels: () => void;
}

const MODE_LABELS: Record<StageActivityMode, string> = {
  idle: 'Standby · Load audio to activate',
  loaded: 'Track Loaded · Console Ready',
  playing: 'Live Playback · Audio Reactive',
  converting: 'Encoding 5.1 AC3 · Active Matrix',
  sweeping: 'Channel Calibration Sweep',
};

export function AcousticStageMonitor({
  channels,
  liveLevelsRef,
  energyProfile,
  activityMode,
  spatialMode = 'ac3',
  selectedChannel,
  activeSweepChannel,
  mobileSection = 'all',
  onSelectChannel,
  onUpdateGain,
  onToggleMute,
  onToggleSolo,
  onTriggerCalibrationTone,
  onRunSweep,
  onResetChannels,
}: AcousticStageMonitorProps) {
  const effectiveGains = useMemo(() => computeEffectiveChannelGains(channels), [channels]);
  const [resetRotated, setResetRotated] = useState(false);

  const handleSelectSpeaker = useCallback(
    (id: ChannelId) => {
      onSelectChannel(id);
      onTriggerCalibrationTone(id);
    },
    [onSelectChannel, onTriggerCalibrationTone],
  );

  const stageSectionRef = useRef<HTMLElement | null>(null);
  const meterRefs = useRef<Partial<Record<ChannelId, HTMLDivElement | null>>>({});
  const smoothedRef = useRef<Record<ChannelId, number>>({
    FL: 0,
    FR: 0,
    C: 0,
    LFE: 0,
    SL: 0,
    SR: 0,
  });
  const lastRenderedRef = useRef<Record<ChannelId, number>>({
    FL: -1,
    FR: -1,
    C: -1,
    LFE: -1,
    SL: -1,
    SR: -1,
  });
  const ringRefs = useRef<SpeakerRingRefs>({
    coreRing: { FL: null, FR: null, C: null, LFE: null, SL: null, SR: null },
    coreGlow: { FL: null, FR: null, C: null, LFE: null, SL: null, SR: null },
    driverCone: { FL: null, FR: null, C: null, LFE: null, SL: null, SR: null },
    auxGlow: { FL: null, FR: null, C: null, LFE: null, SL: null, SR: null },
    waveAura: { FL: null, FR: null, C: null, LFE: null, SL: null, SR: null },
    speakerCabinet: { FL: null, FR: null, C: null, LFE: null, SL: null, SR: null },
    lfePortGlow: null,
    lfeCabinet: null,
    lfeOuterGlow: null,
  });

  const stateRef = useRef({
    channels,
    effectiveGains,
    energyProfile,
    activityMode,
    spatialMode,
    selectedChannel,
    activeSweepChannel,
  });
  stateRef.current = {
    channels,
    effectiveGains,
    energyProfile,
    activityMode,
    spatialMode,
    selectedChannel,
    activeSweepChannel,
  };

  useEffect(() => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let lastNow = performance.now();
    let lastFramePaint = 0;
    let isInViewport = true;

    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined' && stageSectionRef.current
        ? new IntersectionObserver(
            (entries) => {
              const entry = entries[0];
              if (!entry) return;
              isInViewport = entry.isIntersecting;
              const { activityMode: curMode } = stateRef.current;
              const shouldRun =
                (curMode === 'playing' || curMode === 'converting' || curMode === 'sweeping') &&
                !reducedMotion;
              if (isInViewport && shouldRun && !rafId) {
                lastNow = performance.now();
                rafId = requestAnimationFrame((ts) => applyVisualFrame(ts, true));
              } else if (!isInViewport && rafId) {
                cancelAnimationFrame(rafId);
                rafId = 0;
              }
            },
            { threshold: 0.01 },
          )
        : null;
    if (stageSectionRef.current) {
      intersectionObserver?.observe(stageSectionRef.current);
    }

    const applyVisualFrame = (now: number, force = false) => {
      const {
        channels: curChannels,
        effectiveGains: gains,
        energyProfile: profile,
        activityMode: mode,
        spatialMode: curSpatialMode,
        activeSweepChannel: sweepCh,
      } = stateRef.current;

      if (!isInViewport) {
        rafId = 0;
        return;
      }

      if (!force && now - lastFramePaint < 24) {
        if ((mode === 'playing' || mode === 'converting' || mode === 'sweeping') && !reducedMotion) {
          rafId = requestAnimationFrame((ts) => applyVisualFrame(ts, false));
        } else {
          rafId = 0;
        }
        return;
      }
      lastFramePaint = now;

      const dt = Math.min(0.05, Math.max(0.008, (now - lastNow) * 0.001));
      lastNow = now;
      const frameNorm = dt * 60;
      const t = now * 0.001;
      let currentLevels: ChannelLevels = ZERO_LEVELS;

      if (mode === 'playing') {
        currentLevels = liveLevelsRef.current;
      } else if (mode === 'sweeping' && sweepCh) {
        const sweepPulse = reducedMotion ? 0.9 : 0.8 + 0.2 * Math.sin(t * 14);
        currentLevels = {
          FL: sweepCh === 'FL' ? sweepPulse : 0.05,
          FR: sweepCh === 'FR' ? sweepPulse : 0.05,
          C: sweepCh === 'C' ? sweepPulse : 0.05,
          LFE: sweepCh === 'LFE' ? Math.min(1, sweepPulse + 0.06) : 0.05,
          SL: sweepCh === 'SL' ? sweepPulse : 0.05,
          SR: sweepCh === 'SR' ? sweepPulse : 0.05,
          lfeBeat: sweepCh === 'LFE' ? Math.min(1, sweepPulse + 0.06) : 0.05,
        };
      } else if (mode === 'loaded') {
        currentLevels = ZERO_LEVELS;
      } else if (mode === 'converting') {
        const beatWave = reducedMotion
          ? 0.6
          : Math.pow(0.5 + 0.5 * Math.sin(t * Math.PI * 2.2), 2);
        if ((curSpatialMode === '8d-spatial' || curSpatialMode === '8d-51-ac3') && !reducedMotion) {
          const progress = (t * 0.125) % 1.0;
          const azimuthDeg = get8dAzimuthDegrees(progress);
          const computeProximity = (targetDeg: number, aperture = 65): number => {
            const diff = Math.abs(wrapAzimuth180(azimuthDeg - targetDeg));
            if (diff >= aperture) return 0;
            const norm = diff / aperture;
            return Math.pow(Math.cos(norm * Math.PI * 0.5), 2);
          };
          const wC = computeProximity(0, 65);
          const wFL = computeProximity(-30, 65);
          const wSL = computeProximity(-110, 75);
          const wSR = computeProximity(110, 75);
          const wFR = computeProximity(30, 65);

          currentLevels = {
            FL: 0.18 + 0.78 * wFL,
            FR: 0.18 + 0.78 * wFR,
            C: 0.18 + 0.8 * wC,
            LFE: 0.42 + 0.48 * beatWave,
            SL: 0.18 + 0.78 * wSL,
            SR: 0.18 + 0.78 * wSR,
            lfeBeat: 0.78 * beatWave,
            orbitAngleDeg: wrapAzimuth360(azimuthDeg),
          };
        } else if (profile.length > 0) {
          const idx = Math.floor((t * 12) % profile.length);
          const frame = profile[idx];
          currentLevels = {
            FL: Math.min(1, frame.FL * 0.92),
            FR: Math.min(1, frame.FR * 0.92),
            C: Math.min(1, frame.C * 0.92),
            LFE: Math.min(1, frame.LFE * 0.94 + beatWave * 0.28),
            SL: Math.min(1, frame.SL * 0.9),
            SR: Math.min(1, frame.SR * 0.9),
            lfeBeat: Math.min(1, Math.max(frame.lfeBeat * 0.96, beatWave * 0.82)),
          };
        } else {
          currentLevels = {
            FL: 0.56,
            FR: 0.56,
            C: 0.52,
            LFE: 0.48 + 0.44 * beatWave,
            SL: 0.48,
            SR: 0.48,
            lfeBeat: 0.78 * beatWave,
          };
        }
      }

      const smoothed = smoothedRef.current;
      const lastRendered = lastRenderedRef.current;
      const isInactive = mode === 'idle' || mode === 'loaded';

      for (const ch of curChannels) {
        const gain = gains[ch.id];
        const muted = gain <= 0.001;
        const isLfe = ch.id === 'LFE';

        const raw = isInactive
          ? 0
          : isLfe
            ? currentLevels.lfeBeat * 0.68 + currentLevels.LFE * 0.32
            : currentLevels[ch.id] ?? 0;
        const target =
          muted || isInactive
            ? 0
            : Math.min(
                0.98,
                raw * (isLfe ? Math.min(1.26, Math.max(0.12, gain)) : Math.min(1.35, Math.max(0.12, gain))),
              );

        const prev = smoothed[ch.id];
        const attackRate = Math.min(1, (isLfe ? 0.84 : 0.7) * frameNorm);
        const releaseRate = Math.min(1, (isLfe ? 0.24 : 0.26) * frameNorm);
        const nextSmooth = isInactive
          ? 0
          : target >= prev
            ? prev + (target - prev) * attackRate
            : prev + (target - prev) * releaseRate;
        smoothed[ch.id] = muted || isInactive ? 0 : Math.max(0, Math.min(1, nextSmooth));

        const smoothE = smoothed[ch.id];
        const activeE = isInactive
          ? 0
          : isLfe
            ? Math.min(1, smoothE * 0.78 + Math.pow(smoothE, 1.32) * 0.22)
            : smoothE;

        const responsiveE =
          isInactive || muted ? 0 : Math.min(1, Math.pow(activeE, 0.68) * 1.15);

        const quantized = muted || isInactive ? (muted ? -0.5 : 0) : Math.round(responsiveE * 200) / 200;
        // Keep smooth cabinet shake animating continuously while sound hits LFE or active small speakers
        const needsShakeFrame = !muted && !isInactive && !reducedMotion && responsiveE > (isLfe ? 0.06 : 0.14);
        if (!force && !needsShakeFrame && lastRendered[ch.id] === quantized) {
          continue;
        }
        lastRendered[ch.id] = quantized;

        const meterEl = meterRefs.current[ch.id];
        if (meterEl) {
          const meterScale = isInactive || muted ? 0 : Math.min(0.96, activeE);
          meterEl.style.transform = `scaleX(${meterScale.toFixed(3)})`;
        }

        const coreRing = ringRefs.current.coreRing[ch.id];
        if (coreRing) {
          if (muted) {
            coreRing.style.opacity = '0.16';
            if (isLfe) coreRing.style.transform = 'scale3d(1, 1, 1)';
          } else if (isLfe) {
            // Preserve LFE reactive ring scaling exactly as before
            const ringScale = reducedMotion ? 1 : 1 + responsiveE * 0.25;
            coreRing.style.transform = `scale3d(${ringScale.toFixed(3)}, ${ringScale.toFixed(3)}, 1)`;
            coreRing.style.opacity = Math.min(1, 0.42 + responsiveE * 0.58).toFixed(2);
          } else {
            // Small speakers: ring stays 100% stationary — ONLY lights up to sound!
            coreRing.style.opacity = Math.min(1, 0.36 + responsiveE * 0.64).toFixed(2);
          }
        }

        const coreGlow = ringRefs.current.coreGlow[ch.id];
        if (coreGlow) {
          if (muted || isInactive || responsiveE <= 0.02 || reducedMotion) {
            coreGlow.style.opacity = '0';
            if (isLfe) coreGlow.style.transform = 'scale3d(0.75, 0.75, 1)';
          } else if (isLfe) {
            const glowScale = 0.75 + responsiveE * 0.48;
            coreGlow.style.transform = `scale3d(${glowScale.toFixed(3)}, ${glowScale.toFixed(3)}, 1)`;
            coreGlow.style.opacity = Math.min(0.96, responsiveE * 0.96).toFixed(2);
          } else {
            // Small speakers: inner glow brightens smoothly without resizing
            coreGlow.style.opacity = Math.min(0.95, responsiveE * 0.95).toFixed(2);
          }
        }

        const coneEl = ringRefs.current.driverCone[ch.id];
        if (coneEl && isLfe) {
          const excursion = muted || reducedMotion ? 1 : 1 + responsiveE * 0.18;
          coneEl.style.transform =
            excursion <= 1.002
              ? 'scale3d(1, 1, 1)'
              : `scale3d(${excursion.toFixed(3)}, ${excursion.toFixed(3)}, 1)`;
        }

        // Small speakers: light up secondary LEDs + backlight glow behind cabinet + subtle micro-shake
        if (!isLfe) {
          const auxEl = ringRefs.current.auxGlow[ch.id];
          if (auxEl) {
            auxEl.style.opacity =
              muted || isInactive || responsiveE <= 0.03
                ? '0'
                : Math.min(0.95, Math.pow(responsiveE, 0.85) * 0.95).toFixed(2);
          }

          const auraEl = ringRefs.current.waveAura[ch.id];
          if (auraEl) {
            if (muted || isInactive || responsiveE <= 0.04 || reducedMotion) {
              auraEl.style.opacity = '0';
              auraEl.style.transform = 'scale3d(0.92, 0.92, 1)';
            } else {
              const auraScale = 0.95 + responsiveE * 0.12;
              auraEl.style.transform = `scale3d(${auraScale.toFixed(3)}, ${auraScale.toFixed(3)}, 1)`;
              auraEl.style.opacity = Math.min(0.94, Math.pow(responsiveE, 0.98) * 1.02).toFixed(2);
            }
          }

          const cabEl = ringRefs.current.speakerCabinet[ch.id];
          if (cabEl) {
            if (muted || isInactive || responsiveE <= 0.12 || reducedMotion) {
              cabEl.style.transform = 'translate3d(0, 0, 0)';
            } else {
              // Subtle light micro-shake (significantly gentler than the big LFE sub)
              const phaseShift = ch.id === 'FR' ? 1.7 : ch.id === 'SL' ? 3.1 : ch.id === 'SR' ? 4.4 : ch.id === 'C' ? 0.9 : 0;
              const shakeAmp = Math.pow(responsiveE, 1.35) * 1.45;
              const dx = Math.sin(t * 70 + phaseShift) * shakeAmp;
              const dy = Math.cos(t * 86 + phaseShift) * (shakeAmp * 0.42);
              cabEl.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`;
            }
          }
        }

        if (isLfe) {
          const portGlow = ringRefs.current.lfePortGlow;
          if (portGlow) {
            if (muted || isInactive || responsiveE <= 0.04 || reducedMotion) {
              portGlow.style.opacity = '0';
              portGlow.style.transform = 'scale3d(0.8, 0.8, 1)';
            } else {
              const portScale = 0.8 + responsiveE * 0.95;
              portGlow.style.transform = `scale3d(${portScale.toFixed(3)}, ${portScale.toFixed(3)}, 1)`;
              portGlow.style.opacity = Math.min(0.94, responsiveE * 0.92).toFixed(2);
            }
          }

          // Bass-reactive outer emerald aura around the subwoofer enclosure & floor
          const outerGlow = ringRefs.current.lfeOuterGlow;
          if (outerGlow) {
            if (muted || isInactive || responsiveE <= 0.04 || reducedMotion) {
              outerGlow.style.opacity = '0';
              outerGlow.style.transform = 'scale3d(0.92, 0.92, 1)';
            } else {
              const outerScale = 0.94 + responsiveE * 0.14;
              outerGlow.style.transform = `scale3d(${outerScale.toFixed(3)}, ${outerScale.toFixed(3)}, 1)`;
              outerGlow.style.opacity = Math.min(0.96, Math.pow(responsiveE, 1.05) * 1.04).toFixed(2);
            }
          }

          // Punchy damped cabinet micro-shake driven strictly by bass hits
          const lfeCab = ringRefs.current.lfeCabinet;
          if (lfeCab) {
            if (muted || isInactive || responsiveE <= 0.06 || reducedMotion) {
              lfeCab.style.transform = 'translate3d(0, 0, 0)';
            } else {
              const shakeAmp = Math.pow(responsiveE, 1.25) * 3.8;
              const dx = Math.sin(t * 76) * shakeAmp;
              const dy = Math.cos(t * 92) * (shakeAmp * 0.52);
              lfeCab.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`;
            }
          }
        }
      }

      if (
        isInViewport &&
        (mode === 'playing' || mode === 'converting' || mode === 'sweeping') &&
        !reducedMotion
      ) {
        rafId = requestAnimationFrame((ts) => applyVisualFrame(ts, false));
      } else {
        rafId = 0;
      }
    };

    applyVisualFrame(performance.now(), true);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      intersectionObserver?.disconnect();
    };
  }, [activityMode, activeSweepChannel, liveLevelsRef]);

  useEffect(() => {
    if (activityMode !== 'idle' && activityMode !== 'loaded') return;
    for (const ch of channels) {
      const muted = effectiveGains[ch.id] <= 0.001;
      const coreRing = ringRefs.current.coreRing[ch.id];
      if (coreRing) {
        if (ch.id === 'LFE') coreRing.style.transform = 'scale3d(1, 1, 1)';
        coreRing.style.opacity = muted ? '0.16' : ch.id === 'LFE' ? '0.42' : '0.38';
      }
      const coreGlow = ringRefs.current.coreGlow[ch.id];
      if (coreGlow) {
        coreGlow.style.opacity = '0';
        if (ch.id === 'LFE') coreGlow.style.transform = 'scale3d(0.75, 0.75, 1)';
      }
      const coneEl = ringRefs.current.driverCone[ch.id];
      if (coneEl && ch.id === 'LFE') {
        coneEl.style.transform = 'scale3d(1, 1, 1)';
      }
      const auxEl = ringRefs.current.auxGlow[ch.id];
      if (auxEl) {
        auxEl.style.opacity = '0';
      }
      const auraEl = ringRefs.current.waveAura[ch.id];
      if (auraEl) {
        auraEl.style.opacity = '0';
        auraEl.style.transform = 'scale3d(0.92, 0.92, 1)';
      }
      const cabEl = ringRefs.current.speakerCabinet[ch.id];
      if (cabEl) {
        cabEl.style.transform = 'translate3d(0, 0, 0)';
      }
      const meterEl = meterRefs.current[ch.id];
      if (meterEl) {
        meterEl.style.transform = 'scaleX(0)';
      }
    }
    if (ringRefs.current.lfePortGlow) {
      ringRefs.current.lfePortGlow.style.opacity = '0';
      ringRefs.current.lfePortGlow.style.transform = 'scale3d(0.8, 0.8, 1)';
    }
    if (ringRefs.current.lfeOuterGlow) {
      ringRefs.current.lfeOuterGlow.style.opacity = '0';
      ringRefs.current.lfeOuterGlow.style.transform = 'scale3d(0.92, 0.92, 1)';
    }
    if (ringRefs.current.lfeCabinet) {
      ringRefs.current.lfeCabinet.style.transform = 'translate3d(0, 0, 0)';
    }
  }, [activityMode, channels, effectiveGains]);

  const showStageOnMobile = mobileSection === 'all' || mobileSection === 'stage';
  const showMixerOnMobile = mobileSection === 'all' || mobileSection === 'mixer';
  const activeChannelObj = channels.find((c) => c.id === selectedChannel) ?? channels[0];

  const renderChannelRow = (ch: ChannelConfig) => {
    const isMuted = effectiveGains[ch.id] <= 0.001;
    const isSelected = selectedChannel === ch.id;
    const isSwept = activeSweepChannel === ch.id;
    const isLfe = ch.id === 'LFE';
    const isCenter = ch.id === 'C';
    const isSurround = ch.id === 'SL' || ch.id === 'SR';

    const badgeClass = isLfe
      ? isSelected || isSwept
        ? 'hardware-badge-lfe-active text-indigo-100'
        : 'hardware-badge-lfe text-indigo-300'
      : isCenter
        ? isSelected || isSwept
          ? 'hardware-badge-amber-active text-amber-100'
          : 'hardware-badge-amber text-amber-300'
        : isSurround
          ? isSelected || isSwept
            ? 'hardware-badge-violet-active text-purple-100'
            : 'hardware-badge-violet text-purple-300'
          : isSelected || isSwept
            ? 'hardware-badge-active text-sky-100'
            : 'hardware-badge text-sky-300';

    const meterGradientClass = isLfe
      ? 'bg-gradient-to-r from-indigo-500 via-indigo-400 to-violet-300'
      : isCenter
        ? 'bg-gradient-to-r from-amber-600 via-amber-400 to-yellow-200'
        : isSurround
          ? 'bg-gradient-to-r from-purple-600 via-purple-400 to-fuchsia-300'
          : 'bg-gradient-to-r from-sky-600 via-sky-400 to-cyan-200';

    const sliderToneClass = isLfe
      ? 'studio-slider-lfe'
      : isCenter
        ? 'studio-slider-amber'
        : isSurround
          ? 'studio-slider-violet'
          : '';

    const safeGainDb = clampGainDb(ch.gainDb);
    const sliderFillPct = Math.max(
      0,
      Math.min(100, ((safeGainDb - MIN_GAIN_DB) / (MAX_GAIN_DB - MIN_GAIN_DB)) * 100),
    );
    const sliderStyle = {
      '--slider-pct': `${sliderFillPct.toFixed(1)}%`,
    } as CSSProperties;

    const dbToneClass =
      Math.abs(safeGainDb) > 0.05
        ? isLfe
          ? 'text-indigo-300'
          : isCenter
            ? 'text-amber-300'
            : isSurround
              ? 'text-purple-300'
              : 'text-sky-300'
        : 'text-slate-300';

    return (
      <div
        key={ch.id}
        data-testid={`channel-card-${ch.id}`}
        style={{ contain: 'layout style' }}
        className={`p-3.5 sm:p-4 flex flex-col gap-3 min-w-0 w-full rounded-xl border transition-colors duration-150 ${
          isSelected || isSwept
            ? 'bg-[#121638]/92 border-sky-400/55 shadow-[0_0_18px_-6px_rgba(139,92,246,0.4)]'
            : 'bg-[#080b1c]/84 border-indigo-400/18 hover:border-violet-400/45 hover:bg-[#0e132e]/88'
        }`}
      >
        {/* Channel Identity + Tactile 44px M/S/Tone Controls */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <button
            type="button"
            onClick={() => {
              onSelectChannel(ch.id);
              onTriggerCalibrationTone(ch.id);
            }}
            className="flex items-center gap-2.5 text-left group cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-300 rounded-lg min-w-0 flex-1 min-h-[44px]"
          >
            <span
              className={`inline-flex items-center justify-center min-w-[2.5rem] h-9 px-2 rounded-lg font-mono text-xs font-bold tracking-wider shrink-0 transition-transform duration-150 group-hover:scale-105 ${badgeClass}`}
            >
              {ch.shortName}
            </span>

            <div className="min-w-0 flex-1">
              <span className="text-xs sm:text-[13px] font-semibold text-white block leading-tight truncate">
                {ch.label}
              </span>
              <span className="text-[11px] font-mono text-slate-400 block leading-tight mt-0.5 truncate">
                {ch.angleLabel}
              </span>
            </div>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onToggleMute(ch.id)}
              aria-label={`${ch.muted ? 'Unmute' : 'Mute'} ${ch.label}`}
              aria-pressed={ch.muted}
              className={`min-w-[40px] min-h-[40px] lg:min-w-[36px] lg:min-h-[36px] rounded-lg font-mono text-xs font-semibold flex items-center justify-center transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                ch.muted
                  ? 'hardware-btn-mute-active'
                  : 'hardware-btn text-slate-200 hover:text-white'
              }`}
            >
              M
            </button>
            <button
              type="button"
              onClick={() => onToggleSolo(ch.id)}
              aria-label={`${ch.solo ? 'Unsolo' : 'Solo'} ${ch.label}`}
              aria-pressed={ch.solo}
              className={`min-w-[40px] min-h-[40px] lg:min-w-[36px] lg:min-h-[36px] rounded-lg font-mono text-xs font-semibold flex items-center justify-center transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                ch.solo
                  ? 'hardware-btn-solo-active'
                  : 'hardware-btn text-slate-200 hover:text-white'
              }`}
            >
              S
            </button>
            <button
              type="button"
              onClick={() => onTriggerCalibrationTone(ch.id)}
              aria-label={`Announce channel name for ${ch.label}`}
              className="hardware-btn min-w-[40px] min-h-[40px] lg:min-w-[36px] lg:min-h-[36px] rounded-lg text-cyan-300 hover:text-white flex items-center justify-center cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-300"
            >
              {isMuted ? (
                <VolumeX className="w-4 h-4 text-slate-400" aria-hidden="true" />
              ) : (
                <Volume2 className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* GPU-Composited Signal Level Meter */}
        <div
          className="relative w-full h-2 rounded-full bg-[#07090E] overflow-hidden border border-white/[0.06]"
          aria-hidden="true"
          data-testid={`channel-meter-${ch.id}`}
        >
          <div
            ref={(el) => {
              meterRefs.current[ch.id] = el;
            }}
            className={`w-full h-full rounded-full origin-left will-change-transform ${meterGradientClass}`}
            style={{ transform: 'scaleX(0)' }}
          />
          {/* Subtle hardware PPM tick overlay */}
          <div
            className="pointer-events-none absolute inset-0 opacity-45"
            style={{
              backgroundImage:
                'repeating-linear-gradient(90deg, transparent 0px, transparent 10px, rgba(7, 9, 14, 0.85) 10px, rgba(7, 9, 14, 0.85) 12px)',
            }}
          />
        </div>

        {/* Gain Fader Row */}
        <div
          className="flex items-center gap-3 min-w-0 w-full"
          data-testid={`channel-slider-row-${ch.id}`}
        >
          <label htmlFor={`gain-${ch.id}`} className="sr-only">
            {ch.label} Gain in decibels
          </label>
          <input
            id={`gain-${ch.id}`}
            type="range"
            min={MIN_GAIN_DB}
            max={MAX_GAIN_DB}
            step={0.5}
            value={safeGainDb}
            style={sliderStyle}
            title="Drag to adjust gain · Double-click to reset to 0.0 dB"
            onChange={(e) => {
              const nextVal = Number(e.target.value);
              if (Number.isFinite(nextVal)) {
                onUpdateGain(ch.id, nextVal);
              }
            }}
            onDoubleClick={() => onUpdateGain(ch.id, 0)}
            className={`studio-slider flex-1 min-w-0 w-full ${sliderToneClass}`}
          />
          <button
            type="button"
            onClick={() => onUpdateGain(ch.id, 0)}
            aria-label={`Reset ${ch.label} gain to 0 dB (current ${safeGainDb.toFixed(1)} dB)`}
            title={safeGainDb !== 0 ? 'Tap to reset gain to 0.0 dB' : 'Channel gain at 0.0 dB'}
            className={`font-mono text-xs tabular-nums min-w-[4.4rem] min-h-[36px] text-right shrink-0 whitespace-nowrap rounded-md px-1.5 hover:bg-white/[0.06] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-300 ${dbToneClass}`}
          >
            {safeGainDb > 0 ? `+${safeGainDb.toFixed(1)}` : safeGainDb.toFixed(1)} dB
          </button>
        </div>
      </div>
    );
  };

  return (
    <section
      ref={stageSectionRef}
      id="stage-monitor"
      aria-label="Acoustic Stage Monitor"
      className="glass-panel-stage scroll-mt-20 rounded-2xl flex flex-col w-full min-w-0 max-w-full overflow-hidden"
      data-testid="acoustic-stage-monitor"
      data-activity-mode={activityMode}
    >
      {/* Luminous Top Rim Accent */}
      <div
        aria-hidden="true"
        className="h-[2px] w-full bg-gradient-to-r from-violet-500/45 via-sky-300/90 to-emerald-400/75"
      />

      {/* Stage Console Header */}
      <div className="p-4 sm:px-5 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-sky-300/20 bg-gradient-to-r from-violet-500/[0.11] via-sky-500/[0.06] to-emerald-500/[0.08] min-w-0">
        <div className="min-w-0 flex-1 flex items-start gap-2.5">
          <span
            aria-hidden="true"
            className="mt-1 w-1.5 h-8 rounded-full bg-gradient-to-b from-sky-300 via-violet-400 to-emerald-400 shadow-[0_0_12px_rgba(56,189,248,0.65)] shrink-0"
          />
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-base sm:text-lg font-bold text-white tracking-tight">
              {mobileSection === 'mixer' ? '6-Channel Mixer Matrix' : 'Acoustic Stage Monitor'}
            </h2>
            <p className="text-xs text-slate-300 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <span className="whitespace-nowrap">3D 5.1 Home Theater Stage</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-sky-300 break-words">
                {activityMode === 'converting'
                  ? spatialMode === '8d-51-ac3'
                    ? 'Encoding 5.1 8D AC3 · Speaker Orbit'
                    : spatialMode === '8d-spatial'
                      ? 'Encoding 8D Spatial · Clockwise Orbit'
                      : spatialMode === 'dts'
                        ? 'Encoding 5.1 DTS · Active Matrix'
                        : 'Encoding 5.1 AC3 · Active Matrix'
                  : MODE_LABELS[activityMode]}
              </span>
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:flex items-center gap-2 shrink-0 w-full sm:w-auto">
          <LiquidGlassButton
            pill
            variant={activeSweepChannel ? 'tint-emerald' : 'clear'}
            onClick={onRunSweep}
            className="px-4 py-2 min-h-[44px] lg:min-h-[40px] text-xs font-semibold cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-sky-300"
          >
            <Radio className="w-3.5 h-3.5 text-emerald-300 shrink-0" aria-hidden="true" />
            <span className="truncate">{activeSweepChannel ? `Sweeping ${activeSweepChannel}` : 'Channel Sweep'}</span>
          </LiquidGlassButton>

          <LiquidGlassButton
            pill
            variant="clear"
            onClick={() => {
              setResetRotated(true);
              window.setTimeout(() => setResetRotated(false), 320);
              onResetChannels();
            }}
            aria-label="Reset all 6 channel gains, mutes, and solos"
            className="px-4 py-2 min-h-[44px] lg:min-h-[40px] text-xs font-semibold cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-sky-300"
          >
            <RotateCcw
              className={`w-3.5 h-3.5 text-slate-200 shrink-0 transition-transform duration-300 ${
                resetRotated ? '-rotate-180' : ''
              }`}
              aria-hidden="true"
            />
            <span>Reset</span>
          </LiquidGlassButton>
        </div>
      </div>

      {/* 3D Acoustic Stage + Spectrum Analyzer */}
      <div
        className={`${
          showStageOnMobile ? 'flex' : 'hidden lg:flex'
        } flex-col gap-3.5 p-4 sm:p-5 border-b border-indigo-400/18 min-w-0`}
      >
        <SpeakerStage3D
          channels={channels}
          effectiveGains={effectiveGains}
          selectedChannel={selectedChannel}
          activeSweepChannel={activeSweepChannel}
          isAudioActive={
            activityMode === 'playing' ||
            activityMode === 'converting' ||
            activityMode === 'sweeping'
          }
          isPlaying={activityMode === 'playing'}
          spatialMode={spatialMode}
          ringRefs={ringRefs}
          onSelectSpeaker={handleSelectSpeaker}
        />

        <GlowingWaveVisualizer
          liveLevelsRef={liveLevelsRef}
          energyProfile={energyProfile}
          activityMode={activityMode}
        />

        {/* Mobile Quick Trim for the Speaker Selected on 3D Stage */}
        {mobileSection === 'stage' && activeChannelObj && (
          <div className="lg:hidden pt-1 border-t border-white/[0.07]">
            <p className="text-[11px] font-mono text-slate-400 px-1 pt-2">
              Selected Speaker Trim · Tap any speaker above to switch
            </p>
            {renderChannelRow(activeChannelObj)}
          </div>
        )}
      </div>

      {/* 6-Channel Precision Mixer Matrix */}
      <div
        id="mixer-matrix"
        style={{ contain: 'layout style' }}
        className={`${
          showMixerOnMobile ? 'grid' : 'hidden lg:grid'
        } scroll-mt-20 grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 sm:p-4 w-full min-w-0`}
      >
        {channels.map((ch) => renderChannelRow(ch))}
      </div>
    </section>
  );
}
