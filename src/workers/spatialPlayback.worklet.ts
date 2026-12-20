import type { ChannelId, UpmixProfile } from '../utils/audioTypes';
import {
  downmixSixChannelsToStereo,
  softLimit95,
  Streaming51Rotating8D,
  StreamingMatrixUpmix51,
} from '../utils/channelMath';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: {
    processorOptions?: Record<string, unknown>;
  }) => AudioWorkletProcessor,
): void;

interface WorkletConfigMessage {
  type: 'config';
  gains: Record<ChannelId, number>;
  profile: UpmixProfile;
  isDiscrete6Ch: boolean;
  mode?: '5.1' | '5.1-8d';
  orbitPeriodSec?: number;
  centerSolo?: boolean;
}

interface WorkletResetMessage {
  type: 'reset';
}

type WorkletMessage = WorkletConfigMessage | WorkletResetMessage;

const ZERO_SILENCE_BLOCK = new Float32Array(256);

class SurroundXMatrix51Processor extends AudioWorkletProcessor {
  private upmix: StreamingMatrixUpmix51;
  private rotating8d: Streaming51Rotating8D;
  private mode: '5.1' | '5.1-8d' = '5.1';
  private orbitPeriodSec = 8.0;
  private isDiscrete6Ch = false;
  private profile: UpmixProfile = 'cinema-pro';
  private centerSolo = false;
  private tgtGains: Record<ChannelId, number> = {
    FL: 1,
    FR: 1,
    C: 1,
    LFE: 1,
    SL: 1,
    SR: 1,
  };
  private curGains: Record<ChannelId, number> = {
    FL: 1,
    FR: 1,
    C: 1,
    LFE: 1,
    SL: 1,
    SR: 1,
  };
  private readonly gainAlpha: number;
  private scratchZero = ZERO_SILENCE_BLOCK;
  // 180 Hz 24 dB/oct (cascaded 2nd-order Butterworth) HPF coeffs & state for discrete 6ch Center
  private readonly cHpB0: number;
  private readonly cHpB1: number;
  private readonly cHpB2: number;
  private readonly cHpA1: number;
  private readonly cHpA2: number;
  private cHp1X1 = 0;
  private cHp1X2 = 0;
  private cHp1Y1 = 0;
  private cHp1Y2 = 0;
  private cHp2X1 = 0;
  private cHp2X2 = 0;
  private cHp2Y1 = 0;
  private cHp2Y2 = 0;
  // SL/SR-only low-mud HPF (300 Hz), crisp hi-hat/air LPF (16 kHz), and damped reverb send/return tank
  private readonly slRing: Float32Array;
  private readonly srRing: Float32Array;
  private readonly slTapDirect: number;
  private readonly srTapDirect: number;
  private readonly slTapDiff: number;
  private readonly srTapDiff: number;
  private slRingIdx = 0;
  private srRingIdx = 0;
  private readonly surAlphaHp: number;
  private readonly surAlphaLp: number;
  private readonly surAlphaDamp: number;
  private slHpX = 0;
  private slHpY = 0;
  private srHpX = 0;
  private srHpY = 0;
  private slLpY = 0;
  private srLpY = 0;
  private slDampY = 0;
  private srDampY = 0;

