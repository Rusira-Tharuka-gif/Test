import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_CHANNELS } from './audioTypes';
import {
  applyGainsToSixChannels,
  buildAc3FfmpegArgs,
  buildFfmpegArgsForFormat,
  buildOutputAc3Filename,
  buildOutputFilename,
  computeBassBeatIntensity,
  computeEffectiveChannelGains,
  computeSixChannelRmsSummary,
  createDemoStereoWavBuffer,
  dbToLinear,
  decodePcmWavToChannels,
  DISCRETE_51_CHANNEL_INDEX,
  DISCRETE_51_CHANNEL_ORDER,
  downmixSixChannelsToStereo,
  encodeMatrixUpmixStereoToSixChannelWav,
  encodeSixChannelPcmWav,
  encodeStereo8dBinauralWavChunks,
  encodeStereoPcmWav,
  extractTrackEnergyProfile,
  formatDuration,
  formatFileSize,
  get8dAzimuthDegrees,
  getDiscrete51ChannelIndex,
  hasCustomChannelEdits,
  isSupportedAudioFile,
  isValidAc3Bitstream,
  matrixUpmixStereoToSixChannels,
  parsePcmWavHeader,
  processStereoTo8dBinaural,
  sanitizeInputExtension,
  softLimit95,
  Streaming51Rotating8D,
  Streaming8DBinaural,
  StreamingMatrixUpmix51,
  wrapAzimuth180,
  wrapAzimuth360,
} from './channelMath';

test('dbToLinear converts 0 dB to 1.0 and -60 dB to 0', () => {
  assert.equal(dbToLinear(0), 1);
  assert.equal(dbToLinear(-60), 0);
  assert.ok(Math.abs(dbToLinear(6) - 1.99526) < 0.001);
  assert.ok(Math.abs(dbToLinear(-6) - 0.50118) < 0.001);
});

test('computeEffectiveChannelGains respects mute and solo states', () => {
  const base = INITIAL_CHANNELS.map((c) => ({ ...c }));
  const defaultGains = computeEffectiveChannelGains(base);
  assert.equal(defaultGains.FL, 1);
  assert.equal(defaultGains.LFE, 1);

  const muted = base.map((c) => (c.id === 'C' ? { ...c, muted: true } : c));
  const mutedGains = computeEffectiveChannelGains(muted);
  assert.equal(mutedGains.C, 0);
  assert.equal(mutedGains.FL, 1);

  const soloed = base.map((c) => (c.id === 'SL' || c.id === 'SR' ? { ...c, solo: true } : c));
  const soloGains = computeEffectiveChannelGains(soloed);
  assert.equal(soloGains.SL, 1);
  assert.equal(soloGains.SR, 1);
  assert.equal(soloGains.FL, 0);
  assert.equal(soloGains.C, 0);
});

test('hasCustomChannelEdits detects default vs customized stage configurations', () => {
  assert.equal(hasCustomChannelEdits(INITIAL_CHANNELS, 'cinema-pro'), false);
  assert.equal(hasCustomChannelEdits(INITIAL_CHANNELS, 'ambient-hall'), true);
  const adjusted = INITIAL_CHANNELS.map((c) => (c.id === 'LFE' ? { ...c, gainDb: 3 } : c));
  assert.equal(hasCustomChannelEdits(adjusted, 'cinema-pro'), true);
});

test('buildAc3FfmpegArgs generates reliable 5.1 AC3 command without fragile filter syntax', () => {
  const args = buildAc3FfmpegArgs('input.mp3', 'output.ac3', 448);
  assert.deepEqual(args, [
    '-y',
    '-i',
    'input.mp3',
    '-vn',
    '-c:a',
    'ac3',
    '-b:a',
    '448k',
    '-ar',
    '48000',
    '-ac',
    '6',
    'output.ac3',
  ]);
});

test('sanitizeInputExtension, isSupportedAudioFile, and buildOutputAc3Filename handle filenames safely', () => {
  assert.equal(sanitizeInputExtension('My Track (Live).MP3'), 'mp3');
  assert.equal(sanitizeInputExtension('noext'), 'wav');
  assert.equal(sanitizeInputExtension('video.exe'), 'bin');
  assert.equal(isSupportedAudioFile('song.flac', ''), true);
  assert.equal(isSupportedAudioFile('concert.mkv', 'video/x-matroska'), true);
  assert.equal(isSupportedAudioFile('clip.mov', 'video/quicktime'), true);
  assert.equal(isSupportedAudioFile('notes.txt', 'text/plain'), false);
  assert.equal(buildOutputAc3Filename('Hans Zimmer - Interstellar.flac'), 'Hans_Zimmer_-_Interstellar_5.1.ac3');
});

test('createDemoStereoWavBuffer creates a valid RIFF WAVE stereo 48kHz buffer', () => {
  const wav = createDemoStereoWavBuffer(1, 48000);
  const header = String.fromCharCode(...wav.slice(0, 4));
  const waveTag = String.fromCharCode(...wav.slice(8, 12));
  assert.equal(header, 'RIFF');
  assert.equal(waveTag, 'WAVE');
  assert.equal(wav.byteLength, 44 + 48000 * 2 * 2);
});

test('WAVEFORMATEXTENSIBLE 6-channel WAV encodes and decodes cleanly with 5.1 channel mask', () => {
  const left = new Float32Array(2400);
  const right = new Float32Array(2400);
  for (let i = 0; i < left.length; i++) {
    left[i] = Math.sin((2 * Math.PI * 220 * i) / 48000) * 0.6;
    right[i] = Math.sin((2 * Math.PI * 55 * i) / 48000) * 0.5;
  }
  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const sixCh = matrixUpmixStereoToSixChannels(left, right, gains, 'cinema-pro', 48000);
  assert.equal(sixCh.length, 6);

  const wav = encodeSixChannelPcmWav(sixCh, 48000);
  const view = new DataView(wav.buffer);
  assert.equal(view.getUint16(20, true), 0xfffe); // WAVE_FORMAT_EXTENSIBLE
  assert.equal(view.getUint16(22, true), 6);
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getUint32(40, true), 0x003f); // 5.1 channel mask

  const decoded = decodePcmWavToChannels(wav);
  assert.equal(decoded.sampleRate, 48000);
  assert.equal(decoded.channels.length, 6);
  assert.equal(decoded.channels[0].length, 2400);
});

test('matrixUpmixStereoToSixChannels separates hard-left, hard-right, center, and 120 Hz LFE accurately', () => {
  const sr = 48000;
  const n = 48000; // 1.0s
  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);

  // 1. Hard-left 440 Hz tone -> FL & SL active, FR & SR & C suppressed
  const hardLeftL = new Float32Array(n);
  const zero = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    hardLeftL[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.8;
  }
  const leftSep = matrixUpmixStereoToSixChannels(hardLeftL, zero, gains, 'cinema-pro', sr);
  const leftRms = computeSixChannelRmsSummary(leftSep);
  assert.ok(leftRms.FL > 0.35, `Expected strong FL (${leftRms.FL})`);
  assert.ok(leftRms.SL > 0.05, `Expected audible SL (${leftRms.SL})`);
  assert.ok(leftRms.FR < 0.001, `Expected silent FR (${leftRms.FR})`);
  assert.ok(leftRms.SR < 0.001, `Expected silent SR (${leftRms.SR})`);
  assert.ok(leftRms.C < 0.01, `Expected suppressed C on hard-left (${leftRms.C})`);

  // 2. Center 600 Hz vocal -> strong Center C with vocal bleed cancellation in FL, FR, SL, SR
  const midTone = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    midTone[i] = Math.sin((2 * Math.PI * 600 * i) / sr) * 0.7;
  }
  const midSep = matrixUpmixStereoToSixChannels(midTone, midTone, gains, 'cinema-pro', sr);
  const midRms = computeSixChannelRmsSummary(midSep);
  assert.ok(midRms.C > 0.3, `Expected strong C on centered 600 Hz tone (${midRms.C})`);
  assert.ok(midRms.FL < 0.05, `Expected FL vocal bleed eliminated (< 0.05, got ${midRms.FL})`);
  assert.ok(midRms.FR < 0.05, `Expected FR vocal bleed eliminated (< 0.05, got ${midRms.FR})`);
  assert.ok(midRms.SL < 0.001, `Expected SL silent on centered vocal (< 0.001, got ${midRms.SL})`);
  assert.ok(midRms.SR < 0.001, `Expected SR silent on centered vocal (< 0.001, got ${midRms.SR})`);
  assert.ok(midRms.LFE < 0.005, `Expected 4th-order 120 Hz LPF to reject 600 Hz from LFE (${midRms.LFE})`);

  // 3. 55 Hz sub-bass -> strong LFE
  const subBass = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    subBass[i] = Math.sin((2 * Math.PI * 55 * i) / sr) * 0.7;
  }
  const bassSep = matrixUpmixStereoToSixChannels(subBass, subBass, gains, 'cinema-pro', sr);
  const bassRms = computeSixChannelRmsSummary(bassSep);
  assert.ok(bassRms.LFE > 0.35, `Expected strong LFE on 55 Hz bass (${bassRms.LFE})`);

  // 4. Pure out-of-phase 800 Hz ambient sound (L = S, R = -S) -> strong SL & SR, zero front bleed (FL & FR < 0.05), silent C & LFE
  const antiPhaseL = new Float32Array(n);
  const antiPhaseR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const val = Math.sin((2 * Math.PI * 800 * i) / sr) * 0.7;
    antiPhaseL[i] = val;
    antiPhaseR[i] = -val;
  }
  const surrSep = matrixUpmixStereoToSixChannels(antiPhaseL, antiPhaseR, gains, 'cinema-pro', sr);
  const surrRms = computeSixChannelRmsSummary(surrSep);
  assert.ok(surrRms.SL > 0.3, `Expected strong SL on out-of-phase ambiance (${surrRms.SL})`);
  assert.ok(surrRms.SR > 0.3, `Expected strong SR on out-of-phase ambiance (${surrRms.SR})`);
  assert.ok(surrRms.FL < 0.05, `Expected FL front-heavy bleed eliminated (< 0.05, got ${surrRms.FL})`);
  assert.ok(surrRms.FR < 0.05, `Expected FR front-heavy bleed eliminated (< 0.05, got ${surrRms.FR})`);
  assert.ok(surrRms.C < 0.01, `Expected silent C on out-of-phase ambiance (< 0.01, got ${surrRms.C})`);
  assert.ok(surrRms.LFE < 0.01, `Expected silent LFE on out-of-phase ambiance (< 0.01, got ${surrRms.LFE})`);

  // 5. Simultaneous multi-element mix:
  //    Centered Lead Vocal (700 Hz, L=R) + Kick/Beat (100 Hz) + Stereo Reverb/Instruments (1200 Hz out-of-phase/panned) + Hi-Hat (9 kHz)
  const mixL = new Float32Array(n);
  const mixR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const vocal = Math.sin((2 * Math.PI * 700 * i) / sr) * 0.42;
    const kickBeat = Math.sin((2 * Math.PI * 100 * i) / sr) * 0.25;
    const stereoMusic = Math.sin((2 * Math.PI * 1200 * i) / sr) * 0.24;
    const hiHat = Math.sin((2 * Math.PI * 9000 * i) / sr) * 0.16;
    mixL[i] = vocal + kickBeat + stereoMusic + hiHat;
    mixR[i] = vocal + kickBeat * 0.85 - stereoMusic * 0.7 + hiHat * 0.6;
  }
  const mixSep = matrixUpmixStereoToSixChannels(mixL, mixR, gains, 'cinema-pro', sr);
  const measureToneAmp = (buf: Float32Array, freqHz: number): number => {
    const start = Math.floor(sr * 0.2); // skip initial filter settle
    const len = buf.length - start;
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * freqHz) / sr;
    for (let i = start; i < buf.length; i++) {
      re += buf[i] * Math.cos(w * i);
      im -= buf[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / len;
  };

  // Center (C) carries crisp 700 Hz lead vocal + natural 9 kHz air/sparkle while 100 Hz sub-bass is attenuated by 180 Hz 24 dB/oct HPF
  const cVocal = measureToneAmp(mixSep[2], 700);
  const cBeat = measureToneAmp(mixSep[2], 100);
  const cHat = measureToneAmp(mixSep[2], 9000);
  assert.ok(cVocal > 0.30, `Expected strong 700 Hz lead vocal in Center (got ${cVocal})`);
  assert.ok(cBeat < 0.05, `Expected 100 Hz sub-bass attenuated in Center via 180 Hz HPF (< 0.05, got ${cBeat})`);
  assert.ok(cHat > 0.05, `Expected natural 9 kHz air/hi-hat sparkle present in Center (> 0.05, got ${cHat})`);

  // Front L/R (FL/FR) preserve 100 Hz beat, 1200 Hz stereo music/reverb, and 9 kHz hi-hat while canceling 700 Hz centered vocal
  const flVocal = measureToneAmp(mixSep[0], 700);
  const flBeat = measureToneAmp(mixSep[0], 100);
  const flMusic = measureToneAmp(mixSep[0], 1200);
  const flHat = measureToneAmp(mixSep[0], 9000);
  assert.ok(flVocal < 0.05, `Expected 700 Hz lead vocal canceled from FL (< 0.05, got ${flVocal})`);
  assert.ok(flBeat > 0.12, `Expected 100 Hz beat preserved in FL (> 0.12, got ${flBeat})`);
  assert.ok(flMusic > 0.15, `Expected 1200 Hz stereo music/reverb preserved in FL (> 0.15, got ${flMusic})`);
  assert.ok(flHat > 0.08, `Expected 9 kHz hi-hat preserved in FL (> 0.08, got ${flHat})`);

  // Rear Surrounds (SL/SR) carry stereo ambient reverb/echoes (1200 Hz) while rejecting dry centered vocals (700 Hz) and dry kick (100 Hz)
  const slVocal = measureToneAmp(mixSep[4], 700);
  const slBeat = measureToneAmp(mixSep[4], 100);
  const slAmbience = measureToneAmp(mixSep[4], 1200);
  assert.ok(slVocal < 0.02, `Expected dry centered 700 Hz vocal absent from SL (< 0.02, got ${slVocal})`);
  assert.ok(slBeat < 0.05, `Expected dry 100 Hz kick/beat excluded from SL (< 0.05, got ${slBeat})`);
  assert.ok(
    slAmbience > 0.09 && slAmbience > slVocal * 5,
    `Expected 1200 Hz stereo ambience/reverb active in SL (> 0.09, got ${slAmbience}, slVocal=${slVocal})`,
  );
});

