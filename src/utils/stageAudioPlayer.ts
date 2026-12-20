import type { ChannelConfig, ChannelId, ExportFormat, UpmixProfile } from './audioTypes';
import { parseAudioHeaderBytes } from './audioHeader';
import {
  computeBassBeatIntensity,
  computeEffectiveChannelGains,
  DISCRETE_51_CHANNEL_INDEX,
  get8dAzimuthDegrees,
  wrapAzimuth180,
  wrapAzimuth360,
} from './channelMath';
import { CHANNEL_VOICE_AUDIO_URLS } from './channelVoice';
import { extractLogFrequencyBands, STUDIO_BAND_COUNT } from './waveMath';

export type ChannelLevels = Record<ChannelId, number> & {
  lfeBeat: number;
  orbitAngleDeg?: number;
  spectrum?: Float32Array;
};

export const ZERO_LEVELS: ChannelLevels = {
  FL: 0,
  FR: 0,
  C: 0,
  LFE: 0,
  SL: 0,
  SR: 0,
  lfeBeat: 0,
};

export interface LoadedTrackStreamInfo {
  durationSec: number;
  sampleRate: number;
  sourceChannels: number;
  previewSupported?: boolean;
}

interface BusNodes {
  FL: GainNode;
  FR: GainNode;
  C: GainNode;
  LFE: GainNode;
  SL: GainNode;
  SR: GainNode;
}

interface BiquadMatrixRefs {
  centerMatrixGain: GainNode;
  centerSoloDirectGain: GainNode;
  centerLowSum: GainNode;
  centerAirSum: GainNode;
  vocalCancelGain: GainNode;
  lowCenterTrim: GainNode;
  airCenterTrim: GainNode;
  surrMidCancel: GainNode;
  slMix: GainNode;
  srMix: GainNode;
  slLp: BiquadFilterNode;
  srLp: BiquadFilterNode;
  slDelay: DelayNode;
  srDelay: DelayNode;
  ambienceInputGain: GainNode;
  ambienceInputGainR: GainNode;
  slAmbienceGain: GainNode;
  srAmbienceGain: GainNode;
  ambFbL: GainNode;
  ambFbR: GainNode;
}

export class StageAudioPlayer {
  private ctx: AudioContext | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private mediaSource: MediaElementAudioSourceNode | null = null;
  private objectUrl: string | null = null;
  private loadNonce = 0;

  private trackDurationSec = 0;
  private trackSampleRate = 48000;
  private trackChannels = 2;
  private hasLoadedTrack = false;

  private busGains: BusNodes | null = null;
  private biquadRefs: BiquadMatrixRefs | null = null;
  private leftAnalyser: AnalyserNode | null = null;
  private rightAnalyser: AnalyserNode | null = null;
  private lowAnalyser: AnalyserNode | null = null;
  private centerAnalyser: AnalyserNode | null = null;
  private slAnalyser: AnalyserNode | null = null;
  private srAnalyser: AnalyserNode | null = null;
  private spectrumAnalyser: AnalyserNode | null = null;

  // Real-time Web Audio 8D Binaural rotation nodes
  private binauralPanNode: StereoPannerNode | null = null;
  private binauralPinnaFilter: BiquadFilterNode | null = null;
  private binauralDelayL: DelayNode | null = null;
  private binauralDelayR: DelayNode | null = null;

  // Active downstream graph tracking for seamless format switches & clean shutdown
  private activeMasterSum: GainNode | null = null;
  private activeCleanupNodes: AudioNode[] = [];
  private workletNode: AudioWorkletNode | null = null;
  private usingWorkletGraph = false;
  private loadedWorkletCtx: WeakSet<AudioContext> = new WeakSet();
  private workletLoadPromise: Promise<boolean> | null = null;
  private graphBuiltForFormat: ExportFormat | null = null;
  private graphBuiltForChannels = 0;
  private graphBuiltForDiscreteOut = false;

  private readonly handleDeviceChange = () => {
    if (!this.ctx || this.ctx.state === 'closed' || !this.mediaSource || !this.activeMasterSum) {
      return;
    }
    const maxDestCh = this.ctx.destination.maxChannelCount || 2;
    const shouldDiscrete = maxDestCh >= 6;
    if (shouldDiscrete !== this.graphBuiltForDiscreteOut) {
      this.rebuildSpatialGraph(this.ctx);
    }
  };
  private deviceChangeBound = false;

  private rafId: number | null = null;
  private isPlaying = false;
  private bassMovingAvg = 0;
  private bassBeatState = 0;

  // Reusable analyser buffers cleared to silence whenever playback stops or pauses
  private readonly bufL = new Uint8Array(new ArrayBuffer(512));
  private readonly bufR = new Uint8Array(new ArrayBuffer(512));
  private readonly bufCenter = new Uint8Array(new ArrayBuffer(512));
  private readonly bufSL = new Uint8Array(new ArrayBuffer(512));
  private readonly bufSR = new Uint8Array(new ArrayBuffer(512));
  private readonly bufLowTime = new Uint8Array(new ArrayBuffer(2048));
  private readonly bufLowFreq = new Uint8Array(new ArrayBuffer(1024));
  private readonly bufSpectrumFreq = new Uint8Array(new ArrayBuffer(1024));
  private readonly spectrumBands = new Float32Array(STUDIO_BAND_COUNT);

  private channels: ChannelConfig[] = [];
  private upmixProfile: UpmixProfile = 'cinema-pro';
  private exportFormat: ExportFormat = 'ac3';
  private orbitPeriodSec = 8.0;
  private orbitPhaseBase = 0;
  private orbitPhaseRefTime = 0;

  private onLevelsCallback?: (levels: ChannelLevels) => void;
  private onTimeCallback?: (currentSec: number, playing: boolean) => void;
  private onOrbitAngleCallback?: (angleDeg: number) => void;
  private onLoadStateCallback?: (loading: boolean, statusText?: string) => void;