  constructor(options?: { processorOptions?: Record<string, unknown> }) {
    super();
    const opts = options?.processorOptions ?? {};
    const initGains = (opts.gains as Record<ChannelId, number> | undefined) ?? {
      FL: 1,
      FR: 1,
      C: 1,
      LFE: 1,
      SL: 1,
      SR: 1,
    };
    const initProfile = (opts.profile as UpmixProfile | undefined) ?? 'cinema-pro';
    const sr =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0
        ? sampleRate
        : 48000;

    this.profile = initProfile;
    this.mode = opts.mode === '5.1-8d' ? '5.1-8d' : '5.1';
    this.orbitPeriodSec =
      typeof opts.orbitPeriodSec === 'number' && Number.isFinite(opts.orbitPeriodSec)
        ? Math.max(2.0, opts.orbitPeriodSec)
        : 8.0;
    this.isDiscrete6Ch = Boolean(opts.isDiscrete6Ch);
    const onlyCenterActive =
      initGains.C > 0.001 &&
      initGains.FL <= 0.001 &&
      initGains.FR <= 0.001 &&
      initGains.LFE <= 0.001 &&
      initGains.SL <= 0.001 &&
      initGains.SR <= 0.001;
    this.centerSolo = Boolean(opts.centerSolo) && onlyCenterActive;
    this.tgtGains = { ...initGains };
    this.curGains = { ...initGains };
    this.gainAlpha = 1 - Math.exp(-1 / (sr * 0.015));
    const w0 = (2 * Math.PI * 180) / sr;
    const cosW0 = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
    const a0 = 1 + alpha;
    const onePlusCos = 1 + cosW0;
    this.cHpB0 = (onePlusCos * 0.5) / a0;
    this.cHpB1 = -onePlusCos / a0;
    this.cHpB2 = (onePlusCos * 0.5) / a0;
    this.cHpA1 = (-2 * cosW0) / a0;
    this.cHpA2 = (1 - alpha) / a0;
    const surDt = 1 / sr;
    const surRcHp = 1 / (2 * Math.PI * 300);
    this.surAlphaHp = surRcHp / (surRcHp + surDt);
    const surRcLp = 1 / (2 * Math.PI * 16000);
    this.surAlphaLp = surDt / (surRcLp + surDt);
    const surRcDamp = 1 / (2 * Math.PI * 3200);
    this.surAlphaDamp = surDt / (surRcDamp + surDt);
    this.slTapDirect = Math.max(1, Math.round(sr * 0.011));
    this.srTapDirect = Math.max(1, Math.round(sr * 0.015));
    this.slTapDiff = Math.max(2, Math.round(sr * 0.026));
    this.srTapDiff = Math.max(2, Math.round(sr * 0.031));
    this.slRing = new Float32Array(this.slTapDiff + 1);
    this.srRing = new Float32Array(this.srTapDiff + 1);
    this.upmix = new StreamingMatrixUpmix51(initGains, initProfile, sr, this.centerSolo);
    this.rotating8d = new Streaming51Rotating8D(initGains, this.orbitPeriodSec, sr);

    this.port.onmessage = (event: MessageEvent<WorkletMessage>) => {
      const data = event.data;
      if (!data) return;
      if (data.type === 'config') {
        this.tgtGains = { ...data.gains };
        this.profile = data.profile;
        this.isDiscrete6Ch = data.isDiscrete6Ch;
        const onlyCenterActive =
          data.gains.C > 0.001 &&
          data.gains.FL <= 0.001 &&
          data.gains.FR <= 0.001 &&
          data.gains.LFE <= 0.001 &&
          data.gains.SL <= 0.001 &&
          data.gains.SR <= 0.001;
        this.centerSolo = Boolean(data.centerSolo) && onlyCenterActive;
        if (data.mode) {
          this.mode = data.mode;
        }
        if (typeof data.orbitPeriodSec === 'number' && Number.isFinite(data.orbitPeriodSec)) {
          this.orbitPeriodSec = Math.max(2.0, data.orbitPeriodSec);
        }
        this.upmix.setMixConfig(data.gains, data.profile, this.centerSolo);
        this.rotating8d.setMixConfig(data.gains, this.orbitPeriodSec);
      } else if (data.type === 'reset') {
        this.upmix = new StreamingMatrixUpmix51(this.tgtGains, this.profile, sr, this.centerSolo);
        this.rotating8d = new Streaming51Rotating8D(this.tgtGains, this.orbitPeriodSec, sr);
      }
    };
  }