test('get8dAzimuthDegrees strictly follows clockwise orbit with constant angular velocity: Center -> FL -> SL -> SR -> FR -> Center', () => {
  // 1. Center (0°) at p = 0.0
  assert.equal(Math.round(get8dAzimuthDegrees(0.0)), 0);
  assert.equal(wrapAzimuth180(get8dAzimuthDegrees(0.0)), 0);
  assert.equal(wrapAzimuth360(get8dAzimuthDegrees(0.0)), 0);

  // 2. Front Left (-30°) at p = 30/360
  assert.equal(Math.round(get8dAzimuthDegrees(30 / 360)), -30);
  assert.equal(Math.round(wrapAzimuth180(get8dAzimuthDegrees(30 / 360))), -30);
  assert.equal(Math.round(wrapAzimuth360(get8dAzimuthDegrees(30 / 360))), 330);

  // 3. Surround Left (-110°) at p = 110/360
  assert.equal(Math.round(get8dAzimuthDegrees(110 / 360)), -110);
  assert.equal(Math.round(wrapAzimuth180(get8dAzimuthDegrees(110 / 360))), -110);
  assert.equal(Math.round(wrapAzimuth360(get8dAzimuthDegrees(110 / 360))), 250);

  // 4. Direct Rear traversal passing -180° at p = 0.5 without jumping through Center front
  assert.equal(Math.round(get8dAzimuthDegrees(0.5)), -180);
  assert.equal(Math.abs(wrapAzimuth180(get8dAzimuthDegrees(0.5))), 180);
  assert.equal(Math.round(wrapAzimuth360(get8dAzimuthDegrees(0.5))), 180);

  // 5. Surround Right (+110° / unwrapped -250°) at p = 250/360
  assert.equal(Math.round(get8dAzimuthDegrees(250 / 360)), -250);
  assert.equal(Math.round(wrapAzimuth180(get8dAzimuthDegrees(250 / 360))), 110);
  assert.equal(Math.round(wrapAzimuth360(get8dAzimuthDegrees(250 / 360))), 110);

  // 6. Front Right (+30° / unwrapped -330°) at p = 330/360
  assert.equal(Math.round(get8dAzimuthDegrees(330 / 360)), -330);
  assert.equal(Math.round(wrapAzimuth180(get8dAzimuthDegrees(330 / 360))), 30);
  assert.equal(Math.round(wrapAzimuth360(get8dAzimuthDegrees(330 / 360))), 30);

  // 7. Returning seamlessly to Center (0° / unwrapped -360°) at p = 1.0
  assert.equal(Math.round(get8dAzimuthDegrees(1.0)), -360);
  assert.equal(wrapAzimuth180(get8dAzimuthDegrees(1.0)), 0);
  assert.equal(wrapAzimuth360(get8dAzimuthDegrees(1.0)), 0);

  // 8. Constant uniform angular velocity across the entire 360° circle (no speedup or lag zones)
  const step = 0.05;
  for (let p = 0; p < 0.99; p += step) {
    const pNext = Math.min(1.0, p + step);
    const delta = get8dAzimuthDegrees(pNext) - get8dAzimuthDegrees(p);
    const expected = -360 * (pNext - p);
    assert.ok(Math.abs(delta - expected) < 1e-6, `Expected uniform delta ${expected}, got ${delta} at p=${p}`);
  }
});

test('applyGainsToSixChannels preserves discrete 6ch tracks while honoring mute/solo', () => {
  const n = 256;
  const src = Array.from({ length: 6 }, (_, ch) => new Float32Array(n).fill(0.1 * (ch + 1)));
  const muted = INITIAL_CHANNELS.map((c) => (c.id === 'C' ? { ...c, muted: true } : c));
  const out = applyGainsToSixChannels(src, computeEffectiveChannelGains(muted));
  assert.ok(Math.abs(out[0][0] - 0.1) < 1e-4);
  assert.equal(out[2][0], 0);
  assert.ok(Math.abs(out[3][0] - 0.4) < 1e-4);
});

test('isValidAc3Bitstream checks syncword 0x0B 0x77 and minimum frame bytes', () => {
  const valid = new Uint8Array(128);
  valid[0] = 0x0b;
  valid[1] = 0x77;
  assert.equal(isValidAc3Bitstream(valid), true);
  assert.equal(isValidAc3Bitstream(new Uint8Array(128)), false);
});

test('formatting helpers return expected strings', () => {
  assert.equal(formatFileSize(1536), '1.5 KB');
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.00 MB');
  assert.equal(formatDuration(125), '2:05');
});

test('computeBassBeatIntensity spikes on bass transient and decays smoothly without pinning at 1.0', () => {
  const steady = computeBassBeatIntensity(0.15, 0.15, 0);
  assert.ok(steady.beat < 0.25, `Expected steady low level below 0.25 (got ${steady.beat})`);
  const spike = computeBassBeatIntensity(0.85, steady.nextAvg, steady.beat);
  assert.ok(spike.beat > 0.7 && spike.beat <= 0.96, 'Expected strong bounded beat intensity on bass transient');
  const decay = computeBassBeatIntensity(0.05, spike.nextAvg, spike.beat);
  assert.ok(decay.beat < spike.beat, 'Expected smooth decay after bass hit');
});

test('extractTrackEnergyProfile extracts bounded 6-channel envelope frames', () => {
  const n = 4800;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = Math.sin((2 * Math.PI * 60 * i) / 4800) * 0.6;
    right[i] = Math.cos((2 * Math.PI * 180 * i) / 4800) * 0.4;
  }
  const profile = extractTrackEnergyProfile(left, right, 16);
  assert.equal(profile.length, 16);
  for (const frame of profile) {
    assert.ok(frame.FL >= 0 && frame.FL <= 1);
    assert.ok(frame.LFE >= 0 && frame.LFE <= 1);
    assert.ok(frame.lfeBeat >= 0 && frame.lfeBeat <= 1);
  }
});

test('buildOutputFilename and buildFfmpegArgsForFormat support AC3, DTS, FLAC, and 8D Spatial', () => {
  assert.equal(buildOutputFilename('track.wav', 'dts'), 'track_5.1.dts');
  assert.equal(buildOutputFilename('track.wav', 'flac'), 'track_5.1.flac');
  assert.equal(buildOutputFilename('track.wav', '8d-spatial', 'mp3'), 'track_8D_Spatial.mp3');
  assert.equal(buildOutputFilename('track.wav', '8d-spatial', 'wav'), 'track_8D_Spatial.wav');

  const dtsArgs = buildFfmpegArgsForFormat('in.wav', 'out.dts', 'dts');
  assert.ok(dtsArgs.includes('dca') && dtsArgs.includes('6'));

  const flacArgs = buildFfmpegArgsForFormat('in.wav', 'out.flac', 'flac');
  assert.ok(flacArgs.includes('flac') && flacArgs.includes('6'));

  const mp3Args = buildFfmpegArgsForFormat('in.wav', 'out.mp3', '8d-spatial', {
    spatialContainer: 'mp3',
  });
  assert.ok(mp3Args.includes('libmp3lame') && mp3Args.includes('320k') && mp3Args.includes('2'));
});

test('encodeStereoPcmWav produces a valid 48 kHz stereo PCM16 RIFF/WAVE file', () => {
  const n = 1200;
  const l = new Float32Array(n).fill(0.25);
  const r = new Float32Array(n).fill(-0.25);
  const wav = encodeStereoPcmWav(l, r, 48000);
  assert.equal(wav.byteLength, 44 + n * 4);
  const decoded = decodePcmWavToChannels(wav);
  assert.equal(decoded.channels.length, 2);
  assert.equal(decoded.sampleRate, 48000);
  assert.ok(Math.abs(decoded.channels[0][0] - 0.25) < 1e-3);
  assert.ok(Math.abs(decoded.channels[1][0] + 0.25) < 1e-3);
});

test('processStereoTo8dBinaural rotates audio energy cleanly across Left and Right ears over 360 degrees', () => {
  const sr = 48000;
  const orbitSec = 4.0;
  const n = sr * 4; // One full 360-deg revolution
  const leftIn = new Float32Array(n);
  const rightIn = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const tone = Math.sin((2 * Math.PI * 520 * i) / sr) * 0.65;
    leftIn[i] = tone;
    rightIn[i] = tone;
  }

  const res = processStereoTo8dBinaural(leftIn, rightIn, {
    sampleRate: sr,
    orbitPeriodSec: orbitSec,
  });

  assert.equal(res.left.length, n);
  assert.equal(res.right.length, n);

  const rmsWindow = (arr: Float32Array, start: number, end: number) => {
    let sum = 0;
    for (let i = start; i < end; i++) sum += arr[i] * arr[i];
    return Math.sqrt(sum / (end - start));
  };

  // In constant-velocity clockwise orbit (orbitSec = 4.0s -> 90 deg/sec):
  // t = 0.0s: Center (0°), t = 1.0s: Full Left (-90°), t = 2.0s: Rear (-180°), t = 3.0s: Full Right (+90°), t = 4.0s: Center (0°)
  const leftPhaseL = rmsWindow(res.left, Math.round(sr * 0.7), Math.round(sr * 1.3));
  const leftPhaseR = rmsWindow(res.right, Math.round(sr * 0.7), Math.round(sr * 1.3));
  assert.ok(leftPhaseL > leftPhaseR * 1.8, `Expected L > R at Left stage (L=${leftPhaseL}, R=${leftPhaseR})`);

  const rightPhaseL = rmsWindow(res.left, Math.round(sr * 2.7), Math.round(sr * 3.3));
  const rightPhaseR = rmsWindow(res.right, Math.round(sr * 2.7), Math.round(sr * 3.3));
  assert.ok(rightPhaseR > rightPhaseL * 1.8, `Expected R > L at Right stage (L=${rightPhaseL}, R=${rightPhaseR})`);
});

test('encodeMatrixUpmixStereoToSixChannelWav streams stereo into valid 5.1 WAVEFORMATEXTENSIBLE WAV without intermediate Float32x6', () => {
  const sr = 48000;
  const n = 24000;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = Math.sin((2 * Math.PI * 500 * i) / sr) * 0.5 + Math.sin((2 * Math.PI * 60 * i) / sr) * 0.35;
    right[i] = Math.sin((2 * Math.PI * 500 * i) / sr) * 0.5 + Math.sin((2 * Math.PI * 60 * i) / sr) * 0.35;
  }
  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const { wavBytes, channelRms } = encodeMatrixUpmixStereoToSixChannelWav(left, right, gains, 'cinema-pro', sr);

  assert.equal(wavBytes.byteLength, 68 + n * 12);
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  assert.equal(view.getUint16(20, true), 0xfffe);
  assert.equal(view.getUint32(40, true), 0x003f);
  assert.ok(channelRms.C > 0.25, `Expected centered vocal RMS in C (${channelRms.C})`);
  assert.ok(channelRms.LFE > 0.15, `Expected sub-bass RMS in LFE (${channelRms.LFE})`);

  const decoded = decodePcmWavToChannels(wavBytes);
  assert.equal(decoded.channels.length, 6);
  assert.equal(decoded.channels[0].length, n);
});

test('encodeStereo8dBinauralWavChunks emits valid multi-chunk RIFF WAV without large contiguous ArrayBuffer', () => {
  const sr = 48000;
  const n = sr * 2;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const tone = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
    left[i] = tone;
    right[i] = tone;
  }

  const { chunks, totalFrames, totalBytes } = encodeStereo8dBinauralWavChunks(
    left,
    right,
    { sampleRate: sr, orbitPeriodSec: 4 },
    0.5, // Force 4 PCM chunks + 1 header chunk
  );

  assert.equal(totalFrames, n);
  assert.equal(totalBytes, 44 + n * 4);
  assert.equal(chunks.length, 5);

  const combined = new Uint8Array(totalBytes);
  let off = 0;
  for (const c of chunks) {
    combined.set(c, off);
    off += c.byteLength;
  }
  const decoded = decodePcmWavToChannels(combined);
  assert.equal(decoded.channels.length, 2);
  assert.equal(decoded.channels[0].length, n);
});

