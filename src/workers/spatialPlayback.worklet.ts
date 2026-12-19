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
    this.tgtGains = { ...initGains };
    this.curGains = { ...initGains };
    this.gainAlpha = 1 - Math.exp(-1 / (sr * 0.015));
    this.upmix = new StreamingMatrixUpmix51(initGains, initProfile, sr);
    this.rotating8d = new Streaming51Rotating8D(initGains, this.orbitPeriodSec, sr);

    this.port.onmessage = (event: MessageEvent<WorkletMessage>) => {
      const data = event.data;
      if (!data) return;
      if (data.type === 'config') {
        this.tgtGains = { ...data.gains };
        this.profile = data.profile;
        this.isDiscrete6Ch = data.isDiscrete6Ch;
        if (data.mode) {
          this.mode = data.mode;
        }
        if (typeof data.orbitPeriodSec === 'number' && Number.isFinite(data.orbitPeriodSec)) {
          this.orbitPeriodSec = Math.max(2.0, data.orbitPeriodSec);
        }
        this.upmix.setMixConfig(data.gains, data.profile);
        this.rotating8d.setMixConfig(data.gains, this.orbitPeriodSec);
      } else if (data.type === 'reset') {
        this.upmix = new StreamingMatrixUpmix51(this.tgtGains, this.profile, sr);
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

      for (let i = 0; i < frameCount; i++) {
        g0 += (t0 - g0) * a;
        g1 += (t1 - g1) * a;
        g2 += (t2 - g2) * a;
        g3 += (t3 - g3) * a;
        g4 += (t4 - g4) * a;
        g5 += (t5 - g5) * a;

        flOut[i] = softLimit95(in0[i] * g0);
        frOut[i] = softLimit95(in1[i] * g1);
        cOut[i] = softLimit95(in2[i] * g2);
        lfeOut[i] = softLimit95(in3[i] * g3);
        slOut[i] = softLimit95(in4[i] * g4);
        srOut[i] = softLimit95(in5[i] * g5);
      }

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
    return true;
  }
}

registerProcessor('surroundx-matrix-51', SurroundXMatrix51Processor);