  private getSilence(length: number): Float32Array {
    if (length > this.scratchZero.length) {
      this.scratchZero = new Float32Array(length);
    }
    return this.scratchZero;
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out6 = outputs[0];
    const out2 = outputs[1];
    if (!out6 || out6.length < 6) {
      return true;
    }

    const frameCount = out6[0]?.length ?? 128;
    const input = inputs[0];

    const flOut = out6[0];
    const frOut = out6[1];
    const cOut = out6[2];
    const lfeOut = out6[3];
    const slOut = out6[4];
    const srOut = out6[5];
    const stL = out2?.[0] ?? this.getSilence(frameCount);
    const stR = out2?.[1] ?? stL;

    if (!input || input.length === 0) {
      flOut.fill(0);
      frOut.fill(0);
      cOut.fill(0);
      lfeOut.fill(0);
      slOut.fill(0);
      srOut.fill(0);
      if (out2?.[0]) out2[0].fill(0);
      if (out2?.[1]) out2[1].fill(0);
      return true;
    }

    if (this.mode === '5.1-8d') {
      const leftIn = input[0];
      const rightIn = input.length > 1 && input[1] ? input[1] : leftIn;
      this.rotating8d.processStereoBlockToSixAndDownmix(
        leftIn,
        rightIn,
        flOut,
        frOut,
        cOut,
        lfeOut,
        slOut,
        srOut,
        stL,
        stR,
        frameCount,
      );
      return true;
    }

    // Strictly clear Center (C) and LFE output buffers before any summing/routing.
    // Guard: previous multi-solo explicitSolo=true could re-enable raw L+R Center sum while LFE was active.
    cOut.fill(0);
    if (lfeOut !== cOut) {
      lfeOut.fill(0);
    }

    if (this.isDiscrete6Ch && input.length >= 6) {
      const in0 = input[0];
      const in1 = input[1] ?? in0;
      const in2 = input[2] ?? this.getSilence(frameCount);
      const in3 = input[3] ?? this.getSilence(frameCount);
      const in4 = input[4] ?? this.getSilence(frameCount);
      const in5 = input[5] ?? this.getSilence(frameCount);

      let g0 = this.curGains.FL;
      let g1 = this.curGains.FR;
      let g2 = this.curGains.C;
      let g3 = this.curGains.LFE;
      let g4 = this.curGains.SL;
      let g5 = this.curGains.SR;
      const t0 = this.tgtGains.FL;
      const t1 = this.tgtGains.FR;
      const t2 = this.tgtGains.C;
      const t3 = this.tgtGains.LFE;
      const t4 = this.tgtGains.SL;
      const t5 = this.tgtGains.SR;
      const a = this.gainAlpha;

      const b0 = this.cHpB0;
      const b1 = this.cHpB1;
      const b2 = this.cHpB2;
      const a1 = this.cHpA1;
      const a2 = this.cHpA2;
      let hx1 = this.cHp1X1;
      let hx2 = this.cHp1X2;
      let hy1 = this.cHp1Y1;
      let hy2 = this.cHp1Y2;
      let jx1 = this.cHp2X1;
      let jx2 = this.cHp2X2;
      let jy1 = this.cHp2Y1;
      let jy2 = this.cHp2Y2;

      const surWet = this.profile === 'ambient-hall' ? 0.42 : this.profile === 'cinema-pro' ? 0.24 : 0;
      const surFb = this.profile === 'ambient-hall' ? 0.34 : this.profile === 'cinema-pro' ? 0.20 : 0;
      const slRing = this.slRing;
      const srRing = this.srRing;
      const slLen = slRing.length;
      const srLen = srRing.length;
      const slTapDir = this.slTapDirect;
      const srTapDir = this.srTapDirect;
      const slTapD = this.slTapDiff;
      const srTapD = this.srTapDiff;
      const sHpA = this.surAlphaHp;
      const sLpA = this.surAlphaLp;
      const sDmpA = this.surAlphaDamp;
      let sIdxL = this.slRingIdx;
      let sIdxR = this.srRingIdx;
      let sHpXL = this.slHpX;
      let sHpYL = this.slHpY;
      let sHpXR = this.srHpX;
      let sHpYR = this.srHpY;
      let sLpYL = this.slLpY;
      let sLpYR = this.srLpY;
      let sDmpYL = this.slDampY;
      let sDmpYR = this.srDampY;

      for (let i = 0; i < frameCount; i++) {
        g0 += (t0 - g0) * a;
        g1 += (t1 - g1) * a;
        g2 += (t2 - g2) * a;
        g3 += (t3 - g3) * a;
        g4 += (t4 - g4) * a;
        g5 += (t5 - g5) * a;

        const cIn = in2[i];
        const cy1 = b0 * cIn + b1 * hx1 + b2 * hx2 - a1 * hy1 - a2 * hy2;
        hx2 = hx1;
        hx1 = cIn;
        hy2 = hy1;
        hy1 = cy1;
        const cFiltered = b0 * cy1 + b1 * jx1 + b2 * jx2 - a1 * jy1 - a2 * jy2;
        jx2 = jx1;
        jx1 = cy1;
        jy2 = jy1;
        jy1 = cFiltered;

        // SL/SR-only 300 Hz low-mud HPF + 16 kHz hi-hat/air LPF + preset reverb send/wet return
        const rawSL = in4[i];
        const hpSL = sHpA * (sHpYL + rawSL - sHpXL);
        sHpXL = rawSL;
        sHpYL = hpSL;
        sLpYL = sLpYL + sLpA * (hpSL - sLpYL);
        slRing[sIdxL] = sLpYL + (surWet > 0 ? sDmpYL * surFb : 0);
        let tdL = sIdxL - slTapDir;
        if (tdL < 0) tdL += slLen;
        let outSL = slRing[tdL];
        if (surWet > 0) {
          let tfL = sIdxL - slTapD;
          if (tfL < 0) tfL += slLen;
          sDmpYL = sDmpYL + sDmpA * (slRing[tfL] - sDmpYL);
          outSL = outSL * (1 - surWet * 0.25) + sDmpYL * surWet;
        }
        if (++sIdxL >= slLen) sIdxL = 0;

        const rawSR = in5[i];
        const hpSR = sHpA * (sHpYR + rawSR - sHpXR);
        sHpXR = rawSR;
        sHpYR = hpSR;
        sLpYR = sLpYR + sLpA * (hpSR - sLpYR);
        srRing[sIdxR] = sLpYR + (surWet > 0 ? sDmpYR * surFb : 0);
        let tdR = sIdxR - srTapDir;
        if (tdR < 0) tdR += srLen;
        let outSR = srRing[tdR];
        if (surWet > 0) {
          let tfR = sIdxR - srTapD;
          if (tfR < 0) tfR += srLen;
          sDmpYR = sDmpYR + sDmpA * (srRing[tfR] - sDmpYR);
          outSR = outSR * (1 - surWet * 0.25) + sDmpYR * surWet;
        }
        if (++sIdxR >= srLen) sIdxR = 0;

        flOut[i] = softLimit95(in0[i] * g0);
        frOut[i] = softLimit95(in1[i] * g1);
        cOut[i] = softLimit95(cFiltered * g2);
        lfeOut[i] = softLimit95(in3[i] * g3);
        slOut[i] = softLimit95(outSL * g4);
        srOut[i] = softLimit95(outSR * g5);
      }

      this.slRingIdx = sIdxL;
      this.srRingIdx = sIdxR;
      this.slHpX = sHpXL;
      this.slHpY = sHpYL;
      this.srHpX = sHpXR;
      this.srHpY = sHpYR;
      this.slLpY = sLpYL;
      this.srLpY = sLpYR;
      this.slDampY = sDmpYL;
      this.srDampY = sDmpYR;
      this.cHp1X1 = hx1;
      this.cHp1X2 = hx2;
      this.cHp1Y1 = hy1;
      this.cHp1Y2 = hy2;
      this.cHp2X1 = jx1;
      this.cHp2X2 = jx2;
      this.cHp2Y1 = jy1;
      this.cHp2Y2 = jy2;
      this.curGains.FL = g0;
      this.curGains.FR = g1;
      this.curGains.C = g2;
      this.curGains.LFE = g3;
      this.curGains.SL = g4;
      this.curGains.SR = g5;

      if (out2 && out2.length >= 2) {
        downmixSixChannelsToStereo(
          flOut,
          frOut,
          cOut,
          lfeOut,
          slOut,
          srOut,
          out2[0],
          out2[1],
          frameCount,
          0,
        );
      }
      return true;
    }

    const leftIn = input[0];
    const rightIn = input.length > 1 && input[1] ? input[1] : leftIn;
    this.upmix.processStereoBlockToSixAndDownmix(
      leftIn,
      rightIn,
      flOut,
      frOut,
      cOut,
      lfeOut,
      slOut,
      srOut,
      stL,
      stR,
      frameCount,
    );
    // Post-process strict per-bus mute isolation on Worklet Output 0 (discrete 5.1)
    if (this.tgtGains.C <= 0.001 && this.curGains.C <= 1e-6) {
      cOut.fill(0);
    }
    if (this.tgtGains.LFE <= 0.001 && this.curGains.LFE <= 1e-6 && lfeOut !== cOut) {
      lfeOut.fill(0);
    }
    return true;
  }
}

registerProcessor('surroundx-matrix-51', SurroundXMatrix51Processor);