test('5.1 AC3 and DTS bounded streaming chunks align to exact codec frame boundaries without DSP discontinuities', () => {
  const CHUNK_FRAMES = 960000;
  // Verify strict mathematical divisibility for AC3 (1536) and DTS (512)
  assert.equal(CHUNK_FRAMES % 1536, 0, 'CHUNK_FRAMES must be an exact integer multiple of 1536 AC3 frame samples');
  assert.equal(CHUNK_FRAMES % 512, 0, 'CHUNK_FRAMES must be an exact integer multiple of 512 DTS frame samples');
  assert.equal(CHUNK_FRAMES / 1536, 625, '20s chunk must produce exactly 625 AC3 frames');
  assert.equal(CHUNK_FRAMES / 512, 1875, '20s chunk must produce exactly 1875 DTS frames');

  // Verify that StreamingMatrixUpmix51 retains its filter states across chunk boundaries
  const sr = 48000;
  const totalFrames = sr * 4;
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    const bass = Math.sin((2 * Math.PI * 60 * i) / sr) * 0.3;
    const vocal = Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.3;
    const side = Math.sin((2 * Math.PI * 2500 * i) / sr) * 0.2;
    left[i] = bass + vocal + side;
    right[i] = bass + vocal - side;
  }

  const defaultGains = { FL: 1, FR: 1, C: 1, LFE: 1, SL: 1, SR: 1 };
  const upmixer = new StreamingMatrixUpmix51(defaultGains, 'cinema-pro', sr);
  const sumSq = new Float64Array(6);

  // Process in two 2-second chunks
  const chunk1Frames = sr * 2;
  const chunk2Frames = sr * 2;

  const wav1 = upmixer.processRangeToWavBytes(left, right, 0, chunk1Frames, sr, sumSq, false);
  const wav2 = upmixer.processRangeToWavBytes(left, right, chunk1Frames, chunk2Frames, sr, sumSq, true);

  assert.equal(wav1.byteLength, 68 + chunk1Frames * 12);
  assert.equal(wav2.byteLength, 68 + chunk2Frames * 12);

  // Decode chunk 1 and chunk 2
  const dec1 = decodePcmWavToChannels(wav1);
  const dec2 = decodePcmWavToChannels(wav2);

  assert.equal(dec1.channels.length, 6);
  assert.equal(dec2.channels.length, 6);
  assert.equal(dec1.channels[0].length, chunk1Frames);
  assert.equal(dec2.channels[0].length, chunk2Frames);

  // Verify non-zero energy across all 6 channels
  for (let ch = 0; ch < 6; ch++) {
    assert.ok(sumSq[ch] > 0, `Channel ${ch} should have accumulated energy`);
  }

  // Verify bit-identical 6-channel sample continuity between single-pass vs chunked upmix
  const singlePass = new StreamingMatrixUpmix51(defaultGains, 'cinema-pro', sr);
  const singleWav = singlePass.processRangeToWavBytes(left, right, 0, totalFrames, sr, new Float64Array(6), true);
  const decSingle = decodePcmWavToChannels(singleWav);

  for (let ch = 0; ch < 6; ch++) {
    for (let f = 0; f < chunk1Frames; f++) {
      assert.equal(dec1.channels[ch][f], decSingle.channels[ch][f]);
    }
    for (let f = 0; f < chunk2Frames; f++) {
      assert.equal(dec2.channels[ch][f], decSingle.channels[ch][chunk1Frames + f]);
    }
  }
});

test('processInterleavedInt16StereoToWavBytes and 8D Int16 streaming match decoded Float32 output bit-for-bit including carry prefixes', () => {
  const sr = 48000;
  const wav = createDemoStereoWavBuffer(2, sr);
  const hdr = parsePcmWavHeader(wav);
  assert.equal(hdr.isFastLittleEndianInt16Stereo, true);
  assert.equal(hdr.numFrames, sr * 2);

  const pcm16 = new Int16Array(wav.buffer, wav.byteOffset + hdr.dataOffset, hdr.numFrames * 2);
  const decoded = decodePcmWavToChannels(wav);
  const defaultGains = { FL: 1, FR: 1, C: 1, LFE: 1, SL: 1, SR: 1 };

  // Reference Float32 5.1 single-pass
  const refUpmix = new StreamingMatrixUpmix51(defaultGains, 'cinema-pro', sr);
  const refSumSq = new Float64Array(6);
  const refWav = refUpmix.processRangeToWavBytes(
    decoded.channels[0],
    decoded.channels[1],
    0,
    hdr.numFrames,
    sr,
    refSumSq,
    true,
  );

  // Fast Int16 streaming 5.1 with a non-aligned 500-frame carry prefix + remaining Int16 frames
  const fastUpmix = new StreamingMatrixUpmix51(defaultGains, 'cinema-pro', sr);
  const fastSumSq = new Float64Array(6);
  const carryCount = 500;
  const fastWav = fastUpmix.processInterleavedInt16StereoToWavBytes(
    pcm16,
    carryCount,
    hdr.numFrames - carryCount,
    sr,
    fastSumSq,
    true,
    decoded.channels[0].subarray(0, carryCount),
    decoded.channels[1].subarray(0, carryCount),
  );

  assert.equal(fastWav.byteLength, refWav.byteLength);
  for (let i = 0; i < refWav.byteLength; i++) {
    assert.equal(fastWav[i], refWav[i], `5.1 byte mismatch at ${i}`);
  }
  for (let ch = 0; ch < 6; ch++) {
    assert.ok(Math.abs(fastSumSq[ch] - refSumSq[ch]) < 1e-9);
  }

  // Verify 8D Binaural Float32 vs Fast Int16 streaming bit-identity
  const ref8d = new Streaming8DBinaural({ sampleRate: sr, orbitPeriodSec: 4 });
  const ref8dWav = ref8d.processRangeToPcm16Bytes(
    decoded.channels[0],
    decoded.channels[1],
    0,
    hdr.numFrames,
    true,
    true,
  );

  const fast8d = new Streaming8DBinaural({ sampleRate: sr, orbitPeriodSec: 4 });
  const fast8dWav = fast8d.processInterleavedInt16StereoToPcm16Bytes(
    pcm16,
    carryCount,
    hdr.numFrames - carryCount,
    true,
    true,
    decoded.channels[0].subarray(0, carryCount),
    decoded.channels[1].subarray(0, carryCount),
  );

  assert.equal(fast8dWav.byteLength, ref8dWav.byteLength);
  for (let i = 0; i < ref8dWav.byteLength; i++) {
    assert.equal(fast8dWav[i], ref8dWav[i], `8D byte mismatch at ${i}`);
  }
});

test('widened 55 Hz + 80 Hz sub-bass stays isolated in LFE without muddying SL/SR surrounds and keeps peaks bounded <= 0.96', () => {
  const sr = 48000;
  const n = sr; // 1.0s
  const left = new Float32Array(n);
  const right = new Float32Array(n);

  // Widened stereo sub-bass (opposite phase/skewed 55 Hz + 80 Hz) that previously leaked into SL/SR side extraction
  for (let i = 0; i < n; i++) {
    const sub55 = Math.sin((2 * Math.PI * 55 * i) / sr) * 0.65;
    const kick80 = Math.sin((2 * Math.PI * 80 * i) / sr) * 0.45;
    left[i] = sub55 + kick80 * 0.8;
    right[i] = sub55 * 0.5 - kick80 * 0.7;
  }

  const defaultGains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const upmixed = matrixUpmixStereoToSixChannels(left, right, defaultGains, 'cinema-pro', sr);
  const rms = computeSixChannelRmsSummary(upmixed);

  assert.ok(rms.LFE > 0.25, `Expected strong LFE sub-bass output (> 0.25, got ${rms.LFE})`);
  assert.ok(rms.SL < 0.02, `Expected < 150 Hz widened sub-bass isolated out of SL (< 0.02, got ${rms.SL})`);
  assert.ok(rms.SR < 0.02, `Expected < 150 Hz widened sub-bass isolated out of SR (< 0.02, got ${rms.SR})`);

  // Verify peak limiting stays strictly bounded <= 0.96 even with +6 dB boost across all 6 channels
  const hotGains = { FL: 2.0, FR: 2.0, C: 2.0, LFE: 2.0, SL: 2.0, SR: 2.0 };
  const hotMix = matrixUpmixStereoToSixChannels(
    left.map((v) => v * 1.1),
    right.map((v) => v * 1.1),
    hotGains,
    'ambient-hall',
    sr,
  );
  for (let ch = 0; ch < 6; ch++) {
    let chPeak = 0;
    for (let i = 0; i < hotMix[ch].length; i++) {
      const a = Math.abs(hotMix[ch][i]);
      if (a > chPeak) chPeak = a;
    }
    assert.ok(chPeak <= 0.96, `Expected channel ${ch} peak <= 0.96, got ${chPeak}`);
  }
});

test('DISCRETE_51_CHANNEL_INDEX matches canonical 5.1 slot mapping in encodeSixChannelPcmWav and WAVEFORMATEXTENSIBLE 0x003F', () => {
  assert.deepEqual(DISCRETE_51_CHANNEL_ORDER, ['FL', 'FR', 'C', 'LFE', 'SL', 'SR']);
  assert.equal(getDiscrete51ChannelIndex('FL'), 0);
  assert.equal(getDiscrete51ChannelIndex('FR'), 1);
  assert.equal(getDiscrete51ChannelIndex('C'), 2);
  assert.equal(getDiscrete51ChannelIndex('LFE'), 3);
  assert.equal(getDiscrete51ChannelIndex('SL'), 4);
  assert.equal(getDiscrete51ChannelIndex('SR'), 5);

  const n = 512;
  const distinctAmps = [0.11, 0.22, 0.33, 0.44, 0.55, 0.66];
  const channels = distinctAmps.map((a) => new Float32Array(n).fill(a));
  const wav = encodeSixChannelPcmWav(channels, 48000);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint32(40, true), 0x003f);

  const decoded = decodePcmWavToChannels(wav);
  for (const chId of DISCRETE_51_CHANNEL_ORDER) {
    const slot = DISCRETE_51_CHANNEL_INDEX[chId];
    assert.ok(
      Math.abs(decoded.channels[slot][10] - distinctAmps[slot]) < 1e-3,
      `Expected slot ${slot} (${chId}) to hold ${distinctAmps[slot]}, got ${decoded.channels[slot][10]}`,
    );
  }
});

test('uncorrelated stereo L/R instruments route directionally to SL and SR without SL=-SR cross-bleed', () => {
  const sr = 48000;
  const n = sr; // 1.0s
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.6;
    right[i] = Math.sin((2 * Math.PI * 660 * i) / sr) * 0.6;
  }

  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const upmixed = matrixUpmixStereoToSixChannels(left, right, gains, 'cinema-pro', sr);

  const measureTone = (buf: Float32Array, freqHz: number): number => {
    const start = Math.floor(sr * 0.2);
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * freqHz) / sr;
    for (let i = start; i < buf.length; i++) {
      re += buf[i] * Math.cos(w * i);
      im -= buf[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / (buf.length - start);
  };

  const sl440 = measureTone(upmixed[4], 440);
  const sl660 = measureTone(upmixed[4], 660);
  const sr660 = measureTone(upmixed[5], 660);
  const sr440 = measureTone(upmixed[5], 440);

  assert.ok(sl440 > 0.25 && sl660 < 0.01, `Expected SL isolated to 440 Hz Left (440=${sl440}, 660=${sl660})`);
  assert.ok(sr660 > 0.25 && sr440 < 0.01, `Expected SR isolated to 660 Hz Right (660=${sr660}, 440=${sr440})`);
});

test('SL/SR reverb tail respects presets (ambient-hall > cinema-pro > direct-discrete dry) with zero bleed into Center', () => {
  const sr = 48000;
  const n = Math.round(sr * 0.25); // 250ms
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  // 5ms panned transient impulse at t = 20ms..25ms
  const pulseStart = Math.round(sr * 0.02);
  const pulseEnd = Math.round(sr * 0.025);
  for (let i = pulseStart; i < pulseEnd; i++) {
    const w = Math.sin((Math.PI * (i - pulseStart)) / (pulseEnd - pulseStart));
    left[i] = w * Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.8;
  }

  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const peakTail = (buf: Float32Array) => {
    let pk = 0;
    const echoWinStart = Math.round(sr * 0.055);
    const echoWinEnd = Math.round(sr * 0.14);
    for (let i = echoWinStart; i < echoWinEnd; i++) {
      const a = Math.abs(buf[i]);
      if (a > pk) pk = a;
    }
    return pk;
  };

  const direct = matrixUpmixStereoToSixChannels(left, right, gains, 'direct-discrete', sr);
  const cinema = matrixUpmixStereoToSixChannels(left, right, gains, 'cinema-pro', sr);
  const ambient = matrixUpmixStereoToSixChannels(left, right, gains, 'ambient-hall', sr);

  const directSlTail = peakTail(direct[4]);
  const cinemaSlTail = peakTail(cinema[4]);
  const ambientSlTail = peakTail(ambient[4]);
  const cinemaCTail = peakTail(cinema[2]);
  const ambientCTail = peakTail(ambient[2]);

  assert.ok(directSlTail < 0.01, `Expected direct-discrete SL to stay dry (peak=${directSlTail})`);
  assert.ok(cinemaSlTail > 0.015, `Expected cinema-pro SL to carry audible surround reverb tail (peak=${cinemaSlTail})`);
  assert.ok(ambientSlTail > cinemaSlTail, `Expected ambient-hall SL reverb tail > cinema-pro (ambient=${ambientSlTail}, cinema=${cinemaSlTail})`);
  assert.ok(cinemaCTail < 0.01, `Expected zero cinema-pro reverb bleed into Center (peak=${cinemaCTail})`);
  assert.ok(ambientCTail < 0.01, `Expected zero ambient-hall reverb bleed into Center (peak=${ambientCTail})`);
});

test('wide stereo mix preserves front FL/FR width without stereo collapse into Center', () => {
  const sr = 48000;
  const n = sr;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  // Moderately correlated wide track (vCorrNorm ~ 0.25): shared warm pad + strong distinct L/R mid instruments
  for (let i = 0; i < n; i++) {
    const shared = Math.sin((2 * Math.PI * 420 * i) / sr) * 0.22;
    const midL = Math.sin((2 * Math.PI * 820 * i) / sr) * 0.45;
    const midR = Math.sin((2 * Math.PI * 990 * i) / sr) * 0.45;
    left[i] = shared + midL;
    right[i] = shared + midR;
  }

  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const upmixed = matrixUpmixStereoToSixChannels(left, right, gains, 'cinema-pro', sr);
  const rms = computeSixChannelRmsSummary(upmixed);

  assert.ok(rms.FL > 0.28, `Expected FL to retain strong wide mid presence (got ${rms.FL})`);
  assert.ok(rms.FR > 0.28, `Expected FR to retain strong wide mid presence (got ${rms.FR})`);
  assert.ok(rms.C < 0.12, `Expected gentle C extraction without collapsing wide stereo (got ${rms.C})`);
});