  // Spoken English calibration voice cache & active playback tracking
  private voiceBuffers: Partial<Record<ChannelId, AudioBuffer>> = {};
  private voiceLoadPromises: Partial<Record<ChannelId, Promise<AudioBuffer | null>>> = {};
  private calibrationToken = 0;
  private calibrationStopFn: (() => void) | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (!this.deviceChangeBound && typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', this.handleDeviceChange);
      this.deviceChangeBound = true;
    }
    return this.ctx;
  }

  private async ensureWorkletLoaded(ctx: AudioContext): Promise<boolean> {
    if (this.loadedWorkletCtx.has(ctx)) {
      return true;
    }
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      return false;
    }
    if (!this.workletLoadPromise) {
      this.workletLoadPromise = import('../workers/spatialPlayback.worklet.ts?worker&url')
        .then((mod) => ctx.audioWorklet.addModule(mod.default))
        .then(() => {
          this.loadedWorkletCtx.add(ctx);
          return true;
        })
        .catch(() => false)
        .finally(() => {
          this.workletLoadPromise = null;
        });
    }
    return this.workletLoadPromise;
  }

  getOutputRoutingInfo(): {
    hardwareChannels: number;
    mode: 'discrete-5.1' | 'stereo-downmix';
    engine: 'audioworklet' | 'biquad' | '8d-binaural';
  } {
    const hwCh = this.ctx?.destination.maxChannelCount || 2;
    return {
      hardwareChannels: hwCh,
      mode: hwCh >= 6 ? 'discrete-5.1' : 'stereo-downmix',
      engine:
        this.exportFormat === '8d-spatial'
          ? '8d-binaural'
          : this.usingWorkletGraph
            ? 'audioworklet'
            : 'biquad',
    };
  }

  private ensureMediaElement(): HTMLAudioElement {
    if (!this.audioEl) {
      const el = document.createElement('audio');
      el.preload = 'metadata';
      el.crossOrigin = 'anonymous';
      el.setAttribute('playsinline', '');
      el.addEventListener('ended', () => {
        if (this.audioEl === el) {
          this.isPlaying = false;
          this.cancelMeterLoop();
          this.clearAnalyserData();
          try {
            el.currentTime = 0;
          } catch {
            // Ignore seek reset errors
          }
          this.onTimeCallback?.(0, false);
        }
      });
      this.audioEl = el;
    }
    return this.audioEl;
  }

  private ensureMediaSource(ctx: AudioContext): MediaElementAudioSourceNode {
    const el = this.ensureMediaElement();
    if (!this.mediaSource) {
      this.mediaSource = ctx.createMediaElementSource(el);
    }
    return this.mediaSource;
  }

  private revokeCurrentUrl() {
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }

  /**
   * Instantly attaches a File or Blob for streaming HTMLAudioElement playback with zero
   * full-file AudioContext.decodeAudioData buffering, reading only <= 64 KB for header specs.
   */
  async loadAudioFile(
    source: File | Blob,
    filenameHint = 'audio',
  ): Promise<LoadedTrackStreamInfo> {
    const nonce = ++this.loadNonce;
    this.stop();
    this.hasLoadedTrack = false;
    this.onLoadStateCallback?.(true, 'Initializing streaming audio pipeline...');

    // Read only the first 64 KB slice for container sample-rate/channel inspection
    let headerInfo = { sampleRate: 48000, sourceChannels: 2, durationSec: null as number | null };
    try {
      const sliceLen = Math.min(source.size, 65536);
      if (sliceLen > 0) {
        const headerBuf = await source.slice(0, sliceLen).arrayBuffer();
        if (nonce !== this.loadNonce) {
          throw new Error('Track load superseded');
        }
        headerInfo = parseAudioHeaderBytes(
          new Uint8Array(headerBuf),
          filenameHint,
          source.size,
        );
      }
    } catch (err) {
      if (nonce !== this.loadNonce) throw err;
      // Fallback safely to metadata element below
    }

    const el = this.ensureMediaElement();
    el.pause();
    this.revokeCurrentUrl();

    const nextUrl = URL.createObjectURL(source);
    this.objectUrl = nextUrl;

    let previewSupported = true;
    const metaDuration = await new Promise<number>((resolve) => {
      let settled = false;
      const cleanup = () => {
        el.removeEventListener('loadedmetadata', onMeta);
        el.removeEventListener('canplay', onCanPlay);
        el.removeEventListener('error', onErr);
        window.clearTimeout(timer);
      };

      const finishWithDuration = (dur: number, supported = true) => {
        if (settled) return;
        settled = true;
        previewSupported = supported;
        cleanup();
        resolve(dur);
      };

      const onMeta = () => {
        if (Number.isFinite(el.duration) && el.duration > 0) {
          finishWithDuration(el.duration, true);
        }
      };

      const onCanPlay = () => {
        if (Number.isFinite(el.duration) && el.duration > 0) {
          finishWithDuration(el.duration, true);
        } else {
          finishWithDuration(headerInfo.durationSec ?? 0, true);
        }
      };

      const onErr = () => {
        // Native <audio> cannot stream containers like .ac3, .dts, or .mkv on all browsers,
        // but FFmpeg WASM still decodes and converts them cleanly.
        finishWithDuration(headerInfo.durationSec ?? 0, false);
      };

      const timer = window.setTimeout(() => {
        const dur =
          Number.isFinite(el.duration) && el.duration > 0
            ? el.duration
            : (headerInfo.durationSec ?? 0);
        finishWithDuration(dur, Number.isFinite(el.duration) && el.duration > 0);
      }, 4500);

      el.addEventListener('loadedmetadata', onMeta);
      el.addEventListener('canplay', onCanPlay);
      el.addEventListener('error', onErr);

      el.src = nextUrl;
      el.load();
    });

    if (nonce !== this.loadNonce) {
      throw new Error('Track load superseded');
    }

    const resolvedDuration =
      Number.isFinite(metaDuration) && metaDuration > 0
        ? metaDuration
        : (headerInfo.durationSec ?? 0);

    this.trackDurationSec = resolvedDuration;
    this.trackSampleRate = headerInfo.sampleRate || 48000;
    this.trackChannels = Math.max(1, headerInfo.sourceChannels || 2);
    this.hasLoadedTrack = previewSupported;

    this.onLoadStateCallback?.(false);
    this.onTimeCallback?.(0, false);

    return {
      durationSec: this.trackDurationSec,
      sampleRate: this.trackSampleRate,
      sourceChannels: this.trackChannels,
      previewSupported,
    };
  }

  getTrackDurationSec(): number {
    return this.trackDurationSec;
  }

  private isCenterSoloActive(): boolean {
    const gains = computeEffectiveChannelGains(this.channels);
    if (gains.C <= 0.001) return false;
    return (
      gains.FL <= 0.001 &&
      gains.FR <= 0.001 &&
      gains.LFE <= 0.001 &&
      gains.SL <= 0.001 &&
      gains.SR <= 0.001
    );
  }

  private applyBusGains(ctx: AudioContext, busGains: BusNodes) {
    const gains = computeEffectiveChannelGains(this.channels);
    const soloCenter = this.isCenterSoloActive();
    const lfePlusCenterSolo =
      gains.C > 0.001 &&
      gains.LFE > 0.001 &&
      gains.FL <= 0.001 &&
      gains.FR <= 0.001 &&
      gains.SL <= 0.001 &&
      gains.SR <= 0.001;
    const centerScale =
      soloCenter || lfePlusCenterSolo
        ? 1.0
        : this.upmixProfile === 'direct-discrete'
          ? 0.84
          : this.upmixProfile === 'ambient-hall'
            ? 0.72
            : 0.78;
    const frontScale =
      this.upmixProfile === 'direct-discrete' ? 0.92 : this.upmixProfile === 'ambient-hall' ? 0.80 : 0.86;
    const surroundScale =
      this.upmixProfile === 'direct-discrete' ? 0.72 : this.upmixProfile === 'ambient-hall' ? 1.0 : 0.86;
    const lfeScale =
      this.upmixProfile === 'cinema-pro' ? 0.85 : this.upmixProfile === 'ambient-hall' ? 0.70 : 0.62;

    const now = ctx.currentTime;
    busGains.FL.gain.setTargetAtTime(soloCenter ? 0 : gains.FL * frontScale, now, 0.015);
    busGains.FR.gain.setTargetAtTime(soloCenter ? 0 : gains.FR * frontScale, now, 0.015);
    busGains.C.gain.setTargetAtTime(gains.C * centerScale, now, 0.015);
    busGains.LFE.gain.setTargetAtTime(soloCenter ? 0 : gains.LFE * lfeScale, now, 0.015);
    busGains.SL.gain.setTargetAtTime(soloCenter ? 0 : gains.SL * surroundScale, now, 0.015);
    busGains.SR.gain.setTargetAtTime(soloCenter ? 0 : gains.SR * surroundScale, now, 0.015);
  }

  private applyBiquadProfileParams(ctx: AudioContext, refs: BiquadMatrixRefs) {
    const now = ctx.currentTime;
    const soloCenter = this.isCenterSoloActive();
    const gains = computeEffectiveChannelGains(this.channels);
    const lfeActive =
      gains.LFE > 0.001 &&
      gains.FL <= 0.001 &&
      gains.FR <= 0.001 &&
      gains.SL <= 0.001 &&
      gains.SR <= 0.001;
    const lfePlusCenterSolo = gains.C > 0.001 && lfeActive;
    const useDryCenterSoloBus = soloCenter || lfePlusCenterSolo;

    // Dedicated dry/full-band Center sum routed INTO the shared 180 Hz LR4 HPF (centerHpf180)
    // during both single Center Solo and LFE+C multi-solo so C never turns dull or attenuated.
    refs.centerSoloDirectGain.gain.setTargetAtTime(useDryCenterSoloBus ? 1.0 : 0, now, useDryCenterSoloBus ? 0.012 : 0.004);
    refs.centerMatrixGain.gain.setTargetAtTime(useDryCenterSoloBus ? 0 : 1.0, now, useDryCenterSoloBus ? 0.012 : 0.004);

    if (this.upmixProfile === 'direct-discrete') {
      // Leak guard: exclude <175 Hz centerLowSum from Center (C) whenever LFE is active/soloed
      refs.centerLowSum.gain.setTargetAtTime(lfeActive ? 0 : 0.48, now, 0.012);
      refs.centerAirSum.gain.setTargetAtTime(0.50, now, 0.02);
      refs.vocalCancelGain.gain.setTargetAtTime(-0.78, now, 0.02);
      refs.lowCenterTrim.gain.setTargetAtTime(-0.34, now, 0.02);
      refs.airCenterTrim.gain.setTargetAtTime(-0.30, now, 0.02);
      refs.surrMidCancel.gain.setTargetAtTime(-0.94, now, 0.02);
      refs.slMix.gain.setTargetAtTime(0.88, now, 0.02);
      refs.srMix.gain.setTargetAtTime(0.88, now, 0.02);
      refs.slLp.frequency.setTargetAtTime(16000, now, 0.02);
      refs.srLp.frequency.setTargetAtTime(16000, now, 0.02);
      refs.slDelay.delayTime.setTargetAtTime(0.009, now, 0.02);
      refs.srDelay.delayTime.setTargetAtTime(0.012, now, 0.02);
      refs.ambienceInputGain.gain.setTargetAtTime(0, now, 0.02);
      refs.ambienceInputGainR.gain.setTargetAtTime(0, now, 0.02);
      refs.slAmbienceGain.gain.setTargetAtTime(0, now, 0.02);
      refs.srAmbienceGain.gain.setTargetAtTime(0, now, 0.02);
      refs.ambFbL.gain.setTargetAtTime(0, now, 0.02);
      refs.ambFbR.gain.setTargetAtTime(0, now, 0.02);
    } else if (this.upmixProfile === 'ambient-hall') {
      refs.centerLowSum.gain.setTargetAtTime(lfeActive ? 0 : 0.42, now, 0.012);
      refs.centerAirSum.gain.setTargetAtTime(0.44, now, 0.02);
      refs.vocalCancelGain.gain.setTargetAtTime(-0.64, now, 0.02);
      refs.lowCenterTrim.gain.setTargetAtTime(-0.24, now, 0.02);
      refs.airCenterTrim.gain.setTargetAtTime(-0.22, now, 0.02);
      refs.surrMidCancel.gain.setTargetAtTime(-0.80, now, 0.02);
      refs.slMix.gain.setTargetAtTime(0.94, now, 0.02);
      refs.srMix.gain.setTargetAtTime(0.94, now, 0.02);
      refs.slLp.frequency.setTargetAtTime(16000, now, 0.02);
      refs.srLp.frequency.setTargetAtTime(16000, now, 0.02);
      refs.slDelay.delayTime.setTargetAtTime(0.013, now, 0.02);
      refs.srDelay.delayTime.setTargetAtTime(0.018, now, 0.02);
      // Spacious hall reverb strictly on SL/SR (never feeds Center)
      const ambLevel = soloCenter ? 0 : 1.0;
      const ambTail = soloCenter ? 0 : 0.42;
      const ambFb = soloCenter ? 0 : 0.34;
      refs.ambienceInputGain.gain.setTargetAtTime(ambLevel, now, 0.02);
      refs.ambienceInputGainR.gain.setTargetAtTime(ambLevel, now, 0.02);
      refs.slAmbienceGain.gain.setTargetAtTime(ambTail, now, 0.02);
      refs.srAmbienceGain.gain.setTargetAtTime(ambTail, now, 0.02);
      refs.ambFbL.gain.setTargetAtTime(ambFb, now, 0.02);
      refs.ambFbR.gain.setTargetAtTime(ambFb, now, 0.02);
    } else {
      // 'cinema-pro': audible clean surround reverb strictly on SL/SR (never feeds Center)
      refs.centerLowSum.gain.setTargetAtTime(lfeActive ? 0 : 0.46, now, 0.012);
      refs.centerAirSum.gain.setTargetAtTime(0.48, now, 0.02);
      refs.vocalCancelGain.gain.setTargetAtTime(-0.72, now, 0.02);
      refs.lowCenterTrim.gain.setTargetAtTime(-0.32, now, 0.02);
      refs.airCenterTrim.gain.setTargetAtTime(-0.30, now, 0.02);
      refs.surrMidCancel.gain.setTargetAtTime(-0.88, now, 0.02);
      refs.slMix.gain.setTargetAtTime(0.86, now, 0.02);
      refs.srMix.gain.setTargetAtTime(0.86, now, 0.02);
      refs.slLp.frequency.setTargetAtTime(16000, now, 0.02);
      refs.srLp.frequency.setTargetAtTime(16000, now, 0.02);
      refs.slDelay.delayTime.setTargetAtTime(0.011, now, 0.02);
      refs.srDelay.delayTime.setTargetAtTime(0.015, now, 0.02);
      const ambLevel = soloCenter ? 0 : 1.0;
      const ambTail = soloCenter ? 0 : 0.24;
      const ambFb = soloCenter ? 0 : 0.20;
      refs.ambienceInputGain.gain.setTargetAtTime(ambLevel, now, 0.02);
      refs.ambienceInputGainR.gain.setTargetAtTime(ambLevel, now, 0.02);
      refs.slAmbienceGain.gain.setTargetAtTime(ambTail, now, 0.02);
      refs.srAmbienceGain.gain.setTargetAtTime(ambTail, now, 0.02);
      refs.ambFbL.gain.setTargetAtTime(ambFb, now, 0.02);
      refs.ambFbR.gain.setTargetAtTime(ambFb, now, 0.02);
    }
  }

  updateMixConfig(
    channels: ChannelConfig[],
    upmixProfile: UpmixProfile,
    exportFormat: ExportFormat = this.exportFormat,
    orbitPeriodSec: number = this.orbitPeriodSec,
  ) {
    const formatChanged = this.exportFormat !== exportFormat;
    const nextPeriod = Math.max(2.0, orbitPeriodSec);
    if (this.isPlaying && this.ctx && nextPeriod !== this.orbitPeriodSec) {
      const now = this.ctx.currentTime;
      this.orbitPhaseBase =
        (((this.orbitPhaseBase + Math.max(0, now - this.orbitPhaseRefTime) / this.orbitPeriodSec) % 1) + 1) % 1;
      this.orbitPhaseRefTime = now;
    }
    this.channels = channels;
    this.upmixProfile = upmixProfile;
    this.exportFormat = exportFormat;
    this.orbitPeriodSec = nextPeriod;

    const soloCenter = this.isCenterSoloActive();

    if (this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'config',
        gains: computeEffectiveChannelGains(channels),
        profile: upmixProfile,
        isDiscrete6Ch: this.trackChannels >= 6,
        mode: exportFormat === '8d-51-ac3' ? '5.1-8d' : '5.1',
        orbitPeriodSec: nextPeriod,
        centerSolo: soloCenter,
      });
    } else if (this.ctx) {
      if (this.busGains) {
        this.applyBusGains(this.ctx, this.busGains);
      }
      if (this.biquadRefs) {
        this.applyBiquadProfileParams(this.ctx, this.biquadRefs);
      }
    }

    // Seamlessly rebuild downstream spatial graph if toggling 5.1 <-> 8D mid-stream without interrupting audioEl
    if (formatChanged && this.ctx && this.mediaSource && this.activeMasterSum) {
      this.rebuildSpatialGraph(this.ctx);
    }
  }

  setCallbacks(
    onLevels: (levels: ChannelLevels) => void,
    onTime: (currentSec: number, playing: boolean) => void,
    onOrbitAngle?: (angleDeg: number) => void,
    onLoadState?: (loading: boolean, statusText?: string) => void,
  ) {
    this.onLevelsCallback = onLevels;
    this.onTimeCallback = onTime;
    this.onOrbitAngleCallback = onOrbitAngle;
    this.onLoadStateCallback = onLoadState;
  }

  async togglePlay(): Promise<boolean> {
    if (!this.hasLoadedTrack) return false;
    if (this.isPlaying) {
      this.pause();
      return false;
    }
    await this.play();
    return true;
  }

  async seek(targetSec: number) {
    if (!this.hasLoadedTrack || !this.audioEl) return;
    const maxDur =
      Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0
        ? this.audioEl.duration
        : this.trackDurationSec;
    const clamped = Math.max(0, maxDur > 0 ? Math.min(maxDur, targetSec) : targetSec);
    try {
      this.audioEl.currentTime = clamped;
    } catch {
      // Ignore seek before metadata settles
    }
    if (!this.isPlaying) {
      this.clearAnalyserData();
    } else if (this.ctx) {
      this.orbitPhaseBase = (((clamped / this.orbitPeriodSec) % 1) + 1) % 1;
      this.orbitPhaseRefTime = this.ctx.currentTime;
    }
    this.onTimeCallback?.(clamped, this.isPlaying);
  }

  private tearDownSpatialGraph() {
    if (this.mediaSource) {
      try {
        this.mediaSource.disconnect();
      } catch {
        // Ignore if not connected
      }
    }
    if (this.activeMasterSum) {
      try {
        this.activeMasterSum.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      this.activeMasterSum = null;
    }
    for (const node of this.activeCleanupNodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore already disconnected node
      }
    }
    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch {
        // Ignore worklet cleanup errors
      }
      this.workletNode = null;
    }
    this.usingWorkletGraph = false;
    this.activeCleanupNodes = [];
    this.busGains = null;
    this.biquadRefs = null;
    this.leftAnalyser = null;
    this.rightAnalyser = null;
    this.lowAnalyser = null;
    this.centerAnalyser = null;
    this.slAnalyser = null;
    this.srAnalyser = null;
    this.spectrumAnalyser = null;
    this.binauralPanNode = null;
    this.binauralPinnaFilter = null;
    this.binauralDelayL = null;
    this.binauralDelayR = null;
    this.graphBuiltForFormat = null;
    this.graphBuiltForChannels = 0;
    this.graphBuiltForDiscreteOut = false;
  }

  private rebuildSpatialGraph(ctx: AudioContext) {
    this.tearDownSpatialGraph();

    const sourceNode = this.ensureMediaSource(ctx);
    const chCount = Math.max(2, this.trackChannels);
    const splitter = ctx.createChannelSplitter(chCount);
    try {
      splitter.channelCount = chCount;
      splitter.channelCountMode = 'explicit';
      splitter.channelInterpretation = 'discrete';
    } catch {
      // Safe fallback on mobile browsers
    }

    // Inline per-channel AnalyserNodes wired directly in the live stream path
    const leftAnalyser = ctx.createAnalyser();
    const rightAnalyser = ctx.createAnalyser();
    const lowAnalyser = ctx.createAnalyser();
    const centerAnalyser = ctx.createAnalyser();
    const slAnalyser = ctx.createAnalyser();
    const srAnalyser = ctx.createAnalyser();

    leftAnalyser.fftSize = 512;
    rightAnalyser.fftSize = 512;
    centerAnalyser.fftSize = 512;
    slAnalyser.fftSize = 512;
    srAnalyser.fftSize = 512;

    lowAnalyser.fftSize = 2048;
    lowAnalyser.minDecibels = -80;
    lowAnalyser.maxDecibels = -2;

    leftAnalyser.smoothingTimeConstant = 0.58;
    rightAnalyser.smoothingTimeConstant = 0.58;
    centerAnalyser.smoothingTimeConstant = 0.6;
    slAnalyser.smoothingTimeConstant = 0.62;
    srAnalyser.smoothingTimeConstant = 0.62;
    lowAnalyser.smoothingTimeConstant = 0.36;

    // Sub-bass LFE crossover: 4th-order 110 Hz Linkwitz-Riley LPF
    const lfeFilter1 = ctx.createBiquadFilter();
    lfeFilter1.type = 'lowpass';
    lfeFilter1.frequency.value = 110;
    lfeFilter1.Q.value = Math.SQRT1_2;

    const lfeFilter2 = ctx.createBiquadFilter();
    lfeFilter2.type = 'lowpass';
    lfeFilter2.frequency.value = 110;
    lfeFilter2.Q.value = Math.SQRT1_2;

    const monoSum = ctx.createGain();
    monoSum.gain.value = 0.5;

    const slDelay = ctx.createDelay(0.15);
    slDelay.delayTime.value = 0.014;
    const srDelay = ctx.createDelay(0.15);
    srDelay.delayTime.value = 0.022;

    const slHp = ctx.createBiquadFilter();
    slHp.type = 'highpass';
    slHp.frequency.value = 110;
    const slLp = ctx.createBiquadFilter();
    slLp.type = 'lowpass';
    slLp.frequency.value = 13500;

    const srHp = ctx.createBiquadFilter();
    srHp.type = 'highpass';
    srHp.frequency.value = 110;
    const srLp = ctx.createBiquadFilter();
    srLp.type = 'lowpass';
    srLp.frequency.value = 13500;

    const busGains: BusNodes = {
      FL: ctx.createGain(),
      FR: ctx.createGain(),
      C: ctx.createGain(),
      LFE: ctx.createGain(),
      SL: ctx.createGain(),
      SR: ctx.createGain(),
    };
    this.applyBusGains(ctx, busGains);

    const panFL = ctx.createStereoPanner();
    panFL.pan.value = -0.85;
    const panFR = ctx.createStereoPanner();
    panFR.pan.value = 0.85;
    const panC = ctx.createStereoPanner();
    panC.pan.value = 0;
    const panLFE = ctx.createStereoPanner();
    panLFE.pan.value = 0;
    const panSL = ctx.createStereoPanner();
    panSL.pan.value = -0.95;
    const panSR = ctx.createStereoPanner();
    panSR.pan.value = 0.95;

    const maxDestCh = ctx.destination.maxChannelCount || 2;
    const useDiscreteSixOut = maxDestCh >= 6;
    try {
      if (useDiscreteSixOut) {
        ctx.destination.channelCount = 6;
        ctx.destination.channelCountMode = 'explicit';
        ctx.destination.channelInterpretation = 'discrete';
      } else {
        ctx.destination.channelCount = Math.max(1, Math.min(2, maxDestCh));
        ctx.destination.channelCountMode = 'explicit';
        ctx.destination.channelInterpretation = 'speakers';
      }
    } catch {
      // Safe fallback on mobile browsers
    }

    const masterSum = ctx.createGain();
    try {
      masterSum.channelCount = useDiscreteSixOut ? 6 : 2;
      masterSum.channelCountMode = 'explicit';
      masterSum.channelInterpretation = useDiscreteSixOut ? 'discrete' : 'speakers';
    } catch {
      // Safe fallback
    }
    const nowStart = ctx.currentTime;
    masterSum.gain.setValueAtTime(0.0001, nowStart);
    masterSum.gain.linearRampToValueAtTime(useDiscreteSixOut ? 0.85 : 0.74, nowStart + 0.02);

    let outputLimiter: AudioNode;
    if (useDiscreteSixOut) {
      // Per-channel soft peak limiter preserving discrete 6-channel topology (DynamicsCompressorNode clamps to 2ch)
      const curveLen = 1025;
      const limiterCurve = new Float32Array(curveLen);
      for (let i = 0; i < curveLen; i++) {
        const x = (i / (curveLen - 1)) * 2 - 1;
        const absX = Math.abs(x);
        limiterCurve[i] =
          absX <= 0.78
            ? x
            : Math.sign(x) * (0.78 + 0.16 * Math.tanh((absX - 0.78) / 0.16));
      }
      const shaper = ctx.createWaveShaper();
      shaper.curve = limiterCurve;
      shaper.oversample = 'none';
      try {
        shaper.channelCount = 6;
        shaper.channelCountMode = 'explicit';
        shaper.channelInterpretation = 'discrete';
      } catch {
        // Safe fallback
      }
      masterSum.connect(shaper);
      shaper.connect(ctx.destination);
      outputLimiter = shaper;
    } else {
      // Zero-pumping soft peak guard for stereo browser/app preview (keeps phone/mobile DAC headroom clean so OS limiters never duck Center vocals on bass hits)
      const curveLen = 1025;
      const limiterCurve = new Float32Array(curveLen);
      for (let i = 0; i < curveLen; i++) {
        const x = (i / (curveLen - 1)) * 2 - 1;
        const absX = Math.abs(x);
        limiterCurve[i] =
          absX <= 0.88
            ? x
            : Math.sign(x) * (0.88 + 0.10 * Math.tanh((absX - 0.88) / 0.10));
      }
      const shaper = ctx.createWaveShaper();
      shaper.curve = limiterCurve;
      shaper.oversample = 'none';
      try {
        shaper.channelCount = 2;
        shaper.channelCountMode = 'explicit';
        shaper.channelInterpretation = 'speakers';
      } catch {
        // Safe fallback
      }
      masterSum.connect(shaper);
      shaper.connect(ctx.destination);
      outputLimiter = shaper;
    }

    // Full-band logarithmic visualizer tap connected post-mix/post-solo so Solo C and all channel adjustments meter accurately
    const spectrumAnalyser = ctx.createAnalyser();
    spectrumAnalyser.fftSize = 2048;
    spectrumAnalyser.minDecibels = -84;
    spectrumAnalyser.maxDecibels = -8;
    spectrumAnalyser.smoothingTimeConstant = 0.48; // Snappy real-time transient, bass drop, and beat response

    const spectrumTap = ctx.createGain();
    spectrumTap.gain.value = useDiscreteSixOut ? 1.35 : 1.95;
    try {
      spectrumTap.channelCount = 2;
      spectrumTap.channelCountMode = 'explicit';
      spectrumTap.channelInterpretation = 'speakers';
    } catch {
      // Safe fallback
    }

    sourceNode.connect(splitter);
    masterSum.connect(spectrumTap);
    spectrumTap.connect(spectrumAnalyser);
    const leftIdx = 0;
    const rightIdx = this.trackChannels > 1 ? 1 : 0;

    const cleanupNodes: AudioNode[] = [
      splitter,
      spectrumTap,
      spectrumAnalyser,
      masterSum,
      outputLimiter,
      monoSum,
      lfeFilter1,
      lfeFilter2,
      slDelay,
      srDelay,
      slHp,
      slLp,
      srHp,
      srLp,
      leftAnalyser,
      rightAnalyser,
      lowAnalyser,
      centerAnalyser,
      slAnalyser,
      srAnalyser,
      busGains.FL,
      busGains.FR,
      busGains.C,
      busGains.LFE,
      busGains.SL,
      busGains.SR,
    ];

    const routeBusOutputs = () => {
      if (useDiscreteSixOut) {
        const sixMerger = ctx.createChannelMerger(6);
        try {
          sixMerger.channelCount = 6;
          sixMerger.channelCountMode = 'explicit';
          sixMerger.channelInterpretation = 'discrete';
        } catch {
          // Safe fallback
        }
        busGains.FL.connect(sixMerger, 0, 0);
        busGains.FR.connect(sixMerger, 0, 1);
        busGains.C.connect(sixMerger, 0, 2);
        busGains.LFE.connect(sixMerger, 0, 3);
        busGains.SL.connect(sixMerger, 0, 4);
        busGains.SR.connect(sixMerger, 0, 5);
        sixMerger.connect(masterSum);
        cleanupNodes.push(sixMerger);
      } else {
        const stereoMerger = ctx.createChannelMerger(2);
        try {
          stereoMerger.channelCount = 2;
          stereoMerger.channelCountMode = 'explicit';
        } catch {
          // Safe fallback
        }
        const splitPan = (p: StereoPannerNode) => {
          const sp = ctx.createChannelSplitter(2);
          p.connect(sp);
          sp.connect(stereoMerger, 0, 0);
          sp.connect(stereoMerger, 1, 1);
          cleanupNodes.push(p, sp);
        };
        busGains.FL.connect(panFL);
        busGains.FR.connect(panFR);
        busGains.C.connect(panC);
        busGains.LFE.connect(panLFE);
        busGains.SL.connect(panSL);
        busGains.SR.connect(panSR);
        splitPan(panFL);
        splitPan(panFR);
        splitPan(panC);
        splitPan(panLFE);
        splitPan(panSL);
        splitPan(panSR);
        stereoMerger.connect(masterSum);
        cleanupNodes.push(stereoMerger);
      }
    };

    if (this.exportFormat === '8d-spatial') {
      const orbitSum = ctx.createGain();
      orbitSum.gain.value = 0.48;

      const pinnaFilter = ctx.createBiquadFilter();
      pinnaFilter.type = 'lowpass';
      pinnaFilter.frequency.value = 12000;
      pinnaFilter.Q.value = 0.7;

      const stereoPanner = ctx.createStereoPanner();
      stereoPanner.pan.value = 0;

      const binauralSplit = ctx.createChannelSplitter(2);
      const binauralMerge = ctx.createChannelMerger(2);
      const itdL = ctx.createDelay(0.02);
      itdL.delayTime.value = 0.001;
      const itdR = ctx.createDelay(0.02);
      itdR.delayTime.value = 0.001;

      const hallDelayL = ctx.createDelay(0.1);
      hallDelayL.delayTime.value = 0.023;
      const hallDelayR = ctx.createDelay(0.1);
      hallDelayR.delayTime.value = 0.037;
      const hallDamp = ctx.createBiquadFilter();
      hallDamp.type = 'lowpass';
      hallDamp.frequency.value = 4200;
      const hallGain = ctx.createGain();
      hallGain.gain.value = 0.24;

      splitter.connect(monoSum, leftIdx);
      splitter.connect(monoSum, rightIdx);
      monoSum.connect(lfeFilter1);
      lfeFilter1.connect(lfeFilter2);
      lfeFilter2.connect(lowAnalyser);

      splitter.connect(leftAnalyser, leftIdx);
      splitter.connect(rightAnalyser, rightIdx);
      leftAnalyser.connect(orbitSum);
      rightAnalyser.connect(orbitSum);

      orbitSum.connect(pinnaFilter);
      pinnaFilter.connect(stereoPanner);
      stereoPanner.connect(binauralSplit);

      binauralSplit.connect(itdL, 0);
      binauralSplit.connect(itdR, 1);
      itdL.connect(binauralMerge, 0, 0);
      itdR.connect(binauralMerge, 0, 1);

      itdL.connect(slAnalyser);
      itdR.connect(srAnalyser);

      const orbitCHp1 = ctx.createBiquadFilter();
      orbitCHp1.type = 'highpass';
      orbitCHp1.frequency.value = 180;
      orbitCHp1.Q.value = Math.SQRT1_2;
      const orbitCHp2 = ctx.createBiquadFilter();
      orbitCHp2.type = 'highpass';
      orbitCHp2.frequency.value = 180;
      orbitCHp2.Q.value = Math.SQRT1_2;
      pinnaFilter.connect(orbitCHp1);
      orbitCHp1.connect(orbitCHp2);
      orbitCHp2.connect(centerAnalyser);
      cleanupNodes.push(orbitCHp1, orbitCHp2);

      if (useDiscreteSixOut) {
        binauralSplit.connect(busGains.FL, 0);
        binauralSplit.connect(busGains.FR, 1);
        orbitCHp2.connect(busGains.C);
        lowAnalyser.connect(busGains.LFE);
        binauralSplit.connect(busGains.SL, 0);
        binauralSplit.connect(busGains.SR, 1);
        routeBusOutputs();
      } else {
        const subGain = ctx.createGain();
        subGain.gain.value = 0.28;
        lowAnalyser.connect(subGain);
        subGain.connect(masterSum);
        binauralMerge.connect(masterSum);

        const hallMerger = ctx.createChannelMerger(2);
        pinnaFilter.connect(hallDamp);
        hallDamp.connect(hallDelayL);
        hallDamp.connect(hallDelayR);
        hallDelayL.connect(hallMerger, 0, 0);
        hallDelayR.connect(hallMerger, 0, 1);
        hallMerger.connect(hallGain);
        hallGain.connect(masterSum);
        cleanupNodes.push(subGain, hallMerger);
      }

      this.binauralPanNode = stereoPanner;
      this.binauralPinnaFilter = pinnaFilter;
      this.binauralDelayL = itdL;
      this.binauralDelayR = itdR;
      cleanupNodes.push(
        orbitSum,
        pinnaFilter,
        stereoPanner,
        binauralSplit,
        binauralMerge,
        itdL,
        itdR,
        hallDelayL,
        hallDelayR,
        hallDamp,
        hallGain,
      );
    } else if (this.loadedWorkletCtx.has(ctx) && typeof AudioWorkletNode !== 'undefined') {
      // Unified real-time 5.1 AudioWorklet running the exact same StreamingMatrixUpmix51 DSP as export
      const workletNode = new AudioWorkletNode(ctx, 'surroundx-matrix-51', {
        numberOfInputs: 1,
        numberOfOutputs: 2,
        outputChannelCount: [6, 2],
        channelCount: this.trackChannels >= 6 ? 6 : 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
        processorOptions: {
          gains: computeEffectiveChannelGains(this.channels),
          profile: this.upmixProfile,
          isDiscrete6Ch: this.trackChannels >= 6,
          mode: this.exportFormat === '8d-51-ac3' ? '5.1-8d' : '5.1',
          orbitPeriodSec: this.orbitPeriodSec,
          centerSolo: this.isCenterSoloActive(),
        },
      });

      const outSixSplitter = ctx.createChannelSplitter(6);
      try {
        outSixSplitter.channelCount = 6;
        outSixSplitter.channelCountMode = 'explicit';
        outSixSplitter.channelInterpretation = 'discrete';
      } catch {
        // Safe fallback on mobile browsers
      }

      // Leak guard: pin per-channel analysers to explicit mono discrete interpretation so C (slot 2)
      // and LFE (slot 3) can never cross-sum via browser channel-count negotiation.
      try {
        centerAnalyser.channelCount = 1;
        centerAnalyser.channelCountMode = 'explicit';
        centerAnalyser.channelInterpretation = 'discrete';
        lowAnalyser.channelCount = 1;
        lowAnalyser.channelCountMode = 'explicit';
        lowAnalyser.channelInterpretation = 'discrete';
      } catch {
        // Safe fallback on mobile browsers
      }

      sourceNode.connect(workletNode);
      workletNode.connect(outSixSplitter, 0, 0);

      outSixSplitter.connect(leftAnalyser, 0);
      outSixSplitter.connect(rightAnalyser, 1);
      outSixSplitter.connect(centerAnalyser, 2);
      outSixSplitter.connect(lowAnalyser, 3);
      outSixSplitter.connect(slAnalyser, 4);
      outSixSplitter.connect(srAnalyser, 5);

      if (useDiscreteSixOut) {
        const sixMerger = ctx.createChannelMerger(6);
        try {
          sixMerger.channelCount = 6;
          sixMerger.channelCountMode = 'explicit';
          sixMerger.channelInterpretation = 'discrete';
        } catch {
          // Safe fallback
        }
        leftAnalyser.connect(sixMerger, 0, 0);
        rightAnalyser.connect(sixMerger, 0, 1);
        centerAnalyser.connect(sixMerger, 0, 2);
        lowAnalyser.connect(sixMerger, 0, 3);
        slAnalyser.connect(sixMerger, 0, 4);
        srAnalyser.connect(sixMerger, 0, 5);
        sixMerger.connect(masterSum);
        cleanupNodes.push(sixMerger);
      } else {
        // Clean ITU-R BS.775 downmix from Output 1 goes to stereo hardware;
        // silent 0-gain sink ensures Web Audio pulls all 6 per-channel Analysers cleanly
        workletNode.connect(masterSum, 1, 0);
        const meterTapSink = ctx.createGain();
        meterTapSink.gain.value = 0;
        leftAnalyser.connect(meterTapSink);
        rightAnalyser.connect(meterTapSink);
        centerAnalyser.connect(meterTapSink);
        lowAnalyser.connect(meterTapSink);
        slAnalyser.connect(meterTapSink);
        srAnalyser.connect(meterTapSink);
        meterTapSink.connect(ctx.destination);
        cleanupNodes.push(meterTapSink);
      }

      this.workletNode = workletNode;
      this.usingWorkletGraph = true;
      cleanupNodes.push(workletNode, outSixSplitter);
    } else if (this.trackChannels >= 6) {
      splitter.connect(leftAnalyser, 0);
      leftAnalyser.connect(busGains.FL);

      splitter.connect(rightAnalyser, 1);
      rightAnalyser.connect(busGains.FR);

      const discreteCHp1 = ctx.createBiquadFilter();
      discreteCHp1.type = 'highpass';
      discreteCHp1.frequency.value = 180;
      discreteCHp1.Q.value = Math.SQRT1_2;
      const discreteCHp2 = ctx.createBiquadFilter();
      discreteCHp2.type = 'highpass';
      discreteCHp2.frequency.value = 180;
      discreteCHp2.Q.value = Math.SQRT1_2;
      splitter.connect(discreteCHp1, 2);
      discreteCHp1.connect(discreteCHp2);
      discreteCHp2.connect(centerAnalyser);
      centerAnalyser.connect(busGains.C);
      cleanupNodes.push(discreteCHp1, discreteCHp2);

      splitter.connect(lfeFilter1, 3);
      lfeFilter1.connect(lowAnalyser);
      lowAnalyser.connect(busGains.LFE);

      splitter.connect(slAnalyser, 4);
      slAnalyser.connect(busGains.SL);

      splitter.connect(srAnalyser, 5);
      srAnalyser.connect(busGains.SR);

      routeBusOutputs();
    } else {
      // Phase-clean Biquad fallback when AudioWorklet is unavailable
      const createLR4Pair = (
        type: BiquadFilterType,
        frequency: number,
      ): { input: BiquadFilterNode; output: BiquadFilterNode } => {
        const b1 = ctx.createBiquadFilter();
        b1.type = type;
        b1.frequency.value = frequency;
        b1.Q.value = Math.SQRT1_2;
        const b2 = ctx.createBiquadFilter();
        b2.type = type;
        b2.frequency.value = frequency;
        b2.Q.value = Math.SQRT1_2;
        b1.connect(b2);
        cleanupNodes.push(b1, b2);
        return { input: b1, output: b2 };
      };

      const lLow = createLR4Pair('lowpass', 175);
      const lAbove = createLR4Pair('highpass', 175);
      const lVocal = createLR4Pair('lowpass', 6000);
      const lAir = createLR4Pair('highpass', 6000);

      const rLow = createLR4Pair('lowpass', 175);
      const rAbove = createLR4Pair('highpass', 175);
      const rVocal = createLR4Pair('lowpass', 6000);
      const rAir = createLR4Pair('highpass', 6000);

      splitter.connect(lLow.input, leftIdx);
      splitter.connect(lAbove.input, leftIdx);
      lAbove.output.connect(lVocal.input);
      lAbove.output.connect(lAir.input);

      splitter.connect(rLow.input, rightIdx);
      splitter.connect(rAbove.input, rightIdx);
      rAbove.output.connect(rVocal.input);
      rAbove.output.connect(rAir.input);

      const vocalMonoSum = ctx.createGain();
      vocalMonoSum.gain.value = 0.5;
      lVocal.output.connect(vocalMonoSum);
      rVocal.output.connect(vocalMonoSum);

      const centerLowSum = ctx.createGain();
      centerLowSum.gain.value = 0.46;
      const centerLowHp = createLR4Pair('highpass', 180);
      lLow.output.connect(centerLowSum);
      rLow.output.connect(centerLowSum);
      centerLowSum.connect(centerLowHp.input);

      const centerAirSum = ctx.createGain();
      centerAirSum.gain.value = 0.48;
      lAir.output.connect(centerAirSum);
      rAir.output.connect(centerAirSum);

      const centerFullSum = ctx.createGain();
      centerFullSum.gain.value = 0.92;
      vocalMonoSum.connect(centerFullSum);
      centerLowHp.output.connect(centerFullSum);
      centerAirSum.connect(centerFullSum);

      const centerMatrixGain = ctx.createGain();
      centerMatrixGain.gain.value = 1.0;
      centerFullSum.connect(centerMatrixGain);

      // Dry Center Solo blend (0.5 * (L + R)) summed INTO the shared post-matrix 180 Hz 24 dB/oct Center HPF
      const soloDrySum = ctx.createGain();
      soloDrySum.gain.value = 0.5;
      splitter.connect(soloDrySum, leftIdx);
      splitter.connect(soloDrySum, rightIdx);
      const centerSoloDirectGain = ctx.createGain();
      centerSoloDirectGain.gain.value = 0;
      soloDrySum.connect(centerSoloDirectGain);

      // Shared post-matrix 180 Hz 24 dB/oct (LR4 / cascaded 2x Butterworth) HPF on BOTH C and C-Solo
      const centerPostMixBus = ctx.createGain();
      centerPostMixBus.gain.value = 1.0;
      centerMatrixGain.connect(centerPostMixBus);
      centerSoloDirectGain.connect(centerPostMixBus);
      const centerHpf180 = createLR4Pair('highpass', 180);
      centerPostMixBus.connect(centerHpf180.input);
      centerHpf180.output.connect(centerAnalyser);

      centerAnalyser.connect(busGains.C);
      cleanupNodes.push(centerPostMixBus);

      const vocalCancelGain = ctx.createGain();
      vocalCancelGain.gain.value = -0.72;
      vocalMonoSum.connect(vocalCancelGain);

      const lowCenterTrim = ctx.createGain();
      lowCenterTrim.gain.value = -0.32;
      centerLowHp.output.connect(lowCenterTrim);

      const airCenterTrim = ctx.createGain();
      airCenterTrim.gain.value = -0.30;
      centerAirSum.connect(airCenterTrim);

      const frontLSum = ctx.createGain();
      frontLSum.gain.value = 1.0;
      lLow.output.connect(frontLSum);
      lAir.output.connect(frontLSum);
      lVocal.output.connect(frontLSum);
      vocalCancelGain.connect(frontLSum);
      lowCenterTrim.connect(frontLSum);
      airCenterTrim.connect(frontLSum);
      frontLSum.connect(leftAnalyser);
      leftAnalyser.connect(busGains.FL);

      const frontRSum = ctx.createGain();
      frontRSum.gain.value = 1.0;
      rLow.output.connect(frontRSum);
      rAir.output.connect(frontRSum);
      rVocal.output.connect(frontRSum);
      vocalCancelGain.connect(frontRSum);
      lowCenterTrim.connect(frontRSum);
      airCenterTrim.connect(frontRSum);
      frontRSum.connect(rightAnalyser);
      rightAnalyser.connect(busGains.FR);

      splitter.connect(monoSum, leftIdx);
      splitter.connect(monoSum, rightIdx);
      lfeFilter1.frequency.value = 115;
      lfeFilter2.frequency.value = 115;
      monoSum.connect(lfeFilter1);
      lfeFilter1.connect(lfeFilter2);
      lfeFilter2.connect(lowAnalyser);
      lowAnalyser.connect(busGains.LFE);

      // Directional mid-cancelled surround (L in SL, R in SR)
      const surrMidCancel = ctx.createGain();
      surrMidCancel.gain.value = -0.88;
      vocalMonoSum.connect(surrMidCancel);

      const slMix = ctx.createGain();
      slMix.gain.value = 0.86;
      const slAirSend = ctx.createGain();
      slAirSend.gain.value = 0.45;
      lAbove.output.connect(slMix);
      lAir.output.connect(slAirSend);
      slAirSend.connect(slMix);
      surrMidCancel.connect(slMix);

      const srMix = ctx.createGain();
      srMix.gain.value = 0.86;
      const srAirSend = ctx.createGain();
      srAirSend.gain.value = 0.45;
      rAbove.output.connect(srMix);
      rAir.output.connect(srAirSend);
      srAirSend.connect(srMix);
      surrMidCancel.connect(srMix);

      slHp.frequency.value = 300;
      srHp.frequency.value = 300;
      slLp.frequency.value = 16000;
      srLp.frequency.value = 16000;
      slDelay.delayTime.value = 0.011;
      srDelay.delayTime.value = 0.015;

      slMix.connect(slHp);
      slHp.connect(slLp);
      slLp.connect(slDelay);
      slDelay.connect(slAnalyser);
      slAnalyser.connect(busGains.SL);

      srMix.connect(srHp);
      srHp.connect(srLp);
      srLp.connect(srDelay);
      srDelay.connect(srAnalyser);
      srAnalyser.connect(busGains.SR);

      // Dedicated SL/SR reverb send & damped wet feedback return (strictly SL/SR; never feeds C)
      const ambienceInputGain = ctx.createGain();
      ambienceInputGain.gain.value = 0;
      const ambienceInputGainR = ctx.createGain();
      ambienceInputGainR.gain.value = 0;
      const ambDampL = ctx.createBiquadFilter();
      ambDampL.type = 'lowpass';
      ambDampL.frequency.value = 3200;
      const ambDampR = ctx.createBiquadFilter();
      ambDampR.type = 'lowpass';
      ambDampR.frequency.value = 3200;
      const ambDelayL = ctx.createDelay(0.12);
      ambDelayL.delayTime.value = 0.026;
      const ambDelayR = ctx.createDelay(0.12);
      ambDelayR.delayTime.value = 0.031;
      const ambFbL = ctx.createGain();
      ambFbL.gain.value = 0;
      const ambFbR = ctx.createGain();
      ambFbR.gain.value = 0;
      const slAmbienceGain = ctx.createGain();
      slAmbienceGain.gain.value = 0;
      const srAmbienceGain = ctx.createGain();
      srAmbienceGain.gain.value = 0;

      // Feed high-passed (>300 Hz) + hi-hat/air-preserved (<=16 kHz) SL/SR signals cleanly into the reverb tank
      slLp.connect(ambienceInputGain);
      ambienceInputGain.connect(ambDampL);
      ambDampL.connect(ambDelayL);
      ambDelayL.connect(ambFbL);
      ambFbL.connect(ambDampL);
      ambDelayL.connect(slAmbienceGain);
      slAmbienceGain.connect(slAnalyser);

      srLp.connect(ambienceInputGainR);
      ambienceInputGainR.connect(ambDampR);
      ambDampR.connect(ambDelayR);
      ambDelayR.connect(ambFbR);
      ambFbR.connect(ambDampR);
      ambDelayR.connect(srAmbienceGain);
      srAmbienceGain.connect(srAnalyser);

      const biquadRefs: BiquadMatrixRefs = {
        centerMatrixGain,
        centerSoloDirectGain,
        centerLowSum,
        centerAirSum,
        vocalCancelGain,
        lowCenterTrim,
        airCenterTrim,
        surrMidCancel,
        slMix,
        srMix,
        slLp,
        srLp,
        slDelay,
        srDelay,
        ambienceInputGain,
        ambienceInputGainR,
        slAmbienceGain,
        srAmbienceGain,
        ambFbL,
        ambFbR,
      };
      this.biquadRefs = biquadRefs;
      this.applyBiquadProfileParams(ctx, biquadRefs);

      routeBusOutputs();
      cleanupNodes.push(
        vocalMonoSum,
        centerLowSum,
        centerAirSum,
        centerFullSum,
        centerMatrixGain,
        soloDrySum,
        centerSoloDirectGain,
        vocalCancelGain,
        lowCenterTrim,
        airCenterTrim,
        frontLSum,
        frontRSum,
        surrMidCancel,
        slMix,
        srMix,
        slAirSend,
        srAirSend,
        ambienceInputGain,
        ambienceInputGainR,
        ambDampL,
        ambDampR,
        ambDelayL,
        ambDelayR,
        ambFbL,
        ambFbR,
        slAmbienceGain,
        srAmbienceGain,
      );
    }

    this.activeMasterSum = masterSum;
    this.activeCleanupNodes = cleanupNodes;
    this.busGains = busGains;
    this.leftAnalyser = leftAnalyser;
    this.rightAnalyser = rightAnalyser;
    this.lowAnalyser = lowAnalyser;
    this.centerAnalyser = centerAnalyser;
    this.slAnalyser = slAnalyser;
    this.srAnalyser = srAnalyser;
    this.spectrumAnalyser = spectrumAnalyser;
    this.graphBuiltForFormat = this.exportFormat;
    this.graphBuiltForChannels = this.trackChannels;
    this.graphBuiltForDiscreteOut = useDiscreteSixOut;
  }

  async play() {
    if (!this.hasLoadedTrack || !this.audioEl || this.isPlaying) return;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const workletReady = await this.ensureWorkletLoaded(ctx);
    const needsWorkletUpgrade =
      this.exportFormat !== '8d-spatial' && workletReady && !this.usingWorkletGraph;

    if (
      !this.activeMasterSum ||
      needsWorkletUpgrade ||
      this.graphBuiltForFormat !== this.exportFormat ||
      this.graphBuiltForChannels !== this.trackChannels
    ) {
      this.rebuildSpatialGraph(ctx);
    }

    const pos = this.audioEl.currentTime || 0;
    this.orbitPhaseBase = (((pos / this.orbitPeriodSec) % 1) + 1) % 1;
    this.orbitPhaseRefTime = ctx.currentTime;
    this.bassMovingAvg = 0;
    this.bassBeatState = 0;

    await this.audioEl.play();
    this.isPlaying = true;
    this.onTimeCallback?.(pos, true);
    this.startMeterLoop();
  }

  pause() {
    if (!this.isPlaying || !this.audioEl) return;
    this.audioEl.pause();
    const pos = this.audioEl.currentTime || 0;
    this.isPlaying = false;
    this.cancelMeterLoop();
    this.clearAnalyserData();
    this.onTimeCallback?.(pos, false);
  }

  stop() {
    if (this.audioEl) {
      this.audioEl.pause();
      try {
        this.audioEl.currentTime = 0;
      } catch {
        // Ignore seek reset before source is loaded
      }
    }
    this.isPlaying = false;
    this.cancelMeterLoop();
    this.clearAnalyserData();
    this.onTimeCallback?.(0, false);
  }

  private clearAnalyserData() {
    this.bufL.fill(128);
    this.bufR.fill(128);
    this.bufCenter.fill(128);
    this.bufSL.fill(128);
    this.bufSR.fill(128);
    this.bufLowTime.fill(128);
    this.bufLowFreq.fill(0);
    this.bufSpectrumFreq.fill(0);
    this.spectrumBands.fill(0);
    this.bassMovingAvg = 0;
    this.bassBeatState = 0;
    this.onLevelsCallback?.({ ...ZERO_LEVELS, spectrum: this.spectrumBands });
  }

  private cancelMeterLoop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private computeRms(analyser: AnalyserNode | null, data: Uint8Array<ArrayBuffer>, boost = 2.6): number {
    if (!analyser) return 0;
    analyser.getByteTimeDomainData(data);
    let sumSq = 0;
    let maxAbs = 0;
    const len = data.length;
    const step = len >= 512 ? 2 : 1;
    let count = 0;
    for (let i = 0; i < len; i += step) {
      const normalized = (data[i] - 128) / 128;
      const absVal = normalized < 0 ? -normalized : normalized;
      if (absVal > maxAbs) maxAbs = absVal;
      sumSq += normalized * normalized;
      count++;
    }
    if (count === 0) return 0;
    const rms = Math.sqrt(sumSq / count);
    const rawLevel = (rms * 0.78 + maxAbs * 0.22) * boost;
    if (rawLevel <= 0.004) return 0;
    // Smooth soft-knee meter ballistics: normal songs sit 30%–82%, loud peaks kiss ~94% without pinning solid
    return Math.min(0.95, rawLevel / (1 + rawLevel * 0.36));
  }

  private computeSubBassSpectrum(
    analyser: AnalyserNode | null,
    freqData: Uint8Array<ArrayBuffer>,
  ): number {
    if (!analyser) return 0;
    analyser.getByteFrequencyData(freqData);
    let peak = 0;
    let sum = 0;
    for (let b = 1; b <= 5; b++) {
      const v = freqData[b] ?? 0;
      if (v > peak) peak = v;
      sum += v;
    }
    const avg = sum / 5;
    const blended = (peak * 0.62 + avg * 0.38) / 255;
    const gated = Math.max(0, (blended - 0.05) / 0.95);
    const scaled = gated * 1.18;
    return Math.min(0.94, scaled / (1 + scaled * 0.4));
  }

  private startMeterLoop() {
    this.cancelMeterLoop();

    let lastPollMs = 0;
    let lastTimeEmitMs = 0;
    let lastSecondBucket = -1;

    const tick = (frameNowMs: number) => {
      if (
        !this.isPlaying ||
        !this.ctx ||
        !this.audioEl ||
        this.audioEl.paused ||
        this.audioEl.ended ||
        this.ctx.state !== 'running'
      ) {
        this.rafId = null;
        this.clearAnalyserData();
        return;
      }

      const elapsed = Math.max(0, this.audioEl.currentTime || 0);

      if (frameNowMs - lastPollMs >= 20) {
        lastPollMs = frameNowMs;

        const rmsL = this.computeRms(this.leftAnalyser, this.bufL, 2.55);
        const rmsR = this.computeRms(this.rightAnalyser, this.bufR, 2.55);
        const rmsCenter = this.computeRms(this.centerAnalyser, this.bufCenter, 2.65);
        const rmsSL = this.computeRms(this.slAnalyser, this.bufSL, 3.45);
        const rmsSR = this.computeRms(this.srAnalyser, this.bufSR, 3.45);
        const rmsLow = this.computeRms(this.lowAnalyser, this.bufLowTime, 2.25);
        const subSpec = this.computeSubBassSpectrum(this.lowAnalyser, this.bufLowFreq);

        const gains = computeEffectiveChannelGains(this.channels);
        const soloCenter = this.isCenterSoloActive();
        const centerWeight = soloCenter ? 1.0 : this.upmixProfile === 'direct-discrete' ? 0.92 : 1.0;
        const surroundWeight = this.upmixProfile === 'ambient-hall' ? 1.15 : 0.96;

        const combinedLow = rmsLow * 0.58 + subSpec * 0.42;
        const rawBass = Math.min(0.98, combinedLow * Math.min(1.35, gains.LFE));
        const beatRes = computeBassBeatIntensity(rawBass, this.bassMovingAvg, this.bassBeatState);
        this.bassMovingAvg = beatRes.nextAvg;
        this.bassBeatState = beatRes.beat;

        if (this.spectrumAnalyser) {
          this.spectrumAnalyser.getByteFrequencyData(this.bufSpectrumFreq);
          extractLogFrequencyBands(
            this.bufSpectrumFreq,
            this.ctx.sampleRate || 48000,
            this.spectrumAnalyser.fftSize,
            this.spectrumBands,
          );
        } else {
          this.spectrumBands.fill(0);
        }

        if (
          this.exportFormat === '8d-spatial' &&
          this.binauralPanNode &&
          this.binauralPinnaFilter &&
          this.binauralDelayL &&
          this.binauralDelayR
        ) {
          const now = this.ctx.currentTime;
          const progress =
            this.orbitPhaseBase + Math.max(0, now - this.orbitPhaseRefTime) / this.orbitPeriodSec;
          const azimuthDeg = get8dAzimuthDegrees(progress);
          const azimuthRad = (azimuthDeg * Math.PI) / 180;
          const pan = Math.sin(azimuthRad);
          const depth = Math.cos(azimuthRad);

          this.binauralPanNode.pan.setTargetAtTime(pan * 0.80, now, 0.015);
          const cutoff = 3800 + 11700 * ((depth + 1) * 0.5);
          this.binauralPinnaFilter.frequency.setTargetAtTime(cutoff, now, 0.02);
          this.binauralDelayL.delayTime.setTargetAtTime(0.001 + Math.max(0, pan) * 0.00062, now, 0.015);
          this.binauralDelayR.delayTime.setTargetAtTime(0.001 + Math.max(0, -pan) * 0.00062, now, 0.015);

          const orbitAngleDeg = wrapAzimuth360(azimuthDeg);
          this.onOrbitAngleCallback?.(orbitAngleDeg);

          const computeSpeakerProximity = (currentDeg: number, targetDeg: number, apertureDeg = 75): number => {
            const diff = Math.abs(wrapAzimuth180(currentDeg - targetDeg));
            if (diff >= apertureDeg) return 0;
            const norm = diff / apertureDeg;
            return Math.pow(Math.cos(norm * Math.PI * 0.5), 2);
          };

          const baseEnergy = Math.max(0.2, (rmsL + rmsR) * 0.55);
          const wC = computeSpeakerProximity(azimuthDeg, 0, 65);
          const wFL = computeSpeakerProximity(azimuthDeg, -30, 65);
          const wSL = computeSpeakerProximity(azimuthDeg, -110, 75);
          const wSR = computeSpeakerProximity(azimuthDeg, 110, 75);
          const wFR = computeSpeakerProximity(azimuthDeg, 30, 65);

          const orbitalLevels: ChannelLevels = {
            FL: Math.min(1, baseEnergy * (0.15 + 0.85 * wFL) * gains.FL),
            FR: Math.min(1, baseEnergy * (0.15 + 0.85 * wFR) * gains.FR),
            C: Math.min(1, baseEnergy * (0.15 + 0.85 * wC) * gains.C),
            LFE: rawBass,
            SL: Math.min(1, baseEnergy * (0.15 + 0.85 * wSL) * gains.SL),
            SR: Math.min(1, baseEnergy * (0.15 + 0.85 * wSR) * gains.SR),
            lfeBeat: gains.LFE <= 0.001 ? 0 : beatRes.beat,
            orbitAngleDeg,
            spectrum: this.spectrumBands,
          };

          if (this.busGains && (this.ctx.destination.maxChannelCount || 2) >= 6) {
            this.busGains.FL.gain.setTargetAtTime((0.15 + 0.85 * wFL) * gains.FL, now, 0.015);
            this.busGains.FR.gain.setTargetAtTime((0.15 + 0.85 * wFR) * gains.FR, now, 0.015);
            this.busGains.C.gain.setTargetAtTime((0.15 + 0.85 * wC) * gains.C, now, 0.015);
            this.busGains.LFE.gain.setTargetAtTime(0.85 * gains.LFE, now, 0.015);
            this.busGains.SL.gain.setTargetAtTime((0.15 + 0.85 * wSL) * gains.SL, now, 0.015);
            this.busGains.SR.gain.setTargetAtTime((0.15 + 0.85 * wSR) * gains.SR, now, 0.015);
          }

          this.onLevelsCallback?.(orbitalLevels);
        } else {
          const levels: ChannelLevels = this.usingWorkletGraph
            ? {
                FL: gains.FL <= 0.001 ? 0 : Math.min(1, rmsL),
                FR: gains.FR <= 0.001 ? 0 : Math.min(1, rmsR),
                C: gains.C <= 0.001 ? 0 : Math.min(1, rmsCenter),
                LFE: gains.LFE <= 0.001 ? 0 : rawBass,
                SL: gains.SL <= 0.001 ? 0 : Math.min(1, rmsSL),
                SR: gains.SR <= 0.001 ? 0 : Math.min(1, rmsSR),
                lfeBeat: gains.LFE <= 0.001 ? 0 : beatRes.beat,
                spectrum: this.spectrumBands,
              }
            : {
                FL: Math.min(1, rmsL * gains.FL),
                FR: Math.min(1, rmsR * gains.FR),
                C: Math.min(1, rmsCenter * centerWeight * gains.C),
                LFE: rawBass,
                SL: Math.min(1, rmsSL * surroundWeight * gains.SL),
                SR: Math.min(1, rmsSR * surroundWeight * gains.SR),
                lfeBeat: gains.LFE <= 0.001 ? 0 : beatRes.beat,
                spectrum: this.spectrumBands,
              };
          this.onLevelsCallback?.(levels);
        }
      }

      const secBucket = Math.floor(elapsed);
      if (frameNowMs - lastTimeEmitMs >= 200 || secBucket !== lastSecondBucket) {
        lastTimeEmitMs = frameNowMs;
        lastSecondBucket = secBucket;
        this.onTimeCallback?.(elapsed, true);
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  unlockAudioContext() {
    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      this.preloadChannelVoices();
    } catch {
      // Ignore unlock failures on headless environments
    }
  }

  private async loadChannelVoiceBuffer(channelId: ChannelId, ctx: AudioContext): Promise<AudioBuffer | null> {
    const cached = this.voiceBuffers[channelId];
    if (cached) return cached;

    const pending = this.voiceLoadPromises[channelId];
    if (pending) return pending;

    const url = CHANNEL_VOICE_AUDIO_URLS[channelId];
    const task = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((bytes) => ctx.decodeAudioData(bytes))
      .then((decoded) => {
        this.voiceBuffers[channelId] = decoded;
        return decoded;
      })
      .catch(() => null)
      .finally(() => {
        delete this.voiceLoadPromises[channelId];
      });

    this.voiceLoadPromises[channelId] = task;
    return task;
  }

  preloadChannelVoices() {
    try {
      const ctx = this.ensureContext();
      const ids: ChannelId[] = ['FL', 'C', 'FR', 'SR', 'SL', 'LFE'];
      for (const id of ids) {
        if (!this.voiceBuffers[id] && !this.voiceLoadPromises[id]) {
          void this.loadChannelVoiceBuffer(id, ctx);
        }
      }
    } catch {
      // Ignore preload errors on restricted environments
    }
  }

  stopCalibrationAudio() {
    this.calibrationToken += 1;
    if (this.calibrationStopFn) {
      try {
        this.calibrationStopFn();
      } catch {
        // Ignore stop cleanup errors
      }
      this.calibrationStopFn = null;
    }
  }

  async playChannelCalibrationVoice(
    channelId: ChannelId,
    options: { onEnd?: () => void; onFallback?: () => void } = {},
  ): Promise<boolean> {
    this.stopCalibrationAudio();
    const token = this.calibrationToken;

    let ctx: AudioContext;
    try {
      ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
    } catch {
      if (token === this.calibrationToken) {
        options.onFallback?.();
      }
      return false;
    }

    if (token !== this.calibrationToken) return false;
    this.preloadChannelVoices();

    const buffer = await this.loadChannelVoiceBuffer(channelId, ctx);
    if (token !== this.calibrationToken) return false;
    if (!buffer) {
      options.onFallback?.();
      return false;
    }

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const voiceGain = ctx.createGain();
    const chGains = computeEffectiveChannelGains(this.channels);
    const activeScale = chGains[channelId] > 0.05 ? chGains[channelId] : 1.0;
    const gainLevel = Math.min(1.25, Math.max(0.85, 1.05 * activeScale));
    voiceGain.gain.setValueAtTime(gainLevel, now);
    src.connect(voiceGain);

    const cleanupNodes: AudioNode[] = [src, voiceGain];
    let lfeOsc: OscillatorNode | null = null;

    const maxDestCh = ctx.destination.maxChannelCount || 2;
    if (maxDestCh >= 6) {
      try {
        ctx.destination.channelCount = 6;
        ctx.destination.channelCountMode = 'explicit';
        ctx.destination.channelInterpretation = 'discrete';
      } catch {
        // Safe fallback on mobile browsers
      }
      const merger = ctx.createChannelMerger(6);
      try {
        merger.channelCount = 6;
        merger.channelCountMode = 'explicit';
        merger.channelInterpretation = 'discrete';
      } catch {
        // Safe fallback
      }
      cleanupNodes.push(merger);

      if (channelId === 'LFE') {
        // Hardware 5.1 AVRs low-pass LFE around 120 Hz: announce clearly via Center while pulsing 62 Hz sub-bass into LFE!
        const lfeSpeakGain = ctx.createGain();
        lfeSpeakGain.gain.setValueAtTime(0.88, now);
        voiceGain.connect(lfeSpeakGain);
        lfeSpeakGain.connect(merger, 0, DISCRETE_51_CHANNEL_INDEX.C);

        lfeOsc = ctx.createOscillator();
        const lfeOscGain = ctx.createGain();
        lfeOsc.type = 'sine';
        lfeOsc.frequency.setValueAtTime(62, now);
        lfeOscGain.gain.setValueAtTime(0.0001, now);
        lfeOscGain.gain.exponentialRampToValueAtTime(0.38, now + 0.05);
        lfeOscGain.gain.setValueAtTime(0.32, now + 0.45);
        lfeOscGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.78);
        lfeOsc.connect(lfeOscGain);
        lfeOscGain.connect(merger, 0, DISCRETE_51_CHANNEL_INDEX.LFE);
        cleanupNodes.push(lfeSpeakGain, lfeOsc, lfeOscGain);
        lfeOsc.start(now);
        lfeOsc.stop(now + 0.8);
      } else {
        voiceGain.connect(merger, 0, DISCRETE_51_CHANNEL_INDEX[channelId]);
      }

      merger.connect(ctx.destination);
    } else {
      const panMap: Record<ChannelId, number> = {
        FL: -0.88,
        C: 0,
        FR: 0.88,
        LFE: 0,
        SL: -1.0,
        SR: 1.0,
      };
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(panMap[channelId], now);
      voiceGain.connect(panner);
      panner.connect(ctx.destination);
      cleanupNodes.push(panner);

      // Subtle surround spatial cue so SL/SR sound unmistakably spacious vs FL/FR on stereo speakers
      if (channelId === 'SL' || channelId === 'SR') {
        const cueDelay = ctx.createDelay(0.05);
        cueDelay.delayTime.setValueAtTime(0.016, now);
        const cueGain = ctx.createGain();
        cueGain.gain.setValueAtTime(0.16, now);
        const cuePan = ctx.createStereoPanner();
        cuePan.pan.setValueAtTime(channelId === 'SL' ? 0.55 : -0.55, now);
        voiceGain.connect(cueDelay);
        cueDelay.connect(cueGain);
        cueGain.connect(cuePan);
        cuePan.connect(ctx.destination);
        cleanupNodes.push(cueDelay, cueGain, cuePan);
      }

      // Warm sub-bass pulse underneath "Subwoofer" announcement
      if (channelId === 'LFE') {
        lfeOsc = ctx.createOscillator();
        const lfeOscGain = ctx.createGain();
        lfeOsc.type = 'sine';
        lfeOsc.frequency.setValueAtTime(62, now);
        lfeOscGain.gain.setValueAtTime(0.0001, now);
        lfeOscGain.gain.exponentialRampToValueAtTime(0.28, now + 0.05);
        lfeOscGain.gain.setValueAtTime(0.22, now + 0.45);
        lfeOscGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.78);
        lfeOsc.connect(lfeOscGain);
        lfeOscGain.connect(ctx.destination);
        cleanupNodes.push(lfeOsc, lfeOscGain);
        lfeOsc.start(now);
        lfeOsc.stop(now + 0.8);
      }
    }

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (this.calibrationStopFn === stopAndCleanup) {
        this.calibrationStopFn = null;
      }
      for (const node of cleanupNodes) {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }
    };

    const stopAndCleanup = () => {
      try {
        src.stop();
      } catch {
        // Ignore already-stopped source
      }
      if (lfeOsc) {
        try {
          lfeOsc.stop();
        } catch {
          // Ignore already-stopped oscillator
        }
      }
      cleanup();
    };

    this.calibrationStopFn = stopAndCleanup;
    src.onended = () => {
      cleanup();
      if (token === this.calibrationToken) {
        options.onEnd?.();
      }
    };

    src.start(now);
    return true;
  }

  async playChannelCalibrationTone(channelId: ChannelId) {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    const freqMap: Record<ChannelId, number> = {
      FL: 440,
      C: 523.25,
      FR: 659.25,
      LFE: 82,
      SL: 349.23,
      SR: 392.0,
    };

    const panMap: Record<ChannelId, number> = {
      FL: -0.82,
      C: 0,
      FR: 0.82,
      LFE: 0,
      SL: -0.96,
      SR: 0.96,
    };

    osc.type = channelId === 'LFE' ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(freqMap[channelId], now);

    const chGains = computeEffectiveChannelGains(this.channels);
    const activeScale = chGains[channelId] > 0.05 ? chGains[channelId] : 1.0;
    const baseLevel = channelId === 'LFE' ? 0.34 : 0.22;
    const targetGain = Math.min(0.38, Math.max(0.18, baseLevel * activeScale));

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(targetGain, now + 0.045);
    gain.gain.setValueAtTime(targetGain * 0.88, now + 0.34);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.52);

    osc.connect(gain);

    const maxDestCh = ctx.destination.maxChannelCount || 2;
    let routeNode: AudioNode;
    if (maxDestCh >= 6) {
      try {
        ctx.destination.channelCount = 6;
        ctx.destination.channelCountMode = 'explicit';
        ctx.destination.channelInterpretation = 'discrete';
      } catch {
        // Safe fallback on mobile browsers
      }
      const merger = ctx.createChannelMerger(6);
      try {
        merger.channelCount = 6;
        merger.channelCountMode = 'explicit';
        merger.channelInterpretation = 'discrete';
      } catch {
        // Safe fallback
      }
      gain.connect(merger, 0, DISCRETE_51_CHANNEL_INDEX[channelId]);
      merger.connect(ctx.destination);
      routeNode = merger;
    } else {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(panMap[channelId], now);
      gain.connect(panner);
      panner.connect(ctx.destination);
      routeNode = panner;
    }

    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
        routeNode.disconnect();
      } catch {
        // Ignore cleanup errors
      }
    };

    osc.start(now);
    osc.stop(now + 0.54);
  }

  dispose() {
    this.stopCalibrationAudio();
    this.stop();
    this.tearDownSpatialGraph();
    if (this.deviceChangeBound && typeof navigator !== 'undefined' && navigator.mediaDevices?.removeEventListener) {
      navigator.mediaDevices.removeEventListener('devicechange', this.handleDeviceChange);
      this.deviceChangeBound = false;
    }
    if (this.mediaSource) {
      try {
        this.mediaSource.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.mediaSource = null;
    }
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.removeAttribute('src');
      this.audioEl.load();
      this.audioEl = null;
    }
    this.revokeCurrentUrl();
    if (this.ctx && this.ctx.state !== 'closed') {
      this.ctx.close().catch(() => undefined);
    }
    this.ctx = null;
  }
}