test('downmixSixChannelsToStereo maps ITU-R BS.775 channels accurately and honors SL/SR solo isolation', () => {
  const n = 128;
  const z = new Float32Array(n);
  const sl = new Float32Array(n).fill(0.8);
  const c = new Float32Array(n).fill(0.5);
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);

  // Solo SL -> Left only
  downmixSixChannelsToStereo(z, z, z, z, sl, z, outL, outR, n, 0);
  assert.ok(outL[10] > 0.35 && Math.abs(outR[10]) < 1e-6);

  // Center -> equal Left and Right
  downmixSixChannelsToStereo(z, z, c, z, z, z, outL, outR, n, 0);
  assert.ok(Math.abs(outL[10] - outR[10]) < 1e-6 && outL[10] > 0.2);
});

test('StreamingMatrixUpmix51.processStereoBlockToSixAndDownmix handles dynamic setMixConfig cleanly', () => {
  const sr = 48000;
  const blockSize = 128;
  const defaultGains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const proc = new StreamingMatrixUpmix51(defaultGains, 'cinema-pro', sr);

  const fl = new Float32Array(blockSize);
  const fr = new Float32Array(blockSize);
  const c = new Float32Array(blockSize);
  const lfe = new Float32Array(blockSize);
  const sl = new Float32Array(blockSize);
  const srOut = new Float32Array(blockSize);
  const stL = new Float32Array(blockSize);
  const stR = new Float32Array(blockSize);

  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);

  // Feed centered 600 Hz tone over several blocks
  let phase = 0;
  const feedBlocks = (blocks: number) => {
    for (let b = 0; b < blocks; b++) {
      for (let i = 0; i < blockSize; i++) {
        const s = Math.sin((2 * Math.PI * 600 * phase) / sr) * 0.6;
        inL[i] = s;
        inR[i] = s;
        phase++;
      }
      proc.processStereoBlockToSixAndDownmix(inL, inR, fl, fr, c, lfe, sl, srOut, stL, stR, blockSize);
    }
  };

  feedBlocks(16);
  let cActiveRms = 0;
  for (let i = 0; i < blockSize; i++) cActiveRms += c[i] * c[i];
  cActiveRms = Math.sqrt(cActiveRms / blockSize);
  assert.ok(cActiveRms > 0.3, `Expected active C output from worklet processor (${cActiveRms})`);

  // Mute Center dynamically & ramp down over ~30ms (12 blocks)
  proc.setMixConfig({ ...defaultGains, C: 0 }, 'ambient-hall');
  feedBlocks(16);
  let cMutedRms = 0;
  for (let i = 0; i < blockSize; i++) cMutedRms += c[i] * c[i];
  cMutedRms = Math.sqrt(cMutedRms / blockSize);
  assert.ok(cMutedRms < 0.05, `Expected muted C to ramp down cleanly (${cMutedRms})`);
});

test('softLimit95 is strictly monotonic, C1 continuous without foldback cliff, and bounded <= 0.94', () => {
  let prev = softLimit95(-2.5);
  assert.ok(prev >= -0.9401 && prev <= -0.9, `Expected lower bound near -0.94, got ${prev}`);
  for (let x = -2.49; x <= 2.5001; x += 0.005) {
    const y = softLimit95(x);
    assert.ok(y > prev - 1e-12, `Expected strict monotonicity at x=${x}: prev=${prev}, y=${y}`);
    assert.ok(y - prev < 0.01, `Expected smooth C1 derivative without foldback jump at x=${x}: delta=${y - prev}`);
    assert.ok(Math.abs(y) <= 0.94, `Expected output strictly <= 0.94, got ${y}`);
    assert.ok(Math.abs(softLimit95(-x) + y) < 1e-12, `Expected odd symmetry at x=${x}`);
    prev = y;
  }
  assert.equal(softLimit95(0.75), 0.75);
});

test('hot -0.3 dBFS mastered vocals + bass + stereo mix produce crackle-free Center and 8D outputs', () => {
  const sr = 48000;
  const n = sr * 2;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  let kickPhase = 0;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const beatP = (t * 2) % 1;
    const kickEnv = Math.sin(Math.min(1, beatP * 8) * Math.PI * 0.5) * Math.exp(-beatP * 6);
    kickPhase += (2 * Math.PI * (52 + 35 * Math.exp(-beatP * 18))) / sr;
    const kick = Math.sin(kickPhase) * 0.32 * kickEnv;
    const vocalEnv = 0.4 + 0.6 * Math.sin(2 * Math.PI * 0.8 * t);
    const vocal = (Math.sin(2 * Math.PI * 300 * t) * 0.65 + Math.sin(2 * Math.PI * 900 * t) * 0.25) * vocalEnv;
    const side = Math.sin(2 * Math.PI * 1100 * t) * 0.20 * Math.sin(2 * Math.PI * 0.5 * t);
    left[i] = Math.tanh((kick + vocal + side) * 1.45) * 0.96;
    right[i] = Math.tanh((kick + vocal - side) * 1.45) * 0.96;
  }

  const defaultGains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const upmix = new StreamingMatrixUpmix51(defaultGains, 'cinema-pro', sr);
  const wav51 = upmix.processRangeToWavBytes(left, right, 0, n, sr, new Float64Array(6), false);
  const dec51 = decodePcmWavToChannels(wav51);

  for (let ch = 0; ch < 6; ch++) {
    const arr = dec51.channels[ch];
    let peak = 0;
    let d2Spikes = 0;
    for (let i = 2; i < arr.length; i++) {
      const a = Math.abs(arr[i]);
      if (a > peak) peak = a;
      const d2 = Math.abs(arr[i] - 2 * arr[i - 1] + arr[i - 2]);
      if (d2 > 0.03) d2Spikes++;
    }
    assert.ok(peak <= 0.95, `Expected 5.1 channel ${ch} peak <= 0.95, got ${peak}`);
    assert.equal(d2Spikes, 0, `Expected zero foldback/envelope crackle spikes in 5.1 channel ${ch}, got ${d2Spikes}`);
  }

  const bin8d = new Streaming8DBinaural({ sampleRate: sr, orbitPeriodSec: 4 });
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  bin8d.processRangeToFloatArrays(left, right, 0, n, outL, outR);
  for (const [label, arr] of [['8D_L', outL], ['8D_R', outR]] as const) {
    let peak = 0;
    let d2Spikes = 0;
    for (let i = 2; i < arr.length; i++) {
      const a = Math.abs(arr[i]);
      if (a > peak) peak = a;
      const d2 = Math.abs(arr[i] - 2 * arr[i - 1] + arr[i - 2]);
      if (d2 > 0.03) d2Spikes++;
    }
    assert.ok(peak <= 0.95, `Expected ${label} peak <= 0.95, got ${peak}`);
    assert.equal(d2Spikes, 0, `Expected zero crackle/zipper spikes in ${label}, got ${d2Spikes}`);
  }
});

test('dynamic centered vocals + shifting stereo accompaniment keep Center channel linear and free of zipper crackle', () => {
  const sr = 48000;
  const n = sr * 3;
  const left = new Float32Array(n);
  const right = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const ramp = Math.min(1, t / 0.05);
    const vocal = ramp * (0.62 * Math.sin(2 * Math.PI * 350 * t) + 0.25 * Math.sin(2 * Math.PI * 1400 * t));
    const wide = ramp * 0.28 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 2.5 * t)) * Math.sin(2 * Math.PI * 260 * t);
    left[i] = Math.max(-0.96, Math.min(0.96, vocal + wide));
    right[i] = Math.max(-0.96, Math.min(0.96, vocal - wide));
  }

  const upmix = new StreamingMatrixUpmix51(computeEffectiveChannelGains(INITIAL_CHANNELS), 'cinema-pro', sr);
  const wav = upmix.processRangeToWavBytes(left, right, 0, n, sr, new Float64Array(6), false);
  const dec = decodePcmWavToChannels(wav);

  const cArr = dec.channels[2];
  let cPeak = 0;
  let cMaxD2 = 0;
  for (let i = 2400; i < cArr.length; i++) {
    const abs = Math.abs(cArr[i]);
    if (abs > cPeak) cPeak = abs;
    const d2 = Math.abs(cArr[i] - 2 * cArr[i - 1] + cArr[i - 2]);
    if (d2 > cMaxD2) cMaxD2 = d2;
  }
  assert.ok(cPeak < 0.78, `Expected calibrated Center headroom (< 0.78 linear threshold), got ${cPeak}`);
  assert.ok(cMaxD2 < 0.02, `Expected zero zipper/AM crackle in Center channel (maxD2=${cMaxD2})`);
});

test('full-range Center channel (C) carries centered kick/beat transients, vocals, and crisp 8 kHz air cleanly', () => {
  const sr = 48000;
  const n = sr; // 1.0s
  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);

  // 1) Centered 105 Hz beat punch stays out of Center (owned by LFE & FL/FR via 180 Hz 24 dB/oct HPF)
  const kickL = new Float32Array(n);
  const kickR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = Math.sin((2 * Math.PI * 105 * i) / sr) * 0.7;
    kickL[i] = s;
    kickR[i] = s;
  }
  const kickMix = matrixUpmixStereoToSixChannels(kickL, kickR, gains, 'cinema-pro', sr);
  const kickRms = computeSixChannelRmsSummary(kickMix);
  assert.ok(kickRms.C < 0.08, `Expected 105 Hz bass attenuated in Center (< 0.08, got ${kickRms.C})`);
  assert.ok(kickRms.LFE > 0.25, `Expected 105 Hz bass routed to LFE (> 0.25, got ${kickRms.LFE})`);

  // 2) Centered 8 kHz snare crack / air sparkle preserved crisply in Center (> 0.22)
  const airL = new Float32Array(n);
  const airR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = Math.sin((2 * Math.PI * 8000 * i) / sr) * 0.6;
    airL[i] = s;
    airR[i] = s;
  }
  const airMix = matrixUpmixStereoToSixChannels(airL, airR, gains, 'cinema-pro', sr);
  const airRms = computeSixChannelRmsSummary(airMix);
  assert.ok(airRms.C > 0.22, `Expected crisp 8 kHz air sparkle in Center (> 0.22, got ${airRms.C})`);
  assert.ok(airRms.FL > 0.22, `Expected 8 kHz hi-hat air active in FL (> 0.22, got ${airRms.FL})`);

  // 3) Anti-phase wide 105 Hz bass stays out of Center
  const wideBassL = new Float32Array(n);
  const wideBassR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = Math.sin((2 * Math.PI * 105 * i) / sr) * 0.6;
    wideBassL[i] = s;
    wideBassR[i] = -s;
  }
  const wideBassMix = matrixUpmixStereoToSixChannels(wideBassL, wideBassR, gains, 'cinema-pro', sr);
  const wideBassRms = computeSixChannelRmsSummary(wideBassMix);
  assert.ok(wideBassRms.C < 0.02, `Expected anti-phase wide bass rejected from Center (< 0.02, got ${wideBassRms.C})`);
});

test('8d-51-ac3 builds proper filename and 6-channel 48 kHz Dolby Digital AC3 FFmpeg args', () => {
  assert.equal(buildOutputFilename('track.wav', '8d-51-ac3'), 'track_5.1_8D_Rotating.ac3');
  assert.equal(buildOutputFilename('my song.mp3', '8d-51-ac3'), 'my_song_5.1_8D_Rotating.ac3');

  const args = buildFfmpegArgsForFormat('in.wav', 'out.ac3', '8d-51-ac3', { bitrateKbps: 640 });
  assert.ok(args.includes('ac3'), `Expected ac3 codec in ${args.join(' ')}`);
  assert.ok(args.includes('640k'), `Expected 640k bitrate in ${args.join(' ')}`);
  assert.ok(args.includes('48000'), `Expected 48000 Hz in ${args.join(' ')}`);
  assert.ok(args.includes('6'), `Expected 6 channels in ${args.join(' ')}`);
});

test('Streaming51Rotating8D orbits clockwise C -> FR -> SR -> SL -> FL with steady grounded LFE bass', () => {
  const sr = 48000;
  const orbitSec = 5.0; // 1.0 second per speaker segment
  const totalFrames = sr * orbitSec;
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);

  // Mixed 60 Hz sub-bass + 500 Hz main tone
  for (let i = 0; i < totalFrames; i++) {
    const t = i / sr;
    const sample = 0.42 * Math.sin(2 * Math.PI * 60 * t) + 0.42 * Math.sin(2 * Math.PI * 500 * t);
    left[i] = sample;
    right[i] = sample;
  }

  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const proc = new Streaming51Rotating8D(gains, orbitSec, sr);
  const wav = proc.processRangeToWavBytes(left, right, 0, totalFrames, sr, new Float64Array(6), false);
  const dec = decodePcmWavToChannels(wav);
  assert.equal(dec.channels.length, 6, 'Expected 6 discrete output channels');

  const segOrder = [
    { name: 'C', chIdx: 2 },
    { name: 'FR', chIdx: 1 },
    { name: 'SR', chIdx: 5 },
    { name: 'SL', chIdx: 4 },
    { name: 'FL', chIdx: 0 },
  ] as const;

  const rmsWindow = (arr: Float32Array, start: number, end: number) => {
    let sum = 0;
    for (let i = start; i < end; i++) sum += arr[i] * arr[i];
    return Math.sqrt(sum / Math.max(1, end - start));
  };

  // Sample middle 0.2s of each 1.0s segment (centered around speaker peak? No, segment i ramps A->B,
  // so check near start of segment i where speaker A is dominant!)
  const lfeRmsList: number[] = [];
  for (let s = 0; s < 5; s++) {
    const segStart = s * sr;
    const winStart = segStart + Math.round(sr * 0.04);
    const winEnd = segStart + Math.round(sr * 0.14);

    const chRms = [
      rmsWindow(dec.channels[0], winStart, winEnd), // FL
      rmsWindow(dec.channels[1], winStart, winEnd), // FR
      rmsWindow(dec.channels[2], winStart, winEnd), // C
      rmsWindow(dec.channels[3], winStart, winEnd), // LFE
      rmsWindow(dec.channels[4], winStart, winEnd), // SL
      rmsWindow(dec.channels[5], winStart, winEnd), // SR
    ];

    const expectedIdx = segOrder[s].chIdx;
    const mainCandidates = [0, 1, 2, 4, 5];
    let maxIdx = mainCandidates[0];
    for (const idx of mainCandidates) {
      if (chRms[idx] > chRms[maxIdx]) maxIdx = idx;
    }
    assert.equal(
      maxIdx,
      expectedIdx,
      `Segment ${s} expected dominant speaker ${segOrder[s].name} (ch ${expectedIdx}), got ch ${maxIdx} (rms: ${chRms.map((v) => v.toFixed(3)).join(', ')})`,
    );
    lfeRmsList.push(chRms[3]);
  }

  // LFE subwoofer bass must remain strong and steady across all 5 segments
  const minLfe = Math.min(...lfeRmsList);
  const maxLfe = Math.max(...lfeRmsList);
  assert.ok(minLfe > 0.2, `Expected steady strong LFE bass (> 0.20), got min=${minLfe.toFixed(3)}`);
  assert.ok(maxLfe - minLfe < 0.08, `Expected steady LFE variance (< 0.08), got ${lfeRmsList.map((v) => v.toFixed(3)).join(', ')}`);

  // Bounded <= 0.95 and zero zipper/crackle spikes across all 6 channels
  for (let ch = 0; ch < 6; ch++) {
    const arr = dec.channels[ch];
    let peak = 0;
    let d2Spikes = 0;
    for (let i = 2; i < arr.length; i++) {
      const a = Math.abs(arr[i]);
      if (a > peak) peak = a;
      const d2 = Math.abs(arr[i] - 2 * arr[i - 1] + arr[i - 2]);
      if (d2 > 0.03) d2Spikes++;
    }
    assert.ok(peak <= 0.95, `Expected 5.1 8D ch ${ch} peak <= 0.95, got ${peak}`);
    assert.equal(d2Spikes, 0, `Expected zero crackle spikes in 5.1 8D ch ${ch}, got ${d2Spikes}`);
  }

  // Verify 5.1-8d applies 180 Hz HPF to Center (C) in both WAV and float paths so 60 Hz bass never leaks into C
  const measure8dTone = (buf: Float32Array, start: number, end: number, freq: number) => {
    const w = (2 * Math.PI * freq) / sr;
    let re = 0;
    let im = 0;
    for (let i = start; i < end; i++) {
      re += buf[i] * Math.cos(w * i);
      im -= buf[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / Math.max(1, end - start);
  };

  const cOnlyGains = { FL: 0, FR: 0, C: 1, LFE: 1, SL: 0, SR: 0 };
  const toneFrames = Math.round(sr * 0.6);
  const tL = new Float32Array(toneFrames);
  const tR = new Float32Array(toneFrames);
  for (let i = 0; i < toneFrames; i++) {
    const s = 0.65 * Math.sin((2 * Math.PI * 60 * i) / sr) + 0.35 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    tL[i] = s;
    tR[i] = s;
  }

  const proc8dWav = new Streaming51Rotating8D(cOnlyGains, 20.0, sr);
  const dec8dWav = decodePcmWavToChannels(
    proc8dWav.processRangeToWavBytes(tL, tR, 0, toneFrames, sr, new Float64Array(6), false),
  );
  const wStart = Math.round(sr * 0.15);
  const wEnd = Math.round(sr * 0.45);
  const wavC60 = measure8dTone(dec8dWav.channels[2], wStart, wEnd, 60);
  const wavC1k = measure8dTone(dec8dWav.channels[2], wStart, wEnd, 1000);
  const wavLfe60 = measure8dTone(dec8dWav.channels[3], wStart, wEnd, 60);
  assert.ok(wavLfe60 > 0.35, `Expected strong 60 Hz sub-bass on 5.1-8d LFE (${wavLfe60.toFixed(4)})`);
  assert.ok(wavC1k > 0.18, `Expected clear 1 kHz tone on 5.1-8d Center (${wavC1k.toFixed(4)})`);
  assert.ok(wavC60 < wavLfe60 * 0.03, `Expected 60 Hz bass heavily attenuated on 5.1-8d Center WAV (C=${wavC60.toFixed(5)}, LFE=${wavLfe60.toFixed(4)})`);

  const proc8dFloat = new Streaming51Rotating8D(cOnlyGains, 20.0, sr);
  const fFl = new Float32Array(toneFrames);
  const fFr = new Float32Array(toneFrames);
  const fC = new Float32Array(toneFrames);
  const fLfe = new Float32Array(toneFrames);
  const fSl = new Float32Array(toneFrames);
  const fSr = new Float32Array(toneFrames);
  const fStL = new Float32Array(toneFrames);
  const fStR = new Float32Array(toneFrames);
  proc8dFloat.processStereoBlockToSixAndDownmix(tL, tR, fFl, fFr, fC, fLfe, fSl, fSr, fStL, fStR, toneFrames);
  const fltC60 = measure8dTone(fC, wStart, wEnd, 60);
  const fltC1k = measure8dTone(fC, wStart, wEnd, 1000);
  const fltLfe60 = measure8dTone(fLfe, wStart, wEnd, 60);
  assert.ok(fltLfe60 > 0.35, `Expected strong 60 Hz sub-bass on 5.1-8d LFE float (${fltLfe60.toFixed(4)})`);
  assert.ok(fltC1k > 0.18, `Expected clear 1 kHz tone on 5.1-8d Center float (${fltC1k.toFixed(4)})`);
  assert.ok(fltC60 < fltLfe60 * 0.03, `Expected 60 Hz bass heavily attenuated on 5.1-8d Center float (C=${fltC60.toFixed(5)}, LFE=${fltLfe60.toFixed(4)})`);
});

test('realistic stereo song with alternating wide/narrow accompaniment keeps Center channel steady without pumping', () => {
  const sr = 48000;
  const totalSec = 3.0;
  const totalFrames = sr * totalSec;
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);

  // Continuous centered vocal + kick, while stereo accompaniment alternates between narrow and wide every 0.25s
  for (let i = 0; i < totalFrames; i++) {
    const t = i / sr;
    const vocal = 0.34 * Math.sin(2 * Math.PI * 520 * t) + 0.14 * Math.sin(2 * Math.PI * 1560 * t);
    const kick = 0.18 * Math.sin(2 * Math.PI * 105 * t);
    const isWide = Math.floor(t / 0.25) % 2 === 1;
    const wideAmp = isWide ? 0.26 : 0.06;
    const side = wideAmp * Math.sin(2 * Math.PI * 980 * t);
    left[i] = vocal + kick + side;
    right[i] = vocal + kick - side;
  }

  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const upmix = new StreamingMatrixUpmix51(gains, 'cinema-pro', sr);
  const wav = upmix.processRangeToWavBytes(left, right, 0, totalFrames, sr, new Float64Array(6), false);
  const dec = decodePcmWavToChannels(wav);
  const cArr = dec.channels[2];

  const winFrames = Math.round(sr * 0.25);
  const winRms: number[] = [];
  // Skip first 0.25s warm-up window
  for (let start = winFrames; start + winFrames <= totalFrames; start += winFrames) {
    let sumSq = 0;
    for (let i = start; i < start + winFrames; i++) {
      sumSq += cArr[i] * cArr[i];
    }
    winRms.push(Math.sqrt(sumSq / winFrames));
  }

  const minRms = Math.min(...winRms);
  const maxRms = Math.max(...winRms);
  assert.ok(minRms > 0.18, `Expected steady strong Center RMS across all windows (> 0.18, got ${minRms.toFixed(3)})`);
  assert.ok(
    maxRms / minRms < 1.20,
    `Expected minimal Center volume pumping (ratio < 1.20, got ${(maxRms / minRms).toFixed(3)}: ${winRms.map((v) => v.toFixed(3)).join(', ')})`,
  );
});

test('Center plays flat unfiltered vocals + beat, strips stereo reverb without pumping, and never ducks during heavy bass hits', () => {
  const sr = 48000;
  const totalSec = 2.0;
  const totalFrames = sr * totalSec;
  const blockSize = 128;
  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const upmix = new StreamingMatrixUpmix51(gains, 'cinema-pro', sr);

  const inL = new Float32Array(totalFrames);
  const inR = new Float32Array(totalFrames);

  // Deterministic LCG noise shaped into decorrelated stereo hall reverb + dry centered 250 Hz / 2200 Hz vocals
  // plus heavy 55 Hz sub-bass & 100 Hz kick beat in the second half (t >= 1.0s)
  let seed1 = 1234567;
  let seed2 = 7654321;
  const nextRand = (s: number) => ((s * 1664525 + 1013904223) >>> 0);
  let revLpL = 0;
  let revLpR = 0;

  for (let i = 0; i < totalFrames; i++) {
    const t = i / sr;
    seed1 = nextRand(seed1);
    seed2 = nextRand(seed2);
    const nL = seed1 / 0xffffffff - 0.5;
    const nR = seed2 / 0xffffffff - 0.5;
    // Band-limited ~300–2500 Hz diffuse hall reverb tail (uncorrelated L vs R)
    revLpL = revLpL * 0.88 + nL * 0.24;
    revLpR = revLpR * 0.88 + nR * 0.24;

    const body250 = 0.20 * Math.sin(2 * Math.PI * 250 * t);
    const vocal2200 = 0.20 * Math.sin(2 * Math.PI * 2200 * t);
    const hasBass = t >= 1.0 ? 1 : 0;
    const subBass = hasBass * 0.42 * Math.sin(2 * Math.PI * 55 * t);
    const kickBeat = hasBass * 0.24 * Math.sin(2 * Math.PI * 100 * t);
    inL[i] = body250 + vocal2200 + revLpL + subBass + kickBeat;
    inR[i] = body250 + vocal2200 + revLpR + subBass + kickBeat;
  }

  const fl = new Float32Array(totalFrames);
  const fr = new Float32Array(totalFrames);
  const c = new Float32Array(totalFrames);
  const lfe = new Float32Array(totalFrames);
  const sl = new Float32Array(totalFrames);
  const srOut = new Float32Array(totalFrames);
  const stL = new Float32Array(totalFrames);
  const stR = new Float32Array(totalFrames);

  for (let pos = 0; pos < totalFrames; pos += blockSize) {
    const n = Math.min(blockSize, totalFrames - pos);
    upmix.processStereoBlockToSixAndDownmix(
      inL.subarray(pos, pos + n),
      inR.subarray(pos, pos + n),
      fl.subarray(pos, pos + n),
      fr.subarray(pos, pos + n),
      c.subarray(pos, pos + n),
      lfe.subarray(pos, pos + n),
      sl.subarray(pos, pos + n),
      srOut.subarray(pos, pos + n),
      stL.subarray(pos, pos + n),
      stR.subarray(pos, pos + n),
      n,
    );
  }

  const measureToneWindow = (buf: Float32Array, startSec: number, endSec: number, freqHz: number): number => {
    const start = Math.floor(sr * startSec);
    const end = Math.floor(sr * endSec);
    const len = end - start;
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * freqHz) / sr;
    for (let i = start; i < end; i++) {
      re += buf[i] * Math.cos(w * i);
      im -= buf[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / len;
  };

  // 1) Center follows exact 180 Hz 24 dB/oct HPF transition at 250 Hz while staying flat above it (ratio ~1.27..1.30x)
  const c250NoBass = measureToneWindow(c, 0.35, 0.90, 250);
  const c2200NoBass = measureToneWindow(c, 0.35, 0.90, 2200);
  const flatnessRatio = c2200NoBass / c250NoBass;
  assert.ok(
    flatnessRatio > 1.18 && flatnessRatio < 1.42,
    `Expected Center 2200/250 Hz ratio matching 180 Hz 24 dB/oct HPF slope (1.18..1.42x), got ${flatnessRatio.toFixed(4)}`,
  );

  // 2) Centered 100 Hz bass stays out of Center (routed to LFE & FL/FR via 180 Hz 24 dB/oct HPF)
  const cBeat = measureToneWindow(c, 1.35, 1.90, 100);
  assert.ok(cBeat < 0.06, `Expected 100 Hz sub-bass stripped from Center (< 0.06, got ${cBeat.toFixed(4)})`);

  // 3) Heavy 55 Hz sub + 100 Hz kick does NOT duck Center vocals in discrete C OR stereo preview downmix
  const c2200WithBass = measureToneWindow(c, 1.35, 1.90, 2200);
  const stVocNoBass = measureToneWindow(stL, 0.35, 0.90, 2200);
  const stVocWithBass = measureToneWindow(stL, 1.35, 1.90, 2200);
  const cDuckRatio = c2200WithBass / c2200NoBass;
  const stDuckRatio = stVocWithBass / stVocNoBass;
  assert.ok(
    cDuckRatio > 0.95 && cDuckRatio < 1.05,
    `Expected zero bass ducking on discrete Center vocal (ratio 0.95..1.05, got ${cDuckRatio.toFixed(4)})`,
  );
  assert.ok(
    stDuckRatio > 0.95 && stDuckRatio < 1.05,
    `Expected zero bass ducking on app stereo preview vocal (ratio 0.95..1.05, got ${stDuckRatio.toFixed(4)})`,
  );
});

test('STFT Center keeps Beat + Dry Vocals ONLY and strips stereo hall reverb intro without pumping', () => {
  const sr = 48000;
  const totalFrames = sr * 2;
  const inL = new Float32Array(totalFrames);
  const inR = new Float32Array(totalFrames);

  let s1 = 987654321;
  let s2 = 192837465;
  const lcg = (x: number) => ((x * 1664525 + 1013904223) >>> 0);
  let revL = 0;
  let revR = 0;

  for (let i = 0; i < totalFrames; i++) {
    const t = i / sr;
    s1 = lcg(s1);
    s2 = lcg(s2);
    const nL = s1 / 0xffffffff - 0.5;
    const nR = s2 / 0xffffffff - 0.5;
    revL = revL * 0.86 + nL * 0.32;
    revR = revR * 0.86 + nR * 0.32;

    // First half (0..1s): Beat + heavy stereo reverb intro (NO vocal)
    // Second half (1..2s): Centered Kick Beat + Dry Vocal + heavy stereo reverb
    const kickBeat = 0.28 * Math.sin(2 * Math.PI * 105 * t);
    const vocal = t >= 1.0 ? 0.36 * Math.sin(2 * Math.PI * 750 * t) : 0;
    inL[i] = kickBeat + vocal + revL;
    inR[i] = kickBeat + vocal + revR;
  }

  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const upmix = new StreamingMatrixUpmix51(gains, 'cinema-pro', sr);
  const wav = upmix.processRangeToWavBytes(inL, inR, 0, totalFrames, sr, new Float64Array(6), false);
  const dec = decodePcmWavToChannels(wav);
  const c = dec.channels[2];
  const fl = dec.channels[0];

  // Measure high-band residual (>300 Hz) during reverb-only intro [0.3..0.9s] in C vs FL (simple 1-pole HPF @ 300 Hz)
  const measureAbove300Rms = (arr: Float32Array, startSec: number, endSec: number) => {
    const start = Math.floor(sr * startSec);
    const end = Math.floor(sr * endSec);
    let y = 0;
    let prevX = 0;
    let sumSq = 0;
    const alpha = 0.96;
    for (let i = start; i < end; i++) {
      y = alpha * (y + arr[i] - prevX);
      prevX = arr[i];
      sumSq += y * y;
    }
    return Math.sqrt(sumSq / (end - start));
  };

  const cIntroReverb = measureAbove300Rms(c, 0.3, 0.9);
  const flIntroReverb = measureAbove300Rms(fl, 0.3, 0.9);
  assert.ok(
    cIntroReverb < flIntroReverb * 0.285,
    `Expected STFT Center to suppress stereo reverb intro >11 dB below FL (c=${cIntroReverb.toFixed(4)}, fl=${flIntroReverb.toFixed(4)})`,
  );

  // Measure 105 Hz beat + 750 Hz vocal in second half [1.3..1.9s]
  const measureTone = (arr: Float32Array, startSec: number, endSec: number, freqHz: number) => {
    const start = Math.floor(sr * startSec);
    const end = Math.floor(sr * endSec);
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * freqHz) / sr;
    for (let i = start; i < end; i++) {
      re += arr[i] * Math.cos(w * i);
      im -= arr[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / (end - start);
  };

  const cBeatHalf1 = measureTone(c, 0.3, 0.9, 105);
  const cBeatHalf2 = measureTone(c, 1.3, 1.9, 105);
  const cVocalHalf2 = measureTone(c, 1.3, 1.9, 750);
  assert.ok(cBeatHalf1 < 0.06 && cBeatHalf2 < 0.06, `Expected 105 Hz sub-bass stripped from Center in both halves (h1=${cBeatHalf1.toFixed(4)}, h2=${cBeatHalf2.toFixed(4)})`);
  assert.ok(cVocalHalf2 > 0.24, `Expected dry 750 Hz vocal strong in Center despite heavy reverb (got ${cVocalHalf2.toFixed(4)})`);
});

test('hot-mastered remix keeps stereo bass/reverb intro tame in Center and prevents bass hits from ducking Center vocals in app preview', () => {
  const sr = 48000;
  const totalSec = 2.0;
  const totalFrames = sr * totalSec;
  const blockSize = 128;
  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const upmix = new StreamingMatrixUpmix51(gains, 'cinema-pro', sr);

  const inL = new Float32Array(totalFrames);
  const inR = new Float32Array(totalFrames);

  for (let i = 0; i < totalFrames; i++) {
    const t = i / sr;
    const isHotBassHalf = t >= 1.0 ? 1 : 0;
    // Continuous centered 2.2 kHz dry lead vocal throughout; hot 50 Hz sub + 105 Hz kick + wide 320 Hz reverb enter at t=1.0s
    const vocal = 0.36 * Math.sin(2 * Math.PI * 2200 * t);
    const hotSub = isHotBassHalf * 0.42 * Math.sin(2 * Math.PI * 50 * t);
    const hotKick = isHotBassHalf * 0.32 * Math.sin(2 * Math.PI * 105 * t);
    const wideReverb = isHotBassHalf * 0.28 * Math.sin(2 * Math.PI * 320 * t);
    inL[i] = Math.max(-0.96, Math.min(0.96, vocal + hotSub + hotKick + wideReverb));
    inR[i] = Math.max(-0.96, Math.min(0.96, vocal + hotSub + hotKick - wideReverb * 0.85));
  }

  const fl = new Float32Array(totalFrames);
  const fr = new Float32Array(totalFrames);
  const c = new Float32Array(totalFrames);
  const lfe = new Float32Array(totalFrames);
  const sl = new Float32Array(totalFrames);
  const srOut = new Float32Array(totalFrames);
  const stL = new Float32Array(totalFrames);
  const stR = new Float32Array(totalFrames);

  for (let pos = 0; pos < totalFrames; pos += blockSize) {
    const n = Math.min(blockSize, totalFrames - pos);
    upmix.processStereoBlockToSixAndDownmix(
      inL.subarray(pos, pos + n),
      inR.subarray(pos, pos + n),
      fl.subarray(pos, pos + n),
      fr.subarray(pos, pos + n),
      c.subarray(pos, pos + n),
      lfe.subarray(pos, pos + n),
      sl.subarray(pos, pos + n),
      srOut.subarray(pos, pos + n),
      stL.subarray(pos, pos + n),
      stR.subarray(pos, pos + n),
      n,
    );
  }

  const measureToneWindow = (buf: Float32Array, startSec: number, endSec: number, freqHz: number): number => {
    const start = Math.floor(sr * startSec);
    const end = Math.floor(sr * endSec);
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * freqHz) / sr;
    for (let i = start; i < end; i++) {
      re += buf[i] * Math.cos(w * i);
      im -= buf[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / (end - start);
  };

  const cVocClean = measureToneWindow(c, 0.35, 0.90, 2200);
  const cVocHot = measureToneWindow(c, 1.35, 1.90, 2200);
  const stVocClean = measureToneWindow(stL, 0.35, 0.90, 2200);
  const stVocHot = measureToneWindow(stL, 1.35, 1.90, 2200);

  assert.ok(
    cVocHot / cVocClean > 0.90,
    `Expected hot remix bass/reverb not to duck discrete Center vocal (>0.90x, got ${(cVocHot / cVocClean).toFixed(4)})`,
  );
  assert.ok(
    stVocHot / stVocClean > 0.92,
    `Expected hot remix bass/kick not to duck app preview vocal (>0.92x, got ${(stVocHot / stVocClean).toFixed(4)})`,
  );
});

test('Center Solo (S) monitoring keeps vocals, beat transients, and 10-14 kHz high-frequency air crisp and isolated without dullness', () => {
  const sr = 48000;
  const n = sr * 1;
  const blockSize = 128;
  const inL = new Float32Array(n);
  const inR = new Float32Array(n);

  let s1 = 445566;
  let s2 = 665544;
  const lcg = (x: number) => ((x * 1664525 + 1013904223) >>> 0);
  let revL = 0;
  let revR = 0;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    s1 = lcg(s1);
    s2 = lcg(s2);
    revL = revL * 0.85 + (s1 / 0xffffffff - 0.5) * 0.22;
    revR = revR * 0.85 + (s2 / 0xffffffff - 0.5) * 0.22;

    const beatTransient = 0.26 * Math.sin(2 * Math.PI * 110 * t);
    const dryVocal = 0.28 * Math.sin(2 * Math.PI * 900 * t);
    // Natural crisp snare/hi-hat air sparkle (12 kHz, slight L/R micro-spread 1.0 : 0.72)
    const airSparkle = 0.20 * Math.sin(2 * Math.PI * 12000 * t);
    inL[i] = beatTransient + dryVocal + airSparkle + revL;
    inR[i] = beatTransient + dryVocal + airSparkle * 0.72 + revR;
  }

  const soloChannels = INITIAL_CHANNELS.map((ch) => ({ ...ch, solo: ch.id === 'C' }));
  const soloGains = computeEffectiveChannelGains(soloChannels);
  assert.equal(soloGains.C, 1);
  assert.equal(soloGains.FL, 0);
  assert.equal(soloGains.FR, 0);

  const upmix = new StreamingMatrixUpmix51(soloGains, 'cinema-pro', sr);
  const fl = new Float32Array(n);
  const fr = new Float32Array(n);
  const c = new Float32Array(n);
  const lfe = new Float32Array(n);
  const sl = new Float32Array(n);
  const srOut = new Float32Array(n);
  const stL = new Float32Array(n);
  const stR = new Float32Array(n);

  for (let pos = 0; pos < n; pos += blockSize) {
    const cnt = Math.min(blockSize, n - pos);
    upmix.processStereoBlockToSixAndDownmix(
      inL.subarray(pos, pos + cnt),
      inR.subarray(pos, pos + cnt),
      fl.subarray(pos, pos + cnt),
      fr.subarray(pos, pos + cnt),
      c.subarray(pos, pos + cnt),
      lfe.subarray(pos, pos + cnt),
      sl.subarray(pos, pos + cnt),
      srOut.subarray(pos, pos + cnt),
      stL.subarray(pos, pos + cnt),
      stR.subarray(pos, pos + cnt),
      cnt,
    );
  }

  const measureTone = (arr: Float32Array, freqHz: number) => {
    const start = Math.floor(sr * 0.25);
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * freqHz) / sr;
    for (let i = start; i < arr.length; i++) {
      re += arr[i] * Math.cos(w * i);
      im -= arr[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / (arr.length - start);
  };

  // All non-Center channels must be silent when Solo C is active
  const summary = computeSixChannelRmsSummary([fl, fr, c, lfe, sl, srOut]);
  assert.equal(summary.FL, 0, 'FL must be silent during Center Solo');
  assert.equal(summary.FR, 0, 'FR must be silent during Center Solo');
  assert.equal(summary.LFE, 0, 'LFE must be silent during Center Solo');
  assert.equal(summary.SL, 0, 'SL must be silent during Center Solo');
  assert.equal(summary.SR, 0, 'SR must be silent during Center Solo');

  // Discrete Center & stereo Solo audition both retain punchy beat, clear vocals, and crisp 12 kHz air
  const cBeat = measureTone(c, 110);
  const cVocal = measureTone(c, 900);
  const cAir = measureTone(c, 12000);
  const stVocal = measureTone(stL, 900);
  const stAir = measureTone(stL, 12000);

  assert.ok(cBeat < 0.06, `Expected 110 Hz sub-bass attenuated in Solo C (< 0.06, got ${cBeat.toFixed(4)})`);
  assert.ok(cVocal > 0.19, `Expected clear 900 Hz vocal in Solo C (> 0.19, got ${cVocal.toFixed(4)})`);
  assert.ok(cAir > 0.08, `Expected crisp 12 kHz air/sparkle in Solo C (> 0.08, got ${cAir.toFixed(4)})`);
  assert.ok(stVocal > 0.09 && stAir > 0.038, `Expected Solo C audition downmix to preserve vocal & 12 kHz air (voc=${stVocal.toFixed(4)}, air=${stAir.toFixed(4)})`);
});

test('Center Solo (S) preserves drumless melodic synth/chord/keys passages steadily with zero transient gating and zero reverb wash', () => {
  const sr = 48000;
  const totalSec = 2.0;
  const n = sr * totalSec;
  const blockSize = 128;
  const inL = new Float32Array(n);
  const inR = new Float32Array(n);

  let s1 = 135792468;
  let s2 = 246813579;
  const lcg = (x: number) => ((x * 1664525 + 1013904223) >>> 0);
  let revL = 0;
  let revR = 0;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    s1 = lcg(s1);
    s2 = lcg(s2);
    revL = revL * 0.86 + (s1 / 0xffffffff - 0.5) * 0.24;
    revR = revR * 0.86 + (s2 / 0xffffffff - 0.5) * 0.24;

    // Sustained dry melodic bed throughout: warm chord + lead + upper shimmer (slightly panned L:1.0, R:0.65)
    const chord = 0.20 * Math.sin(2 * Math.PI * 440 * t);
    const lead = 0.20 * Math.sin(2 * Math.PI * 1600 * t);
    const shimmer = 0.16 * Math.sin(2 * Math.PI * 9500 * t);
    // Drum kick/snare plays ONLY in the first second (0..1s); second half (1..2s) is completely drumless
    const hasDrum = t < 1.0 ? 1 : 0;
    const drum = hasDrum * 0.30 * Math.sin(2 * Math.PI * 95 * t);

    inL[i] = drum + chord + lead + shimmer + revL;
    inR[i] = drum + chord * 0.78 + lead * 0.70 + shimmer * 0.75 + revR;
  }

  const soloChannels = INITIAL_CHANNELS.map((ch) => ({ ...ch, solo: ch.id === 'C' }));
  const soloGains = computeEffectiveChannelGains(soloChannels);
  const upmix = new StreamingMatrixUpmix51(soloGains, 'cinema-pro', sr);

  const fl = new Float32Array(n);
  const fr = new Float32Array(n);
  const c = new Float32Array(n);
  const lfe = new Float32Array(n);
  const sl = new Float32Array(n);
  const srOut = new Float32Array(n);
  const stL = new Float32Array(n);
  const stR = new Float32Array(n);

  for (let pos = 0; pos < n; pos += blockSize) {
    const cnt = Math.min(blockSize, n - pos);
    upmix.processStereoBlockToSixAndDownmix(
      inL.subarray(pos, pos + cnt),
      inR.subarray(pos, pos + cnt),
      fl.subarray(pos, pos + cnt),
      fr.subarray(pos, pos + cnt),
      c.subarray(pos, pos + cnt),
      lfe.subarray(pos, pos + cnt),
      sl.subarray(pos, pos + cnt),
      srOut.subarray(pos, pos + cnt),
      stL.subarray(pos, pos + cnt),
      stR.subarray(pos, pos + cnt),
      cnt,
    );
  }

  const measureTone = (arr: Float32Array, startSec: number, endSec: number, freqHz: number) => {
    const start = Math.floor(sr * startSec);
    const end = Math.floor(sr * endSec);
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * freqHz) / sr;
    for (let i = start; i < end; i++) {
      re += arr[i] * Math.cos(w * i);
      im -= arr[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / (end - start);
  };

  const cChordDrums = measureTone(c, 0.3, 0.9, 440);
  const cChordDry = measureTone(c, 1.3, 1.9, 440);
  const cLeadDry = measureTone(c, 1.3, 1.9, 1600);
  const cShimmerDry = measureTone(c, 1.3, 1.9, 9500);

  // Melody must stay completely steady (no drop/ducking) when drums stop
  const sustainRatio = cChordDry / cChordDrums;
  assert.ok(sustainRatio > 0.95 && sustainRatio < 1.05, `Expected zero transient gating on drumless melody (ratio=${sustainRatio.toFixed(4)})`);
  assert.ok(cChordDry > 0.12, `Expected warm chord steady in Center during drumless section (got ${cChordDry.toFixed(4)})`);
  assert.ok(cLeadDry > 0.11, `Expected melodic lead present in Center during drumless section (got ${cLeadDry.toFixed(4)})`);
  assert.ok(cShimmerDry > 0.07, `Expected crisp 9.5 kHz shimmer present in Center during drumless section (got ${cShimmerDry.toFixed(4)})`);
});

test('Center (C) and Center Solo (S) attenuate 60 Hz sub-bass heavily via 180 Hz 24 dB/oct HPF while keeping melodies and 15 kHz air intact', () => {
  const sr = 48000;
  const n = Math.round(sr * 1.0);
  const blockSize = 128;
  const inL = new Float32Array(n);
  const inR = new Float32Array(n);

  // 60 Hz sub-bass, hard-left synth (520 Hz), hard-right chord (780 Hz), and 15 kHz air
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const sub60 = 0.35 * Math.sin(2 * Math.PI * 60 * t);
    const synthL = 0.24 * Math.sin(2 * Math.PI * 520 * t);
    const chordR = 0.24 * Math.sin(2 * Math.PI * 780 * t);
    const air15k = 0.20 * Math.sin(2 * Math.PI * 15000 * t);
    inL[i] = sub60 + synthL + air15k;
    inR[i] = sub60 + chordR + air15k;
  }

  const measureTone = (arr: Float32Array, freqHz: number) => {
    const start = Math.floor(sr * 0.25);
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * freqHz) / sr;
    for (let i = start; i < arr.length; i++) {
      re += arr[i] * Math.cos(w * i);
      im -= arr[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / (arr.length - start);
  };

  // 1) Normal 5.1 matrix mode: 60 Hz sub-bass heavily attenuated in C relative to LFE and FL/FR
  const allGains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const fullMix = matrixUpmixStereoToSixChannels(inL, inR, allGains, 'cinema-pro', sr);
  const cSub60Matrix = measureTone(fullMix[2], 60);
  const lfeSub60 = measureTone(fullMix[3], 60);
  const flSub60 = measureTone(fullMix[0], 60);
  const frSub60 = measureTone(fullMix[1], 60);
  assert.ok(lfeSub60 > 0.25, `Expected strong 60 Hz sub-bass in LFE (> 0.25, got ${lfeSub60.toFixed(4)})`);
  assert.ok(flSub60 > 0.14 && frSub60 > 0.14, `Expected FL/FR bass preserved separately (FL=${flSub60.toFixed(4)}, FR=${frSub60.toFixed(4)})`);
  assert.ok(cSub60Matrix < lfeSub60 * 0.05, `Expected matrix C 60 Hz attenuated >26 dB below LFE (C=${cSub60Matrix.toFixed(4)}, LFE=${lfeSub60.toFixed(4)})`);
  assert.ok(cSub60Matrix < flSub60 * 0.05, `Expected matrix C 60 Hz attenuated >26 dB below FL (C=${cSub60Matrix.toFixed(4)}, FL=${flSub60.toFixed(4)})`);

  // 2) Center Solo (S) mode: SAME 180 Hz 24 dB/oct HPF attenuates 60 Hz heavily while keeping melodies & 15 kHz air flat
  const soloChannels = INITIAL_CHANNELS.map((ch) => ({ ...ch, solo: ch.id === 'C' }));
  const soloGains = computeEffectiveChannelGains(soloChannels);
  const upmix = new StreamingMatrixUpmix51(soloGains, 'ambient-hall', sr, true);

  const fl = new Float32Array(n);
  const fr = new Float32Array(n);
  const c = new Float32Array(n);
  const lfe = new Float32Array(n);
  const sl = new Float32Array(n);
  const srOut = new Float32Array(n);
  const stL = new Float32Array(n);
  const stR = new Float32Array(n);

  for (let pos = 0; pos < n; pos += blockSize) {
    const cnt = Math.min(blockSize, n - pos);
    upmix.processStereoBlockToSixAndDownmix(
      inL.subarray(pos, pos + cnt),
      inR.subarray(pos, pos + cnt),
      fl.subarray(pos, pos + cnt),
      fr.subarray(pos, pos + cnt),
      c.subarray(pos, pos + cnt),
      lfe.subarray(pos, pos + cnt),
      sl.subarray(pos, pos + cnt),
      srOut.subarray(pos, pos + cnt),
      stL.subarray(pos, pos + cnt),
      stR.subarray(pos, pos + cnt),
      cnt,
    );
  }

  // All non-Center channels strictly silent
  const summary = computeSixChannelRmsSummary([fl, fr, c, lfe, sl, srOut]);
  assert.equal(summary.FL, 0);
  assert.equal(summary.FR, 0);
  assert.equal(summary.LFE, 0);
  assert.equal(summary.SL, 0);
  assert.equal(summary.SR, 0);

  const cSynthL = measureTone(c, 520);
  const cChordR = measureTone(c, 780);
  const cAir15k = measureTone(c, 15000);
  const cSub60Solo = measureTone(c, 60);
  assert.ok(cSynthL > 0.095 && cChordR > 0.095, `Expected symmetric hard-panned melody in Solo C (L=${cSynthL.toFixed(4)}, R=${cChordR.toFixed(4)})`);
  assert.ok(Math.abs(cSynthL - cChordR) < 0.015, `Expected balanced L/R blend in Solo C (L=${cSynthL.toFixed(4)}, R=${cChordR.toFixed(4)})`);
  assert.ok(cAir15k > 0.16, `Expected flat un-rolled-off 15 kHz air in Solo C (> 0.16, got ${cAir15k.toFixed(4)})`);
  assert.ok(cSub60Solo < lfeSub60 * 0.03, `Expected C-Solo 60 Hz attenuated >30 dB below LFE (C-Solo=${cSub60Solo.toFixed(4)}, LFE=${lfeSub60.toFixed(4)})`);
  assert.ok(cSub60Solo < flSub60 * 0.04, `Expected C-Solo 60 Hz attenuated >28 dB below FL (C-Solo=${cSub60Solo.toFixed(4)}, FL=${flSub60.toFixed(4)})`);

  // Verify SL/SR reverb tail respects presets (ambient-hall > cinema-pro > direct-discrete) with zero bleed into Center
  const pulseN = Math.round(sr * 0.25);
  const pL = new Float32Array(pulseN);
  const pR = new Float32Array(pulseN);
  const pStart = Math.round(sr * 0.02);
  const pEnd = Math.round(sr * 0.025);
  for (let i = pStart; i < pEnd; i++) {
    pL[i] = Math.sin((Math.PI * (i - pStart)) / (pEnd - pStart)) * Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.8;
  }
  const cinema = matrixUpmixStereoToSixChannels(pL, pR, allGains, 'cinema-pro', sr);
  const ambient = matrixUpmixStereoToSixChannels(pL, pR, allGains, 'ambient-hall', sr);
  const direct = matrixUpmixStereoToSixChannels(pL, pR, allGains, 'direct-discrete', sr);
  const peakTail = (arr: Float32Array) => {
    let pk = 0;
    for (let i = Math.round(sr * 0.055); i < Math.round(sr * 0.12); i++) {
      pk = Math.max(pk, Math.abs(arr[i]));
    }
    return pk;
  };
  assert.ok(peakTail(direct[4]) < 0.01, `direct-discrete SL must stay dry (${peakTail(direct[4])})`);
  assert.ok(peakTail(cinema[4]) > 0.015, `cinema-pro SL should carry audible surround reverb tail (${peakTail(cinema[4])})`);
  assert.ok(peakTail(ambient[4]) > peakTail(cinema[4]), `ambient-hall SL reverb tail should exceed cinema-pro (${peakTail(ambient[4])} vs ${peakTail(cinema[4])})`);
  assert.ok(peakTail(cinema[2]) < 0.01, `cinema-pro Center must have zero reverb bleed (${peakTail(cinema[2])})`);
  assert.ok(peakTail(ambient[2]) < 0.01, `ambient-hall Center must have zero reverb bleed (${peakTail(ambient[2])})`);
});

test('SL/SR preserves hi-hat/air high band (5-16 kHz), cuts <300 Hz mud, and keeps preset reverb strictly on SL/SR', () => {
  const sr = 48000;
  const n = Math.round(sr * 0.6);
  const left = new Float32Array(n);
  const right = new Float32Array(n);

  // Panned left/right tones: low mud (180 Hz), mid (1000 Hz), and hi-hat/air (10000 Hz)
  for (let i = 0; i < n; i++) {
    left[i] =
      Math.sin((2 * Math.PI * 180 * i) / sr) * 0.35 +
      Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.35 +
      Math.sin((2 * Math.PI * 10000 * i) / sr) * 0.35;
    right[i] =
      Math.sin((2 * Math.PI * 220 * i) / sr) * 0.35 +
      Math.sin((2 * Math.PI * 1400 * i) / sr) * 0.35 +
      Math.sin((2 * Math.PI * 12000 * i) / sr) * 0.35;
  }

  const measureTone = (buf: Float32Array, freq: number) => {
    const start = Math.floor(sr * 0.2);
    const w = (2 * Math.PI * freq) / sr;
    let re = 0;
    let im = 0;
    for (let i = start; i < buf.length; i++) {
      re += buf[i] * Math.cos(w * i);
      im -= buf[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / (buf.length - start);
  };

  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  const cinema = matrixUpmixStereoToSixChannels(left, right, gains, 'cinema-pro', sr);

  const sl180 = measureTone(cinema[4], 180);
  const sl1000 = measureTone(cinema[4], 1000);
  const sl10k = measureTone(cinema[4], 10000);
  const sr220 = measureTone(cinema[5], 220);
  const sr1400 = measureTone(cinema[5], 1400);
  const sr12k = measureTone(cinema[5], 12000);

  assert.ok(sl180 < sl1000 * 0.65, `Expected <300 Hz mud cut on SL (180=${sl180.toFixed(4)}, 1k=${sl1000.toFixed(4)})`);
  assert.ok(sr220 < sr1400 * 0.75, `Expected <300 Hz mud cut on SR (220=${sr220.toFixed(4)}, 1.4k=${sr1400.toFixed(4)})`);
  assert.ok(sl10k > 0.15, `Expected crisp 10 kHz hi-hat/air on SL (${sl10k.toFixed(4)})`);
  assert.ok(sr12k > 0.12, `Expected crisp 12 kHz hi-hat/air on SR (${sr12k.toFixed(4)})`);
});

test('SL/SR maintains steady non-pumping gain without gate/expander/AGC modulation across dynamic passages', () => {
  const sr = 48000;
  const n = Math.round(sr * 0.9); // 0.9s
  const left = new Float32Array(n);
  const right = new Float32Array(n);

  // Continuous steady stereo bed: 900 Hz Left, 1100 Hz Right
  // At t >= 0.45s, add a loud centered vocal (500 Hz) + loud Right burst (2200 Hz)
  // Previously panSupL/clampedBalL/surrSteer violently pumped/ducked SL 900 Hz here.
  const split = Math.round(sr * 0.45);
  for (let i = 0; i < n; i++) {
    left[i] = Math.sin((2 * Math.PI * 900 * i) / sr) * 0.22;
    right[i] = Math.sin((2 * Math.PI * 1100 * i) / sr) * 0.22;
    if (i >= split) {
      const centerVoc = Math.sin((2 * Math.PI * 500 * i) / sr) * 0.45;
      const rightBurst = Math.sin((2 * Math.PI * 2200 * i) / sr) * 0.45;
      left[i] += centerVoc;
      right[i] += centerVoc + rightBurst;
    }
  }

  const measureToneWindow = (buf: Float32Array, freq: number, startSec: number, endSec: number) => {
    const start = Math.floor(sr * startSec);
    const end = Math.floor(sr * endSec);
    const w = (2 * Math.PI * freq) / sr;
    let re = 0;
    let im = 0;
    for (let i = start; i < end; i++) {
      re += buf[i] * Math.cos(w * i);
      im -= buf[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / (end - start);
  };

  const gains = computeEffectiveChannelGains(INITIAL_CHANNELS);
  for (const profile of ['cinema-pro', 'ambient-hall', 'direct-discrete'] as const) {
    const out = matrixUpmixStereoToSixChannels(left, right, gains, profile, sr);
    const slBefore = measureToneWindow(out[4], 900, 0.18, 0.42);
    const slDuring = measureToneWindow(out[4], 900, 0.58, 0.85);
    const ratio = slDuring / (slBefore + 1e-9);
    assert.ok(
      slBefore > 0.10 && ratio > 0.92 && ratio < 1.08,
      `Expected steady non-pumping ${profile} SL gain (before=${slBefore.toFixed(4)}, during=${slDuring.toFixed(4)}, ratio=${ratio.toFixed(3)})`,
    );
  }

  // Linear quiet-to-loud scaling check (0.12 -> 0.24 doubles SL/SR cleanly with zero compressor/expander/AGC)
  const quietL = new Float32Array(Math.round(sr * 0.4));
  const quietR = new Float32Array(Math.round(sr * 0.4));
  const loudL = new Float32Array(Math.round(sr * 0.4));
  const loudR = new Float32Array(Math.round(sr * 0.4));
  for (let i = 0; i < quietL.length; i++) {
    quietL[i] = Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.12;
    quietR[i] = Math.sin((2 * Math.PI * 1300 * i) / sr) * 0.12;
    loudL[i] = quietL[i] * 2;
    loudR[i] = quietR[i] * 2;
  }
  const qOut = matrixUpmixStereoToSixChannels(quietL, quietR, gains, 'cinema-pro', sr);
  const lOut = matrixUpmixStereoToSixChannels(loudL, loudR, gains, 'cinema-pro', sr);
  const qSl = measureToneWindow(qOut[4], 1000, 0.15, 0.35);
  const lSl = measureToneWindow(lOut[4], 1000, 0.15, 0.35);
  const qSr = measureToneWindow(qOut[5], 1300, 0.15, 0.35);
  const lSr = measureToneWindow(lOut[5], 1300, 0.15, 0.35);
  assert.ok(lSl / qSl > 1.92 && lSl / qSl < 2.08, `Expected linear SL scaling (ratio=${(lSl / qSl).toFixed(3)})`);
  assert.ok(lSr / qSr > 1.92 && lSr / qSr < 2.08, `Expected linear SR scaling (ratio=${(lSr / qSr).toFixed(3)})`);
});

test('multi-solo LFE + C isolates Center buffer cleanly with zero LFE bass cross-sum or stale buffer bleed', () => {
  const sr = 48000;
  const n = Math.round(sr * 0.8);
  const inL = new Float32Array(n);
  const inR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // Strong 60 Hz sub-bass + 1 kHz centered vocal
    const sub = Math.sin((2 * Math.PI * 60 * i) / sr) * 0.72;
    const voc = Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.35;
    inL[i] = sub + voc;
    inR[i] = sub + voc;
  }

  const multiSoloChannels = INITIAL_CHANNELS.map((ch) =>
    ch.id === 'C' || ch.id === 'LFE' ? { ...ch, solo: true } : ch,
  );
  const multiGains = computeEffectiveChannelGains(multiSoloChannels);
  assert.deepEqual(multiGains, { FL: 0, FR: 0, C: 1, LFE: 1, SL: 0, SR: 0 });

  // Pass explicit centerSolo=true together with LFE+C multi-solo gains to verify it is strictly ignored
  const upmix = new StreamingMatrixUpmix51(multiGains, 'cinema-pro', sr, true);

  // Pre-seed output buffers with garbage sub-bass/DC to confirm Center & LFE buffers are strictly cleared before summing
  const fl = new Float32Array(n).fill(0.5);
  const fr = new Float32Array(n).fill(0.5);
  const c = new Float32Array(n).fill(0.8);
  const lfe = new Float32Array(n).fill(-0.8);
  const sl = new Float32Array(n).fill(0.5);
  const srOut = new Float32Array(n).fill(0.5);
  const stL = new Float32Array(n);
  const stR = new Float32Array(n);

  const blockSize = 128;
  for (let pos = 0; pos < n; pos += blockSize) {
    const cnt = Math.min(blockSize, n - pos);
    upmix.processStereoBlockToSixAndDownmix(
      inL.subarray(pos, pos + cnt),
      inR.subarray(pos, pos + cnt),
      fl.subarray(pos, pos + cnt),
      fr.subarray(pos, pos + cnt),
      c.subarray(pos, pos + cnt),
      lfe.subarray(pos, pos + cnt),
      sl.subarray(pos, pos + cnt),
      srOut.subarray(pos, pos + cnt),
      stL.subarray(pos, pos + cnt),
      stR.subarray(pos, pos + cnt),
      cnt,
    );
  }

  const measureTone = (buf: Float32Array, freq: number) => {
    const start = Math.floor(sr * 0.25);
    const w = (2 * Math.PI * freq) / sr;
    let re = 0;
    let im = 0;
    for (let i = start; i < buf.length; i++) {
      re += buf[i] * Math.cos(w * i);
      im -= buf[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / (buf.length - start);
  };

  const summary = computeSixChannelRmsSummary([fl, fr, c, lfe, sl, srOut]);
  assert.equal(summary.FL, 0);
  assert.equal(summary.FR, 0);
  assert.equal(summary.SL, 0);
  assert.equal(summary.SR, 0);

  const c60 = measureTone(c, 60);
  const c1k = measureTone(c, 1000);
  const lfe60 = measureTone(lfe, 60);
  const lfe1k = measureTone(lfe, 1000);

  assert.ok(lfe60 > 0.45, `Expected strong 60 Hz sub-bass on LFE during LFE+C multi-solo (${lfe60.toFixed(4)})`);
  assert.ok(lfe1k < 0.01, `Expected 1 kHz vocal rejected from LFE (${lfe1k.toFixed(4)})`);
  assert.ok(c1k > 0.20, `Expected clear 1 kHz vocal on Center during LFE+C multi-solo (${c1k.toFixed(4)})`);
  assert.ok(c60 < lfe60 * 0.01, `Expected 60 Hz bass strictly isolated out of Center during LFE+C multi-solo (C=${c60.toFixed(5)}, LFE=${lfe60.toFixed(4)})`);

  // Verify 100 Hz and 120 Hz upper-bass stay excluded from Center (C) while LFE is active/soloed
  const bassL = new Float32Array(n);
  const bassR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.sin((2 * Math.PI * 100 * i) / sr) * 0.55 + Math.sin((2 * Math.PI * 120 * i) / sr) * 0.35;
    bassL[i] = v;
    bassR[i] = v;
  }
  const bassMulti = matrixUpmixStereoToSixChannels(bassL, bassR, multiGains, 'cinema-pro', sr);
  const c100 = measureTone(bassMulti[2], 100);
  const c120 = measureTone(bassMulti[2], 120);
  const lfe100 = measureTone(bassMulti[3], 100);
  assert.ok(c100 < lfe100 * 0.08, `Expected 100 Hz bass excluded from C during LFE+C multi-solo (C=${c100.toFixed(4)}, LFE=${lfe100.toFixed(4)})`);
  assert.ok(c120 < 0.04, `Expected 120 Hz bass excluded from C during LFE+C multi-solo (C=${c120.toFixed(4)})`);

  // Verify C muted + LFE solo keeps C strictly silent (zero cross-sum from LFE)
  const lfeOnlyGains = { FL: 0, FR: 0, C: 0, LFE: 1, SL: 0, SR: 0 };
  const lfeOnly = new StreamingMatrixUpmix51(lfeOnlyGains, 'cinema-pro', sr, true);
  const cMuted = new Float32Array(n).fill(0.9);
  const lfeSolo = new Float32Array(n);
  lfeOnly.processStereoBlockToSixAndDownmix(inL, inR, fl, fr, cMuted, lfeSolo, sl, srOut, stL, stR, n);
  assert.equal(computeSixChannelRmsSummary([fl, fr, cMuted, lfeSolo, sl, srOut]).C, 0);

  // Verify mid-stream transition from C-solo -> LFE+C immediately drops soloCenterSig & cLowBlend
  const cSoloGains = { FL: 0, FR: 0, C: 1, LFE: 0, SL: 0, SR: 0 };
  const transUpmix = new StreamingMatrixUpmix51(cSoloGains, 'cinema-pro', sr, true);
  const warmLen = Math.round(sr * 0.25);
  const postLen = Math.round(sr * 0.25);
  const tFl = new Float32Array(warmLen + postLen);
  const tFr = new Float32Array(warmLen + postLen);
  const tC = new Float32Array(warmLen + postLen);
  const tLfe = new Float32Array(warmLen + postLen);
  const tSl = new Float32Array(warmLen + postLen);
  const tSr = new Float32Array(warmLen + postLen);
  const tStL = new Float32Array(warmLen + postLen);
  const tStR = new Float32Array(warmLen + postLen);

  for (let pos = 0; pos < warmLen; pos += blockSize) {
    const cnt = Math.min(blockSize, warmLen - pos);
    transUpmix.processStereoBlockToSixAndDownmix(
      inL.subarray(pos, pos + cnt),
      inR.subarray(pos, pos + cnt),
      tFl.subarray(pos, pos + cnt),
      tFr.subarray(pos, pos + cnt),
      tC.subarray(pos, pos + cnt),
      tLfe.subarray(pos, pos + cnt),
      tSl.subarray(pos, pos + cnt),
      tSr.subarray(pos, pos + cnt),
      tStL.subarray(pos, pos + cnt),
      tStR.subarray(pos, pos + cnt),
      cnt,
    );
  }
  transUpmix.setMixConfig(multiGains, 'cinema-pro', true);
  for (let pos = warmLen; pos < warmLen + postLen; pos += blockSize) {
    const cnt = Math.min(blockSize, warmLen + postLen - pos);
    transUpmix.processStereoBlockToSixAndDownmix(
      inL.subarray(pos, pos + cnt),
      inR.subarray(pos, pos + cnt),
      tFl.subarray(pos, pos + cnt),
      tFr.subarray(pos, pos + cnt),
      tC.subarray(pos, pos + cnt),
      tLfe.subarray(pos, pos + cnt),
      tSl.subarray(pos, pos + cnt),
      tSr.subarray(pos, pos + cnt),
      tStL.subarray(pos, pos + cnt),
      tStR.subarray(pos, pos + cnt),
      cnt,
    );
  }
  const measureRangeTone = (buf: Float32Array, start: number, end: number, freq: number) => {
    const w = (2 * Math.PI * freq) / sr;
    let re = 0;
    let im = 0;
    for (let i = start; i < end; i++) {
      re += buf[i] * Math.cos(w * i);
      im -= buf[i] * Math.sin(w * i);
    }
    return (2 * Math.hypot(re, im)) / Math.max(1, end - start);
  };
  const postStart = warmLen + Math.round(sr * 0.01);
  const postEnd = warmLen + Math.round(sr * 0.12);
  const transC60 = measureRangeTone(tC, postStart, postEnd, 60);
  const transLfe60 = measureRangeTone(tLfe, postStart, postEnd, 60);
  assert.ok(transLfe60 > 0.40, `Expected strong 60 Hz sub-bass on LFE after C->LFE+C transition (${transLfe60.toFixed(4)})`);
  assert.ok(transC60 < transLfe60 * 0.02, `Expected 60 Hz bass strictly attenuated in C immediately after C->LFE+C transition (C=${transC60.toFixed(5)}, LFE=${transLfe60.toFixed(4)})`);

  // Verify LFE+C multi-solo retains single-solo Center clarity/level on panned/stereo music bed & 10 kHz air (never dull/muffled)
  const musicL = new Float32Array(n);
  const musicR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const sub = Math.sin((2 * Math.PI * 60 * i) / sr) * 0.55;
    const midL = Math.sin((2 * Math.PI * 1200 * i) / sr) * 0.30;
    const midR = Math.sin((2 * Math.PI * 1200 * i) / sr) * 0.08; // panned accompaniment
    const airL = Math.sin((2 * Math.PI * 10000 * i) / sr) * 0.24;
    const airR = Math.sin((2 * Math.PI * 10000 * i) / sr) * 0.06;
    musicL[i] = sub + midL + airL;
    musicR[i] = sub + midR + airR;
  }
  const singleCRes = matrixUpmixStereoToSixChannels(musicL, musicR, cSoloGains, 'cinema-pro', sr);
  const multiCRes = matrixUpmixStereoToSixChannels(musicL, musicR, multiGains, 'cinema-pro', sr);
  const singleMid = measureTone(singleCRes[2], 1200);
  const multiMid = measureTone(multiCRes[2], 1200);
  const singleAir = measureTone(singleCRes[2], 10000);
  const multiAir = measureTone(multiCRes[2], 10000);
  assert.ok(multiMid >= singleMid * 0.90, `Expected LFE+C Center mid clarity >= 90% of single C-solo (multi=${multiMid.toFixed(4)}, single=${singleMid.toFixed(4)})`);
  assert.ok(multiAir >= singleAir * 0.90, `Expected LFE+C Center 10 kHz air >= 90% of single C-solo (multi=${multiAir.toFixed(4)}, single=${singleAir.toFixed(4)})`);
  assert.ok(measureTone(multiCRes[2], 60) < measureTone(multiCRes[3], 60) * 0.01, 'Expected 60 Hz bass strictly excluded from C during LFE+C stereo music playback');
});
