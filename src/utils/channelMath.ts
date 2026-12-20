import type {
  Ac3BitrateKbps,
  ChannelConfig,
  ChannelId,
  ExportFormat,
  SpatialContainerFormat,
  UpmixProfile,
} from './audioTypes';

export function dbToLinear(db: number): number {
  if (db <= -60) return 0;
  return Math.pow(10, db / 20);
}

export const MIN_GAIN_DB = -18;
export const MAX_GAIN_DB = 6;

/**
 * Canonical 5.1 surround channel order matching WAVEFORMATEXTENSIBLE (dwChannelMask 0x003F),
 * Web Audio ChannelMergerNode(6), and FFmpeg 5.1 layout (FL, FR, C, LFE, SL, SR).
 */
export const DISCRETE_51_CHANNEL_ORDER: readonly ChannelId[] = ['FL', 'FR', 'C', 'LFE', 'SL', 'SR'];

export const DISCRETE_51_CHANNEL_INDEX: Record<ChannelId, number> = {
  FL: 0,
  FR: 1,
  C: 2,
  LFE: 3,
  SL: 4,
  SR: 5,
};

export function getDiscrete51ChannelIndex(channelId: ChannelId): number {
  return DISCRETE_51_CHANNEL_INDEX[channelId];
}

export function clampGainDb(db: number): number {
  return Math.max(MIN_GAIN_DB, Math.min(MAX_GAIN_DB, Math.round(db * 10) / 10));
}

/**
 * Computes effective linear gain for each of the 6 channels respecting Mute and Solo rules.
 * If any channel has `solo: true`, only soloed (and non-muted) channels remain audible.
 */
export function computeEffectiveChannelGains(channels: ChannelConfig[]): Record<ChannelId, number> {
  const anySolo = channels.some((ch) => ch.solo);
  const result: Record<ChannelId, number> = {
    FL: 1,
    FR: 1,
    C: 1,
    LFE: 1,
    SL: 1,
    SR: 1,
  };

  for (const ch of channels) {
    if (ch.muted || (anySolo && !ch.solo)) {
      result[ch.id] = 0;
    } else {
      result[ch.id] = dbToLinear(ch.gainDb);
    }
  }

  return result;
}

export function hasCustomChannelEdits(
  channels: ChannelConfig[],
  upmixProfile: UpmixProfile = 'cinema-pro',
): boolean {
  if (upmixProfile !== 'cinema-pro') return true;
  return channels.some((ch) => ch.muted || ch.solo || Math.abs(ch.gainDb) > 0.01);
}

export function sanitizeInputExtension(filename: string): string {
  const parts = filename.toLowerCase().trim().split('.');
  if (parts.length < 2) return 'wav';
  const ext = parts[parts.length - 1].replace(/[^a-z0-9]/g, '');
  const allowed = new Set([
    'wav',
    'mp3',
    'flac',
    'aac',
    'm4a',
    'ogg',
    'opus',
    'webm',
    'mp4',
    'mov',
    'mkv',
    'm4v',
    'aiff',
    'wma',
    'ac3',
  ]);
  return allowed.has(ext) ? ext : 'bin';
}

export function isSupportedAudioFile(filename: string, mimeType: string): boolean {
  if (
    mimeType &&
    (mimeType.startsWith('audio/') ||
      mimeType === 'video/mp4' ||
      mimeType === 'video/webm' ||
      mimeType === 'video/quicktime' ||
      mimeType === 'video/x-matroska' ||
      mimeType === 'video/x-m4v')
  ) {
    return true;
  }
  const ext = sanitizeInputExtension(filename);
  return ext !== 'bin';
}

export function buildOutputAc3Filename(sourceFilename: string): string {
  return buildOutputFilename(sourceFilename, 'ac3', 'wav');
}

export function buildOutputFilename(
  sourceFilename: string,
  format: ExportFormat,
  spatialContainer: SpatialContainerFormat = 'mp3',
): string {
  const base = sourceFilename
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const safeBase = base.length > 0 ? base : 'surround_mix';
  switch (format) {
    case 'ac3':
      return `${safeBase}_5.1.ac3`;
    case 'dts':
      return `${safeBase}_5.1.dts`;
    case 'flac':
      return `${safeBase}_5.1.flac`;
    case '8d-spatial':
      return `${safeBase}_8D_Spatial.${spatialContainer}`;
    case '8d-51-ac3':
      return `${safeBase}_5.1_8D_Rotating.ac3`;
  }
}

/**
 * Builds the standard, reliable FFmpeg command arguments for 5.1 AC3 encoding
 * without fragile filter_complex syntax.
 */
export function buildAc3FfmpegArgs(
  inputName: string,
  outputName: string,
  bitrateKbps: Ac3BitrateKbps = 448,
): string[] {
  return buildFfmpegArgsForFormat(inputName, outputName, 'ac3', { bitrateKbps });
}

export function buildFfmpegArgsForFormat(
  inputName: string,
  outputName: string,
  format: ExportFormat,
  options: {
    bitrateKbps?: Ac3BitrateKbps;
    spatialContainer?: SpatialContainerFormat;
  } = {},
): string[] {
  const bitrateKbps = options.bitrateKbps ?? 448;
  switch (format) {
    case 'ac3':
    case '8d-51-ac3':
      return [
        '-y',
        '-i',
        inputName,
        '-vn',
        '-c:a',
        'ac3',
        '-b:a',
        `${bitrateKbps}k`,
        '-ar',
        '48000',
        '-ac',
        '6',
        outputName,
      ];
    case 'dts':
      return [
        '-y',
        '-i',
        inputName,
        '-vn',
        '-c:a',
        'dca',
        '-strict',
        '-2',
        '-b:a',
        '768k',
        '-ar',
        '48000',
        '-ac',
        '6',
        outputName,
      ];
    case 'flac':
      return [
        '-y',
        '-i',
        inputName,
        '-vn',
        '-c:a',
        'flac',
        '-compression_level',
        '1',
        '-ar',
        '48000',
        '-ac',
        '6',
        outputName,
      ];
    case '8d-spatial':
      if (options.spatialContainer === 'wav') {
        return ['-y', '-i', inputName, '-vn', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', outputName];
      }
      return [
        '-y',
        '-i',
        inputName,
        '-vn',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '320k',
        '-compression_level',
        '5',
        '-ar',
        '48000',
        '-ac',
        '2',
        outputName,
      ];
  }
}

export function isValidAc3Bitstream(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 64 && bytes[0] === 0x0b && bytes[1] === 0x77;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const totalSec = Math.floor(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Generates a deterministic, pleasant harmonic stereo PCM WAV buffer (Uint8Array)
 * with distinct left/right panning, center harmonic focus, and 55 Hz LFE sub-bass pulse
 * so users can audition all 6 separated channels immediately.
 */
export function createDemoStereoWavBuffer(
  durationSec = 8,
  sampleRate = 48000,
): Uint8Array {
  const numChannels = 2;
  const bitsPerSample = 16;
  const numFrames = Math.floor(durationSec * sampleRate);
  const dataSize = numFrames * numChannels * (bitsPerSample / 8);
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * (bitsPerSample / 8), true);
  view.setUint16(32, numChannels * (bitsPerSample / 8), true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const t = i / sampleRate;
    const fadeIn = Math.min(1, t / 0.25);
    const fadeOut = Math.min(1, (durationSec - t) / 0.5);
    const env = fadeIn * fadeOut;

    // Punchy 120 BPM sub-bass kick & drop envelope every 0.5s (45-58 Hz)
    const beatPhase = (t * 2.0) % 1.0; // 2 beats/sec = 120 BPM
    const kickEnv = Math.exp(-beatPhase * 6.5);
    const dropEnv = 0.28 + 0.72 * kickEnv;
    const subFreq = 46 + 24 * Math.exp(-beatPhase * 18);
    const bass = Math.sin(2 * Math.PI * subFreq * t) * 0.44 * dropEnv;

    // Centered warm lead harmonic (drives Center & Mains)
    const centerPulse = 0.55 + 0.45 * Math.sin(2 * Math.PI * 1.0 * t);
    const root = Math.sin(2 * Math.PI * 196.0 * t) * 0.16 * centerPulse;
    const lead = Math.sin(2 * Math.PI * 523.25 * t) * 0.08 * Math.max(0, Math.sin(2 * Math.PI * 0.5 * t));

    // Stereo panned harmonic arpeggio (drives FL/FR & SL/SR separation)
    const pan = 0.5 + 0.44 * Math.sin(2 * Math.PI * 0.35 * t);
    const fifth = Math.sin(2 * Math.PI * 293.66 * t) * 0.16;
    const minorThird = Math.sin(2 * Math.PI * 233.08 * t + 0.35 * Math.sin(2 * Math.PI * 0.25 * t)) * 0.15;
    const shimmer = Math.sin(2 * Math.PI * 880 * t) * 0.06 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 2.0 * t));

    const left = Math.max(
      -0.95,
      Math.min(0.95, (bass + root + lead + fifth * (1 - pan * 0.65) + shimmer * (1 - pan)) * env),
    );
    const right = Math.max(
      -0.95,
      Math.min(0.95, (bass + root + lead + minorThird * (0.35 + pan * 0.65) + shimmer * pan) * env),
    );

    view.setInt16(offset, Math.round(left * 32767), true);
    view.setInt16(offset + 2, Math.round(right * 32767), true);
    offset += 4;
  }

  return new Uint8Array(buffer);
}

/**
 * Encodes an array of 6 Float32Arrays ([FL, FR, C, LFE, SL, SR]) into a valid 48kHz PCM16 6-channel
 * WAVEFORMATEXTENSIBLE WAV Uint8Array with explicit 5.1 channel mask (0x003F: FL+FR+FC+LFE+BL+BR)
 * so FFmpeg maps all 6 channels deterministically without layout guessing.
 */
export function encodeSixChannelPcmWav(
  channelData: readonly Float32Array[],
  sampleRate = 48000,
): Uint8Array {
  if (channelData.length !== 6) {
    throw new Error(`Expected 6 discrete channels for 5.1 WAV encoding, received ${channelData.length}.`);
  }
  const numChannels = 6;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const maxFrames = 600 * 48000;
  const numFrames = Math.min(channelData[0].length, maxFrames);
  const dataSize = numFrames * blockAlign;
  const fmtChunkSize = 40; // WAVEFORMATEXTENSIBLE
  const headerSize = 12 + 8 + fmtChunkSize + 8; // 68 bytes
  let buffer: ArrayBuffer;
  try {
    buffer = new ArrayBuffer(headerSize + dataSize);
  } catch (err) {
    throw new Error('Memory allocation limit reached for 5.1 multichannel audio buffer. Please use a shorter track or smaller file size.');
  }
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, headerSize - 8 + dataSize, true);
  writeAscii(8, 'WAVE');

  // fmt chunk (WAVEFORMATEXTENSIBLE)
  writeAscii(12, 'fmt ');
  view.setUint32(16, fmtChunkSize, true);
  view.setUint16(20, 0xfffe, true); // WAVE_FORMAT_EXTENSIBLE
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  view.setUint16(36, 22, true); // cbSize = 22
  view.setUint16(38, bitsPerSample, true); // wValidBitsPerSample
  view.setUint32(40, 0x003f, true); // dwChannelMask: FL | FR | FC | LFE | BL | BR (5.1)

  // KSDATAFORMAT_SUBTYPE_PCM GUID: 00000001-0000-0010-8000-00aa00389b71
  const pcmGuid = [
    0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00,
    0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
  ];
  for (let i = 0; i < pcmGuid.length; i++) {
    view.setUint8(44 + i, pcmGuid[i]);
  }

  writeAscii(60, 'data');
  view.setUint32(64, dataSize, true);

  let offset = headerSize;
  const fl = channelData[0];
  const fr = channelData[1];
  const c = channelData[2];
  const lfe = channelData[3];
  const sl = channelData[4];
  const sr = channelData[5];

  const isTruncated = channelData[0].length > maxFrames;
  const fadeLen = isTruncated ? Math.min(numFrames, 1024) : 0;

  for (let frame = 0; frame < numFrames; frame++) {
    let fade = 1.0;
    if (isTruncated && frame >= numFrames - fadeLen) {
      const p = (numFrames - 1 - frame) / fadeLen;
      fade = Math.max(0, Math.min(1, p));
    }
    const s0 = Math.max(-1, Math.min(1, (fl[frame] ?? 0) * fade));
    const s1 = Math.max(-1, Math.min(1, (fr[frame] ?? 0) * fade));
    const s2 = Math.max(-1, Math.min(1, (c[frame] ?? 0) * fade));
    const s3 = Math.max(-1, Math.min(1, (lfe[frame] ?? 0) * fade));
    const s4 = Math.max(-1, Math.min(1, (sl[frame] ?? 0) * fade));
    const s5 = Math.max(-1, Math.min(1, (sr[frame] ?? 0) * fade));

    view.setInt16(offset, Math.round(s0 * 32767), true);
    view.setInt16(offset + 2, Math.round(s1 * 32767), true);
    view.setInt16(offset + 4, Math.round(s2 * 32767), true);
    view.setInt16(offset + 6, Math.round(s3 * 32767), true);
    view.setInt16(offset + 8, Math.round(s4 * 32767), true);
    view.setInt16(offset + 10, Math.round(s5 * 32767), true);
    offset += 12;
  }

  return new Uint8Array(buffer);
}

/**
 * Encodes stereo Float32Arrays ([L, R]) into a valid 48 kHz PCM16 RIFF/WAVE Uint8Array.
 */
export function encodeStereoPcmWav(
  leftIn: Float32Array,
  rightIn: Float32Array,
  sampleRate = 48000,
): Uint8Array {
  const numChannels = 2;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const maxFrames = 600 * 48000;
  const numFrames = Math.min(leftIn.length, rightIn.length, maxFrames);
  const dataSize = numFrames * blockAlign;
  const headerSize = 44;
  let buffer: ArrayBuffer;
  try {
    buffer = new ArrayBuffer(headerSize + dataSize);
  } catch (err) {
    throw new Error('Memory allocation limit reached for stereo audio buffer. Please use a shorter track or smaller file size.');
  }
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = headerSize;
  const isTruncatedStereo = leftIn.length > maxFrames;
  const fadeLenStereo = isTruncatedStereo ? Math.min(numFrames, 1024) : 0;

  for (let i = 0; i < numFrames; i++) {
    let fade = 1.0;
    if (isTruncatedStereo && i >= numFrames - fadeLenStereo) {
      const p = (numFrames - 1 - i) / fadeLenStereo;
      fade = Math.max(0, Math.min(1, p));
    }
    const l = Math.max(-1, Math.min(1, (leftIn[i] ?? 0) * fade));
    const r = Math.max(-1, Math.min(1, (rightIn[i] ?? 0) * fade));
    view.setInt16(offset, Math.round(l * 32767), true);
    view.setInt16(offset + 2, Math.round(r * 32767), true);
    offset += 4;
  }

  return new Uint8Array(buffer);
}

export interface ParsedWavHeaderInfo {
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
  audioFormat: number;
  dataOffset: number;
  dataLength: number;
  numFrames: number;
  isFastLittleEndianInt16Stereo: boolean;
}

export function parsePcmWavHeader(
  wavBytes: Uint8Array,
  maxFrames = 600 * 48000,
): ParsedWavHeaderInfo {
  if (wavBytes.byteLength < 44) {
    throw new Error('WAV buffer is too short to be valid.');
  }
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  const tag = (off: number) =>
    String.fromCharCode(
      view.getUint8(off),
      view.getUint8(off + 1),
      view.getUint8(off + 2),
      view.getUint8(off + 3),
    );

  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
    throw new Error('Invalid RIFF/WAVE header.');
  }

  let audioFormat = 1;
  let numChannels = 2;
  let sampleRate = 48000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataLength = 0;

  let pos = 12;
  while (pos + 8 <= wavBytes.byteLength) {
    const chunkId = tag(pos);
    const chunkSize = view.getUint32(pos + 4, true);
    const payloadPos = pos + 8;

    if (chunkId === 'fmt ' && payloadPos + 16 <= wavBytes.byteLength) {
      audioFormat = view.getUint16(payloadPos, true);
      numChannels = view.getUint16(payloadPos + 2, true);
      sampleRate = view.getUint32(payloadPos + 4, true);
      bitsPerSample = view.getUint16(payloadPos + 14, true);
      if (audioFormat === 0xfffe && chunkSize >= 40 && payloadPos + 26 <= wavBytes.byteLength) {
        audioFormat = view.getUint16(payloadPos + 24, true);
      }
    } else if (chunkId === 'data') {
      dataOffset = payloadPos;
      dataLength = Math.min(chunkSize, wavBytes.byteLength - payloadPos);
      break;
    }

    pos = payloadPos + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || numChannels <= 0) {
    throw new Error('WAV data chunk missing or empty.');
  }

  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const blockAlign = numChannels * bytesPerSample;
  const numFrames = dataLength === 0 ? 0 : Math.min(maxFrames, Math.floor(dataLength / blockAlign));
  const isFastLittleEndianInt16Stereo =
    IS_LITTLE_ENDIAN &&
    audioFormat === 1 &&
    bitsPerSample === 16 &&
    numChannels === 2 &&
    ((wavBytes.byteOffset + dataOffset) & 1) === 0;

  return {
    sampleRate,
    numChannels,
    bitsPerSample,
    audioFormat,
    dataOffset,
    dataLength,
    numFrames,
    isFastLittleEndianInt16Stereo,
  };
}

/**
 * Decodes an uncompressed PCM16 / PCM24 / Float32 RIFF WAVE buffer into Float32Array channels
 * by walking RIFF chunks safely (handles LIST/INFO/JUNK chunks written by FFmpeg).
 */
export function decodePcmWavToChannels(
  wavBytes: Uint8Array,
  maxFrames = 600 * 48000,
): {
  sampleRate: number;
  channels: Float32Array[];
} {
  const {
    sampleRate,
    numChannels,
    bitsPerSample,
    audioFormat,
    dataOffset,
    dataLength,
    numFrames,
  } = parsePcmWavHeader(wavBytes, maxFrames);

  if (dataLength === 0 || numFrames === 0) {
    return {
      sampleRate,
      channels: Array.from({ length: numChannels }, () => new Float32Array(0)),
    };
  }

  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const channels = Array.from({ length: numChannels }, () => new Float32Array(numFrames));

  if (
    IS_LITTLE_ENDIAN &&
    audioFormat === 1 &&
    bitsPerSample === 16 &&
    ((wavBytes.byteOffset + dataOffset) & 1) === 0
  ) {
    const pcm16 = new Int16Array(
      wavBytes.buffer,
      wavBytes.byteOffset + dataOffset,
      numFrames * numChannels,
    );
    const inv32768 = 1 / 32768;
    if (numChannels === 2) {
      const ch0 = channels[0];
      const ch1 = channels[1];
      for (let f = 0, idx = 0; f < numFrames; f++, idx += 2) {
        ch0[f] = pcm16[idx] * inv32768;
        ch1[f] = pcm16[idx + 1] * inv32768;
      }
      return { sampleRate, channels };
    }
    if (numChannels === 6) {
      const ch0 = channels[0];
      const ch1 = channels[1];
      const ch2 = channels[2];
      const ch3 = channels[3];
      const ch4 = channels[4];
      const ch5 = channels[5];
      for (let f = 0, idx = 0; f < numFrames; f++, idx += 6) {
        ch0[f] = pcm16[idx] * inv32768;
        ch1[f] = pcm16[idx + 1] * inv32768;
        ch2[f] = pcm16[idx + 2] * inv32768;
        ch3[f] = pcm16[idx + 3] * inv32768;
        ch4[f] = pcm16[idx + 4] * inv32768;
        ch5[f] = pcm16[idx + 5] * inv32768;
      }
      return { sampleRate, channels };
    }
    for (let f = 0, idx = 0; f < numFrames; f++) {
      for (let ch = 0; ch < numChannels; ch++, idx++) {
        channels[ch][f] = pcm16[idx] * inv32768;
      }
    }
    return { sampleRate, channels };
  }

  let offset = dataOffset;
  for (let f = 0; f < numFrames; f++) {
    for (let ch = 0; ch < numChannels; ch++) {
      let sample = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        sample = view.getFloat32(offset, true);
      } else if (bitsPerSample === 16) {
        sample = view.getInt16(offset, true) / 32768;
      } else if (bitsPerSample === 24) {
        const b0 = view.getUint8(offset);
        const b1 = view.getUint8(offset + 1);
        const b2 = view.getInt8(offset + 2);
        sample = ((b2 << 16) | (b1 << 8) | b0) / 8388608;
      } else if (bitsPerSample === 32) {
        sample = view.getInt32(offset, true) / 2147483648;
      }
      channels[ch][f] = Math.max(-1, Math.min(1, sample));
      offset += bytesPerSample;
    }
  }

  return { sampleRate, channels };
}

const SOFT_LIMIT_KNEE = 0.78;
const SOFT_LIMIT_CEIL = 0.94;
const SOFT_LIMIT_HEAD = SOFT_LIMIT_CEIL - SOFT_LIMIT_KNEE; // 0.16 -> C1 continuous (value=0.78, slope=1.0 at knee)

export function softLimit95(x: number): number {
  if (x >= -SOFT_LIMIT_KNEE && x <= SOFT_LIMIT_KNEE) return x;
  if (x > SOFT_LIMIT_KNEE) {
    return SOFT_LIMIT_KNEE + SOFT_LIMIT_HEAD * Math.tanh((x - SOFT_LIMIT_KNEE) / SOFT_LIMIT_HEAD);
  }
  return -SOFT_LIMIT_KNEE - SOFT_LIMIT_HEAD * Math.tanh((-x - SOFT_LIMIT_KNEE) / SOFT_LIMIT_HEAD);
}

function softLimit(x: number): number {
  return softLimit95(x);
}

const IS_LITTLE_ENDIAN =
  new Uint16Array(new Uint8Array([1, 0]).buffer)[0] === 1;

function floatToPcm16(s: number): number {
  if (s <= -1) return -32767;
  if (s >= 1) return 32767;
  return Math.round(s * 32767);
}

function writeSixChannelWavHeader(view: DataView, numFrames: number, sampleRate: number): number {
  const numChannels = 6;
  const bitsPerSample = 16;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const fmtChunkSize = 40;
  const headerSize = 68;

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, headerSize - 8 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, fmtChunkSize, true);
  view.setUint16(20, 0xfffe, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  view.setUint16(36, 22, true);
  view.setUint16(38, bitsPerSample, true);
  view.setUint32(40, 0x003f, true);

  const pcmGuid = [
    0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00,
    0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
  ];
  for (let i = 0; i < pcmGuid.length; i++) {
    view.setUint8(44 + i, pcmGuid[i]);
  }

  writeAscii(60, 'data');
  view.setUint32(64, dataSize, true);
  return headerSize;
}

function writeStereoWavHeader(view: DataView, numFrames: number, sampleRate: number): number {
  const numChannels = 2;
  const bitsPerSample = 16;
  const blockAlign = 4;
  const dataSize = numFrames * blockAlign;
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);
  return 44;
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function createButterworthLpfCoeffs(cutoffHz: number, sampleRate: number): BiquadCoeffs {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const q = Math.SQRT1_2; // 0.70710678
  const alpha = sinW0 / (2 * q);
  const a0 = 1 + alpha;
  const oneMinusCos = 1 - cosW0;
  return {
    b0: (oneMinusCos * 0.5) / a0,
    b1: oneMinusCos / a0,
    b2: (oneMinusCos * 0.5) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

function createButterworthHpfCoeffs(cutoffHz: number, sampleRate: number): BiquadCoeffs {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const q = Math.SQRT1_2; // 0.70710678
  const alpha = sinW0 / (2 * q);
  const a0 = 1 + alpha;
  const onePlusCos = 1 + cosW0;
  return {
    b0: (onePlusCos * 0.5) / a0,
    b1: -onePlusCos / a0,
    b2: (onePlusCos * 0.5) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

class BiquadStage {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  private readonly c: BiquadCoeffs;

  constructor(coeffs: BiquadCoeffs) {
    this.c = coeffs;
  }

  process(x: number): number {
    const y =
      this.c.b0 * x +
      this.c.b1 * this.x1 +
      this.c.b2 * this.x2 -
      this.c.a1 * this.y1 -
      this.c.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

class LR4Stage {
  private readonly s1: BiquadStage;
  private readonly s2: BiquadStage;

  constructor(coeffs: BiquadCoeffs) {
    this.s1 = new BiquadStage(coeffs);
    this.s2 = new BiquadStage(coeffs);
  }

  process(x: number): number {
    return this.s2.process(this.s1.process(x));
  }
}

const POW_072_N = 2048;
const POW_072_MAX = 2.85;
const POW_072_SCALE = POW_072_N / POW_072_MAX;
const POW_072_LUT = (() => {
  const arr = new Float64Array(POW_072_N + 2);
  for (let i = 0; i < arr.length; i++) {
    arr[i] = Math.pow((i * POW_072_MAX) / POW_072_N, 0.72);
  }
  return arr;
})();

const BLOCK_FRAMES = 4096;

// Real-time 512-point STFT constants (4x sqrt-Hann COLA OLA @ 128-sample hop) for frequency-domain
// Primary-Ambient / Wiener Center dereverberation (dry Beat + dry Vocals only, zero pumping).
const STFT_SIZE = 512;
const STFT_HALF = 256;
const STFT_HOP = 128;
const STFT_MASK = STFT_SIZE - 1;

const STFT_SQRT_HANN = (() => {
  const w = new Float64Array(STFT_SIZE);
  for (let i = 0; i < STFT_SIZE; i++) {
    w[i] = Math.sqrt(0.5 * (1 - Math.cos((2 * Math.PI * i) / STFT_SIZE)));
  }
  return w;
})();

const STFT_BIT_REV = (() => {
  const rev = new Uint16Array(STFT_SIZE);
  let j = 0;
  for (let i = 1; i < STFT_SIZE; i++) {
    let bit = STFT_SIZE >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    rev[i] = j;
  }
  return rev;
})();

const STFT_COS = (() => {
  const tbl = new Float64Array(STFT_HALF);
  for (let i = 0; i < STFT_HALF; i++) {
    tbl[i] = Math.cos((2 * Math.PI * i) / STFT_SIZE);
  }
  return tbl;
})();

const STFT_SIN = (() => {
  const tbl = new Float64Array(STFT_HALF);
  for (let i = 0; i < STFT_HALF; i++) {
    tbl[i] = Math.sin((2 * Math.PI * i) / STFT_SIZE);
  }
  return tbl;
})();

function fft512InPlace(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const bitRev = STFT_BIT_REV;
  for (let i = 0; i < STFT_SIZE; i++) {
    const j = bitRev[i];
    if (i < j) {
      const tr = re[i];
      const ti = im[i];
      re[i] = re[j];
      im[i] = im[j];
      re[j] = tr;
      im[j] = ti;
    }
  }

  const cosTbl = STFT_COS;
  const sinTbl = STFT_SIN;
  const sinSign = inverse ? 1 : -1;

  for (let len = 2; len <= STFT_SIZE; len <<= 1) {
    const halfLen = len >> 1;
    const step = STFT_SIZE / len;
    for (let i = 0; i < STFT_SIZE; i += len) {
      let twIdx = 0;
      for (let k = 0; k < halfLen; k++) {
        const wr = cosTbl[twIdx];
        const wi = sinSign * sinTbl[twIdx];
        const idxEven = i + k;
        const idxOdd = idxEven + halfLen;
        const or = re[idxOdd];
        const oi = im[idxOdd];
        const tr = or * wr - oi * wi;
        const ti = or * wi + oi * wr;
        re[idxOdd] = re[idxEven] - tr;
        im[idxOdd] = im[idxEven] - ti;
        re[idxEven] += tr;
        im[idxEven] += ti;
        twIdx += step;
      }
    }
  }

  if (inverse) {
    const invN = 1 / STFT_SIZE;
    for (let i = 0; i < STFT_SIZE; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

function biquadCopy(
  src: Float32Array,
  sOff: number,
  dst: Float64Array,
  count: number,
  b0: number,
  b1: number,
  b2: number,
  a1: number,
  a2: number,
  fs: Float64Array,
  stOff: number,
): void {
  let x1 = fs[stOff];
  let x2 = fs[stOff + 1];
  let y1 = fs[stOff + 2];
  let y2 = fs[stOff + 3];
  for (let i = 0; i < count; i++) {
    const x = src[sOff + i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    dst[i] = y;
  }
  fs[stOff] = x1;
  fs[stOff + 1] = x2;
  fs[stOff + 2] = y1;
  fs[stOff + 3] = y2;
}

function biquadCopy64(
  src: Float64Array,
  dst: Float64Array,
  count: number,
  b0: number,
  b1: number,
  b2: number,
  a1: number,
  a2: number,
  fs: Float64Array,
  stOff: number,
): void {
  let x1 = fs[stOff];
  let x2 = fs[stOff + 1];
  let y1 = fs[stOff + 2];
  let y2 = fs[stOff + 3];
  for (let i = 0; i < count; i++) {
    const x = src[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    dst[i] = y;
  }
  fs[stOff] = x1;
  fs[stOff + 1] = x2;
  fs[stOff + 2] = y1;
  fs[stOff + 3] = y2;
}

function biquadInPlace(
  buf: Float64Array,
  count: number,
  b0: number,
  b1: number,
  b2: number,
  a1: number,
  a2: number,
  fs: Float64Array,
  stOff: number,
): void {
  let x1 = fs[stOff];
  let x2 = fs[stOff + 1];
  let y1 = fs[stOff + 2];
  let y2 = fs[stOff + 3];
  for (let i = 0; i < count; i++) {
    const x = buf[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    buf[i] = y;
  }
  fs[stOff] = x1;
  fs[stOff + 1] = x2;
  fs[stOff + 2] = y1;
  fs[stOff + 3] = y2;
}

/**
 * ITU-R BS.775 stereo fold-down from discrete 5.1 surround channels [FL, FR, C, LFE, SL, SR].
 * Keeps SL mapped to Left and SR mapped to Right cleanly without phase-inverted cross-bleed.
 */
export function downmixSixChannelsToStereo(
  fl: Float32Array,
  fr: Float32Array,
  c: Float32Array,
  lfe: Float32Array,
  sl: Float32Array,
  sr: Float32Array,
  outL: Float32Array,
  outR: Float32Array,
  count: number,
  offset = 0,
): void {
  for (let i = 0; i < count; i++) {
    const idx = offset + i;
    const cScaled = c[idx] * 0.92;
    const lfeScaled = lfe[idx] * 0.22;
    const rawL = (fl[idx] * 0.76 + cScaled + lfeScaled + sl[idx] * 0.80) * 0.56;
    const rawR = (fr[idx] * 0.76 + cScaled + lfeScaled + sr[idx] * 0.80) * 0.56;
    outL[idx] = softLimit95(rawL);
    outR[idx] = softLimit95(rawR);
  }
}

/**
 * True Pro Logic II active spatial matrix upmixing processor for 5.1 channel surround.
 * Channel order: [0: FL, 1: FR, 2: C, 3: LFE, 4: SL, 5: SR]
 *
 * Shared cleanly between both offline export workers and real-time AudioWorklet live audition so
 * channel separation never drifts between web, desktop, mobile APK, and exported 5.1 bitstreams:
 * 1. Phase-Coherent 3-Band LR4 Crossover (175 Hz & 5.5 kHz) + 72 Hz main sub-rumble trim.
 * 2. Frequency-Domain STFT Primary-Ambient Wiener Center Extraction (C):
 *    Extracts ONLY dry centered Beat (72–175 Hz kick/punch) + dry centered Vocals (175 Hz–5.5 kHz)
 *    + dry attack air (>5.5 kHz) per frequency bin without peaking EQ coloration, rejecting stereo
 *    reverb and wide accompaniment without broadband volume pumping.
 * 3. Directional Mid-Cancelled Surround Separation (SL / SR) keeping left instruments in SL and
 *    right instruments in SR without inverted -side swap, metallic allpass, or hollow echoes.
 * 4. Pure 4th-order 115 Hz LR4 LFE low-pass subwoofer isolation.
 */
export class StreamingMatrixUpmix51 {
  private readonly sampleRate: number;
  private profile: UpmixProfile;

  // Target vs smoothed effective channel gains (no ramp latency at initial sample 0)
  private tgtGFL: number;
  private tgtGFR: number;
  private tgtGC: number;
  private tgtGLFE: number;
  private tgtGSL: number;
  private tgtGSR: number;

  private curGFL: number;
  private curGFR: number;
  private curGC: number;
  private curGLFE: number;
  private curGSL: number;
  private curGSR: number;
  private readonly gainSmoothAlpha: number;

  private readonly lfeC: BiquadCoeffs;
  private readonly hpSubC: BiquadCoeffs;
  private readonly hpCenter180C: BiquadCoeffs;
  private readonly lp175C: BiquadCoeffs;
  private readonly hp175C: BiquadCoeffs;
  private readonly lp5500C: BiquadCoeffs;
  private readonly hp5500C: BiquadCoeffs;
  // 29 biquad stages * 4 state variables [x1, x2, y1, y2] = 116 doubles
  private readonly fltState = new Float64Array(116);
  // Shared post-matrix 180 Hz 24 dB/oct (2 cascaded 2nd-order Butterworth stages) HPF state for C & C-Solo
  private cHp1X1 = 0;
  private cHp1X2 = 0;
  private cHp1Y1 = 0;
  private cHp1Y2 = 0;
  private cHp2X1 = 0;
  private cHp2X2 = 0;
  private cHp2Y1 = 0;
  private cHp2Y2 = 0;

  // STFT Primary-Ambient Wiener Center state (512-pt ring-buffer + 128-pt hop = exact phase-aligned delay)
  private readonly stftRingInL = new Float32Array(STFT_SIZE);
  private readonly stftRingInR = new Float32Array(STFT_SIZE);
  private readonly stftOlaC = new Float64Array(STFT_SIZE);
  private readonly stftFftRe = new Float64Array(STFT_SIZE);
  private readonly stftFftIm = new Float64Array(STFT_SIZE);
  private readonly stftOutRe = new Float64Array(STFT_SIZE);
  private readonly stftOutIm = new Float64Array(STFT_SIZE);
  private readonly stftPwrM = new Float64Array(STFT_HALF + 1);
  private readonly stftPwrS = new Float64Array(STFT_HALF + 1);
  private stftRingIdx = 0;
  private stftHopCount = 0;
  private stftReverbBeta = 1.48;

  // Reusable L1-cache-resident sub-block scratch buffers
  private readonly bufDlyL = new Float32Array(BLOCK_FRAMES);
  private readonly bufDlyR = new Float32Array(BLOCK_FRAMES);
  private readonly bufLLow = new Float64Array(BLOCK_FRAMES);
  private readonly bufLAbove = new Float64Array(BLOCK_FRAMES);
  private readonly bufLVocal = new Float64Array(BLOCK_FRAMES);
  private readonly bufLAir = new Float64Array(BLOCK_FRAMES);
  private readonly bufRLow = new Float64Array(BLOCK_FRAMES);
  private readonly bufRAbove = new Float64Array(BLOCK_FRAMES);
  private readonly bufRVocal = new Float64Array(BLOCK_FRAMES);
  private readonly bufRAir = new Float64Array(BLOCK_FRAMES);
  private readonly bufCDryUnity = new Float64Array(BLOCK_FRAMES);
  private readonly bufSoloC = new Float64Array(BLOCK_FRAMES);
  private readonly bufCLow = new Float64Array(BLOCK_FRAMES);
  private readonly bufCAbove = new Float64Array(BLOCK_FRAMES);
  private readonly bufCVocal = new Float64Array(BLOCK_FRAMES);
  private readonly bufCAir = new Float64Array(BLOCK_FRAMES);
  private readonly bufLfe = new Float64Array(BLOCK_FRAMES);
  private readonly scratchInL = new Float32Array(BLOCK_FRAMES);
  private readonly scratchInR = new Float32Array(BLOCK_FRAMES);
  private centerSoloActive = false;
  private curCenterSoloMix = 0;

  private readonly alphaSurHp: number;
  private slHpPrevX = 0;
  private slHpPrevY = 0;
  private srHpPrevX = 0;
  private srHpPrevY = 0;

  private alphaSurLp = 0;
  private slLpY = 0;
  private srLpY = 0;

  private readonly alphaEchoDamp: number;
  private slEchoDampY = 0;
  private srEchoDampY = 0;

  private readonly pwrSmooth: number;
  private readonly pwrAlpha: number;
  private readonly corrAttackAlpha: number;
  private readonly corrReleaseAlpha: number;
  private pwrL = 0;
  private pwrR = 0;
  private pwrCross = 0;
  private vPwrL = 0;
  private vPwrR = 0;
  private vPwrM = 0;
  private vPwrS = 0;
  private smoothedSurrCancel = 0;

  private tapDirectSL = 0;
  private tapDirectSR = 0;
  private readonly tapDiffSL: number;
  private readonly tapDiffSR: number;
  private readonly ringSL: Float32Array;
  private readonly ringLenSL: number;
  private idxSL = 0;

  private readonly ringSR: Float32Array;
  private readonly ringLenSR: number;
  private idxSR = 0;

  private centerAmt = 0.75;
  private centerLowAmt = 0.74;
  private centerAirAmt = 0.56;
  private lowCenterCancel = 0.36;
  private airCenterCancel = 0.44;
  private vocalCancel = 0.96;
  private stereoWidthBoost = 0.14;
  private frontBeatAirGain = 1.0;
  private surroundGain = 0.92;
  private lfeBoost = 0.94;
  private antiPhaseMask = 1.0;
  private airSurrWeight = 0.58;
  private earlyDiffMix = 0.24;
  private surrReverbFb = 0.20;

  constructor(
    gains: Record<ChannelId, number>,
    profile: UpmixProfile,
    sampleRate = 48000,
    centerSolo = false,
  ) {
    this.sampleRate = sampleRate;
    this.profile = profile;

    this.tgtGFL = gains.FL;
    this.tgtGFR = gains.FR;
    this.tgtGC = gains.C;
    this.tgtGLFE = gains.LFE;
    this.tgtGSL = gains.SL;
    this.tgtGSR = gains.SR;

    this.curGFL = gains.FL;
    this.curGFR = gains.FR;
    this.curGC = gains.C;
    this.curGLFE = gains.LFE;
    this.curGSL = gains.SL;
    this.curGSR = gains.SR;

    this.centerSoloActive = this.computeCenterSoloState(gains, centerSolo);
    this.curCenterSoloMix = this.centerSoloActive ? 1 : 0;

    this.gainSmoothAlpha = 1 - Math.exp(-1 / (sampleRate * 0.015));

    this.lfeC = createButterworthLpfCoeffs(115, sampleRate);
    this.hpSubC = createButterworthHpfCoeffs(40, sampleRate);
    this.hpCenter180C = createButterworthHpfCoeffs(180, sampleRate);
    this.lp175C = createButterworthLpfCoeffs(175, sampleRate);
    this.hp175C = createButterworthHpfCoeffs(175, sampleRate);
    this.lp5500C = createButterworthLpfCoeffs(6000, sampleRate);
    this.hp5500C = createButterworthHpfCoeffs(6000, sampleRate);

    const dt = 1 / sampleRate;
    const rcSurHp = 1 / (2 * Math.PI * 300);
    this.alphaSurHp = rcSurHp / (rcSurHp + dt);
    const rcEchoDamp = 1 / (2 * Math.PI * 3200);
    this.alphaEchoDamp = dt / (rcEchoDamp + dt);

    this.pwrSmooth = Math.exp(-1 / (sampleRate * 0.036));
    this.pwrAlpha = 1 - this.pwrSmooth;
    this.corrAttackAlpha = 1 - Math.exp(-1 / (sampleRate * 0.008));
    this.corrReleaseAlpha = 1 - Math.exp(-1 / (sampleRate * 0.080));

    this.tapDiffSL = Math.max(2, Math.round(sampleRate * 0.026));
    this.tapDiffSR = Math.max(2, Math.round(sampleRate * 0.031));
    this.ringSL = new Float32Array(this.tapDiffSL + 1);
    this.ringLenSL = this.ringSL.length;
    this.ringSR = new Float32Array(this.tapDiffSR + 1);
    this.ringLenSR = this.ringSR.length;

    this.applyProfileParams(profile);
  }

  private applyProfileParams(profile: UpmixProfile): void {
    this.profile = profile;
    const dt = 1 / this.sampleRate;
    if (profile === 'direct-discrete') {
      this.centerAmt = 0.84;
      this.centerLowAmt = 0.92;
      this.centerAirAmt = 0.88;
      this.stftReverbBeta = 1.46;
      this.lowCenterCancel = 0.34;
      this.airCenterCancel = 0.30;
      this.vocalCancel = 0.98;
      this.stereoWidthBoost = 0.08;
      this.frontBeatAirGain = 0.96;
      this.surroundGain = 0.92;
      this.lfeBoost = 0.92;
      this.antiPhaseMask = 1.0;
      this.airSurrWeight = 0.68;
      this.earlyDiffMix = 0;
      this.surrReverbFb = 0;
      this.tapDirectSL = Math.max(1, Math.round(this.sampleRate * 0.009));
      this.tapDirectSR = Math.max(1, Math.round(this.sampleRate * 0.012));
      const rcLp = 1 / (2 * Math.PI * 16000);
      this.alphaSurLp = dt / (rcLp + dt);
    } else if (profile === 'ambient-hall') {
      this.centerAmt = 0.74;
      this.centerLowAmt = 0.80;
      this.centerAirAmt = 0.74;
      this.stftReverbBeta = 1.68;
      this.lowCenterCancel = 0.24;
      this.airCenterCancel = 0.22;
      this.vocalCancel = 0.90;
      this.stereoWidthBoost = 0.16;
      this.frontBeatAirGain = 0.92;
      this.surroundGain = 1.12;
      this.lfeBoost = 0.88;
      this.antiPhaseMask = 0.88;
      this.airSurrWeight = 0.76;
      this.earlyDiffMix = 0.42;
      this.surrReverbFb = 0.34;
      this.tapDirectSL = Math.max(1, Math.round(this.sampleRate * 0.013));
      this.tapDirectSR = Math.max(1, Math.round(this.sampleRate * 0.018));
      const rcLp = 1 / (2 * Math.PI * 16000);
      this.alphaSurLp = dt / (rcLp + dt);
    } else {
      // 'cinema-pro'
      this.centerAmt = 0.76;
      this.centerLowAmt = 0.88;
      this.centerAirAmt = 0.82;
      this.stftReverbBeta = 1.56;
      this.lowCenterCancel = 0.34;
      this.airCenterCancel = 0.30;
      this.vocalCancel = 0.96;
      this.stereoWidthBoost = 0.14;
      this.frontBeatAirGain = 0.98;
      this.surroundGain = 1.06;
      this.lfeBoost = 0.92;
      this.antiPhaseMask = 1.0;
      this.airSurrWeight = 0.72;
      this.earlyDiffMix = 0.24;
      this.surrReverbFb = 0.20;
      this.tapDirectSL = Math.max(1, Math.round(this.sampleRate * 0.011));
      this.tapDirectSR = Math.max(1, Math.round(this.sampleRate * 0.015));
      const rcLp = 1 / (2 * Math.PI * 16000);
      this.alphaSurLp = dt / (rcLp + dt);
    }
  }

  private computeCenterSoloState(gains: Record<ChannelId, number>, explicitSolo?: boolean): boolean {
    const strictlyOtherMuted =
      gains.FL <= 0.001 &&
      gains.FR <= 0.001 &&
      gains.LFE <= 0.001 &&
      gains.SL <= 0.001 &&
      gains.SR <= 0.001;
    if (explicitSolo !== undefined) return explicitSolo && gains.C > 0.001 && strictlyOtherMuted;
    return gains.C > 0.001 && strictlyOtherMuted;
  }

  /**
   * Dynamically updates target channel gains and/or upmix profile mid-stream without resetting
   * filter delay state, allowing glitch-free live auditions across Web & App.
   */
  setMixConfig(gains: Record<ChannelId, number>, profile?: UpmixProfile, centerSolo?: boolean): void {
    this.tgtGFL = gains.FL;
    this.tgtGFR = gains.FR;
    this.tgtGC = gains.C;
    this.tgtGLFE = gains.LFE;
    this.tgtGSL = gains.SL;
    this.tgtGSR = gains.SR;
    this.centerSoloActive = this.computeCenterSoloState(gains, centerSolo);
    if (profile && profile !== this.profile) {
      this.applyProfileParams(profile);
    }
  }

  private runStftCenterHop(frameStartIdx: number): void {
    const inL = this.stftRingInL;
    const inR = this.stftRingInR;
    const re = this.stftFftRe;
    const im = this.stftFftIm;
    const outRe = this.stftOutRe;
    const outIm = this.stftOutIm;
    const win = STFT_SQRT_HANN;
    const pwrM = this.stftPwrM;
    const pwrS = this.stftPwrS;
    const beta = this.stftReverbBeta;

    for (let n = 0; n < STFT_SIZE; n++) {
      const rIdx = (frameStartIdx + n) & STFT_MASK;
      const w = win[n];
      re[n] = inL[rIdx] * w;
      im[n] = inR[rIdx] * w;
    }

    fft512InPlace(re, im, false);

    // Apply Wiener coherence on bin 0 so 65-95 Hz kick/beat transients remain punchy;
    // the 62 Hz Butterworth HPF (hpSubC) removes DC and sub-bass cleanly downstream.
    {
      const m0 = (re[0] + im[0]) * 0.5;
      const s0 = (re[0] - im[0]) * 0.5;
      const pM0 = m0 * m0;
      const pS0 = s0 * s0;
      const prevM0 = pwrM[0];
      const prevS0 = pwrS[0];
      const alpha0 = pM0 + pS0 > prevM0 + prevS0 ? 0.24 : 0.15;
      const barM0 = prevM0 + (pM0 - prevM0) * alpha0;
      const barS0 = prevS0 + (pS0 - prevS0) * alpha0;
      pwrM[0] = barM0;
      pwrS[0] = barS0;
      const ex0 = barM0 - Math.max(1.05, beta * 0.70) * barS0;
      const g0 = ex0 > 1e-12 && barM0 > 1e-12 ? Math.min(1, ex0 / barM0) : 0;
      outRe[0] = m0 * g0;
      outIm[0] = 0;
    }

    for (let k = 1; k < STFT_HALF; k++) {
      const nk = STFT_SIZE - k;
      const zr = re[k];
      const zi = im[k];
      const cr = re[nk];
      const ci = im[nk];

      const lr = (zr + cr) * 0.5;
      const li = (zi - ci) * 0.5;
      const rr = (zi + ci) * 0.5;
      const ri = (cr - zr) * 0.5;

      const mRe = (lr + rr) * 0.5;
      const mIm = (li + ri) * 0.5;
      const sRe = (lr - rr) * 0.5;
      const sIm = (li - ri) * 0.5;

      const pMInst = mRe * mRe + mIm * mIm;
      const pSInst = sRe * sRe + sIm * sIm;

      const prevM = pwrM[k];
      const prevS = pwrS[k];
      // Uniform coherence-aware symmetric M/S smoothing (no drum/transient-only bias):
      // sustained centered melodies, chords, keys, vocals, and beats all track steadily without pumping,
      // while uncorrelated stereo reverb stays suppressed.
      const totalInst = pMInst + pSInst;
      const totalPrev = prevM + prevS;
      const isStronglyCoherent = pMInst > 12.0 * (pSInst + prevS * 0.25);
      const alphaBin = isStronglyCoherent ? 0.32 : totalInst > totalPrev ? 0.16 : 0.12;
      const barM = prevM + (pMInst - prevM) * alphaBin;
      const barS = prevS + (pSInst - prevS) * alphaBin;
      pwrM[k] = barM;
      pwrS[k] = barS;

      // Flat beta across melodic mids (281 Hz–5.5 kHz) and high air (5.5–24 kHz) so leads, keys,
      // guitars, vocals, and sparkle stay evenly alive relative to kick/beat transients.
      const binBeta = k <= 2 ? Math.max(1.05, beta * 0.72) : beta * 0.96;
      const excess = barM - binBeta * barS;
      let gDry = 0;
      if (excess > 1e-12 && barM > 1e-12) {
        const wiener = excess / (barM + 1e-12);
        if (wiener >= 0.80) {
          gDry = 1.0;
        } else if (wiener >= 0.56) {
          const u = (wiener - 0.56) / 0.24;
          const base = Math.pow(wiener, 1.25);
          gDry = base + (1.0 - base) * (u * u * (3 - 2 * u));
        } else {
          gDry = Math.pow(wiener, 1.25);
        }
      }

      const cRe = mRe * gDry;
      const cIm = mIm * gDry;
      outRe[k] = cRe;
      outIm[k] = cIm;
      outRe[nk] = cRe;
      outIm[nk] = -cIm;
    }

    // Nyquist bin (k = 256, real inputs)
    {
      const lNyq = re[STFT_HALF];
      const rNyq = im[STFT_HALF];
      const mNyq = (lNyq + rNyq) * 0.5;
      const sNyq = (lNyq - rNyq) * 0.5;
      const pMInst = mNyq * mNyq;
      const pSInst = sNyq * sNyq;
      const prevM = pwrM[STFT_HALF];
      const prevS = pwrS[STFT_HALF];
      const alphaNyq = pMInst + pSInst > prevM + prevS ? 0.22 : 0.15;
      const barM = prevM + (pMInst - prevM) * alphaNyq;
      const barS = prevS + (pSInst - prevS) * alphaNyq;
      pwrM[STFT_HALF] = barM;
      pwrS[STFT_HALF] = barS;
      const excess = barM - beta * barS;
      const gDry = excess > 1e-12 && barM > 1e-12 ? Math.min(1, excess / barM) : 0;
      outRe[STFT_HALF] = mNyq * gDry;
      outIm[STFT_HALF] = 0;
    }

    fft512InPlace(outRe, outIm, true);

    const olaC = this.stftOlaC;
    for (let n = 0; n < STFT_SIZE; n++) {
      const wIdx = (frameStartIdx + n) & STFT_MASK;
      olaC[wIdx] += outRe[n] * (0.5 * win[n]);
    }
  }

  private filterSubBlock(leftIn: Float32Array, rightIn: Float32Array, sOff: number, count: number): void {
    const ringL = this.stftRingInL;
    const ringR = this.stftRingInR;
    const olaC = this.stftOlaC;
    const dlyL = this.bufDlyL;
    const dlyR = this.bufDlyR;
    const cDry = this.bufCDryUnity;
    let rIdx = this.stftRingIdx;
    let hop = this.stftHopCount;

    for (let i = 0; i < count; i++) {
      const inL = leftIn[sOff + i];
      const inR = rightIn[sOff + i];
      dlyL[i] = ringL[rIdx];
      dlyR[i] = ringR[rIdx];
      cDry[i] = olaC[rIdx];
      olaC[rIdx] = 0;
      ringL[rIdx] = inL;
      ringR[rIdx] = inR;
      rIdx = (rIdx + 1) & STFT_MASK;
      if (++hop === STFT_HOP) {
        hop = 0;
        this.runStftCenterHop(rIdx);
      }
    }
    this.stftRingIdx = rIdx;
    this.stftHopCount = hop;

    const fs = this.fltState;
    const lp1 = this.lp175C;
    const hp1 = this.hp175C;
    const lp5 = this.lp5500C;
    const hp5 = this.hp5500C;
    const hpSub = this.hpSubC;
    const lfe = this.lfeC;

    biquadCopy(dlyL, 0, this.bufLLow, count, lp1.b0, lp1.b1, lp1.b2, lp1.a1, lp1.a2, fs, 8);
    biquadInPlace(this.bufLLow, count, lp1.b0, lp1.b1, lp1.b2, lp1.a1, lp1.a2, fs, 12);
    biquadInPlace(this.bufLLow, count, hpSub.b0, hpSub.b1, hpSub.b2, hpSub.a1, hpSub.a2, fs, 72);

    biquadCopy(dlyL, 0, this.bufLAbove, count, hp1.b0, hp1.b1, hp1.b2, hp1.a1, hp1.a2, fs, 16);
    biquadInPlace(this.bufLAbove, count, hp1.b0, hp1.b1, hp1.b2, hp1.a1, hp1.a2, fs, 20);
    biquadCopy64(this.bufLAbove, this.bufLVocal, count, lp5.b0, lp5.b1, lp5.b2, lp5.a1, lp5.a2, fs, 24);
    biquadInPlace(this.bufLVocal, count, lp5.b0, lp5.b1, lp5.b2, lp5.a1, lp5.a2, fs, 28);
    biquadCopy64(this.bufLAbove, this.bufLAir, count, hp5.b0, hp5.b1, hp5.b2, hp5.a1, hp5.a2, fs, 32);
    biquadInPlace(this.bufLAir, count, hp5.b0, hp5.b1, hp5.b2, hp5.a1, hp5.a2, fs, 36);

    biquadCopy(dlyR, 0, this.bufRLow, count, lp1.b0, lp1.b1, lp1.b2, lp1.a1, lp1.a2, fs, 40);
    biquadInPlace(this.bufRLow, count, lp1.b0, lp1.b1, lp1.b2, lp1.a1, lp1.a2, fs, 44);
    biquadInPlace(this.bufRLow, count, hpSub.b0, hpSub.b1, hpSub.b2, hpSub.a1, hpSub.a2, fs, 76);

    biquadCopy(dlyR, 0, this.bufRAbove, count, hp1.b0, hp1.b1, hp1.b2, hp1.a1, hp1.a2, fs, 48);
    biquadInPlace(this.bufRAbove, count, hp1.b0, hp1.b1, hp1.b2, hp1.a1, hp1.a2, fs, 52);
    biquadCopy64(this.bufRAbove, this.bufRVocal, count, lp5.b0, lp5.b1, lp5.b2, lp5.a1, lp5.a2, fs, 56);
    biquadInPlace(this.bufRVocal, count, lp5.b0, lp5.b1, lp5.b2, lp5.a1, lp5.a2, fs, 60);
    biquadCopy64(this.bufRAbove, this.bufRAir, count, hp5.b0, hp5.b1, hp5.b2, hp5.a1, hp5.a2, fs, 64);
    biquadInPlace(this.bufRAir, count, hp5.b0, hp5.b1, hp5.b2, hp5.a1, hp5.a2, fs, 68);

    // Filter STFT dry Center through the exact same LR4 crossover so C matches FL/FR/SL/SR phase identically
    biquadCopy64(cDry, this.bufCLow, count, lp1.b0, lp1.b1, lp1.b2, lp1.a1, lp1.a2, fs, 80);
    biquadInPlace(this.bufCLow, count, lp1.b0, lp1.b1, lp1.b2, lp1.a1, lp1.a2, fs, 84);
    biquadInPlace(this.bufCLow, count, hpSub.b0, hpSub.b1, hpSub.b2, hpSub.a1, hpSub.a2, fs, 88);

    biquadCopy64(cDry, this.bufCAbove, count, hp1.b0, hp1.b1, hp1.b2, hp1.a1, hp1.a2, fs, 92);
    biquadInPlace(this.bufCAbove, count, hp1.b0, hp1.b1, hp1.b2, hp1.a1, hp1.a2, fs, 96);
    biquadCopy64(this.bufCAbove, this.bufCVocal, count, lp5.b0, lp5.b1, lp5.b2, lp5.a1, lp5.a2, fs, 100);
    biquadInPlace(this.bufCVocal, count, lp5.b0, lp5.b1, lp5.b2, lp5.a1, lp5.a2, fs, 104);
    biquadCopy64(this.bufCAbove, this.bufCAir, count, hp5.b0, hp5.b1, hp5.b2, hp5.a1, hp5.a2, fs, 108);
    biquadInPlace(this.bufCAir, count, hp5.b0, hp5.b1, hp5.b2, hp5.a1, hp5.a2, fs, 112);

    // Dry Center Solo sum (0.5 * (L + R)) before the shared post-matrix 180 Hz 24 dB/oct Center HPF;
    // strictly cleared when single-solo Center is inactive (e.g. LFE + C multi-solo)
    const bSoloC = this.bufSoloC;
    if (this.centerSoloActive || this.curCenterSoloMix > 1e-6) {
      for (let i = 0; i < count; i++) {
        bSoloC[i] = (dlyL[i] + dlyR[i]) * 0.5;
      }
    } else {
      bSoloC.fill(0, 0, count);
    }

    const bLfe = this.bufLfe;
    for (let i = 0; i < count; i++) {
      bLfe[i] = (dlyL[i] + dlyR[i]) * 0.5;
    }
    biquadInPlace(bLfe, count, lfe.b0, lfe.b1, lfe.b2, lfe.a1, lfe.a2, fs, 0);
    biquadInPlace(bLfe, count, lfe.b0, lfe.b1, lfe.b2, lfe.a1, lfe.a2, fs, 4);
  }

  private mixSubBlockWav(
    _leftIn: Float32Array,
    _rightIn: Float32Array,
    _sOff: number,
    count: number,
    pcm16: Int16Array | null,
    pcmStartIdx: number,
    fallbackView: DataView | null,
    fallbackByteOffset: number,
    sumSq: Float64Array,
    totalChunkFrames: number,
    chunkFrameBase: number,
    fadeStart: number,
    fadeLen: number,
    applyEndFade: boolean,
  ): void {
    const bDlyL = this.bufDlyL;
    const bDlyR = this.bufDlyR;
    const bLLow = this.bufLLow;
    const bLVoc = this.bufLVocal;
    const bLAir = this.bufLAir;
    const bRLow = this.bufRLow;
    const bRVoc = this.bufRVocal;
    const bRAir = this.bufRAir;
    const bCLow = this.bufCLow;
    const bCVoc = this.bufCVocal;
    const bCAir = this.bufCAir;
    const bSoloC = this.bufSoloC;
    const bLfe = this.bufLfe;

    const ps = this.pwrSmooth;
    const pa = this.pwrAlpha;
    const cAtk = this.corrAttackAlpha;
    const cRel = this.corrReleaseAlpha;
    let pwrL = this.pwrL;
    let pwrR = this.pwrR;
    let pwrCross = this.pwrCross;
    let vPwrL = this.vPwrL;
    let vPwrR = this.vPwrR;
    let vPwrM = this.vPwrM;
    let vPwrS = this.vPwrS;
    let smoothedSurrCancel = this.smoothedSurrCancel;

    const alphaSurHp = this.alphaSurHp;
    const alphaSurLp = this.alphaSurLp;
    const alphaEchoDamp = this.alphaEchoDamp;
    let slHpPrevX = this.slHpPrevX;
    let slHpPrevY = this.slHpPrevY;
    let srHpPrevX = this.srHpPrevX;
    let srHpPrevY = this.srHpPrevY;
    let slLpY = this.slLpY;
    let srLpY = this.srLpY;
    let slEchoDampY = this.slEchoDampY;
    let srEchoDampY = this.srEchoDampY;

    const ringSL = this.ringSL;
    const ringSR = this.ringSR;
    const rLenSL = this.ringLenSL;
    const rLenSR = this.ringLenSR;
    const tapDirectSL = this.tapDirectSL;
    const tapDirectSR = this.tapDirectSR;
    const tapDiffSL = this.tapDiffSL;
    const tapDiffSR = this.tapDiffSR;
    let iSL = this.idxSL;
    let iSR = this.idxSR;

    const centerAmt = this.centerAmt;
    const centerLowAmt = this.centerLowAmt;
    const centerAirAmt = this.centerAirAmt;
    const lowCenterCancel = this.lowCenterCancel;
    const airCenterCancel = this.airCenterCancel;
    const lfeBoost = this.lfeBoost;
    const tgtGFL = this.tgtGFL;
    const tgtGFR = this.tgtGFR;
    const tgtGC = this.tgtGC;
    const tgtGLFE = this.tgtGLFE;
    const tgtGSL = this.tgtGSL;
    const tgtGSR = this.tgtGSR;
    let curGFL = this.curGFL;
    let curGFR = this.curGFR;
    let curGC = this.curGC;
    let curGLFE = this.curGLFE;
    let curGSL = this.curGSL;
    let curGSR = this.curGSR;
    const tgtSoloMix = this.centerSoloActive ? 1 : 0;
    let curSoloMix = this.curCenterSoloMix;
    const gAlpha = this.gainSmoothAlpha;

    const vocalCancel = this.vocalCancel;
    const stereoWidthBoost = this.stereoWidthBoost;
    const frontBeatAirGain = this.frontBeatAirGain;
    const antiPhaseMask = this.antiPhaseMask;
    const surroundBase = this.surroundGain;
    const airSurrWeight = this.airSurrWeight;
    const earlyDiffMix = this.earlyDiffMix;
    const hc = this.hpCenter180C;
    const hcB0 = hc.b0;
    const hcB1 = hc.b1;
    const hcB2 = hc.b2;
    const hcA1 = hc.a1;
    const hcA2 = hc.a2;
    let cHp1X1 = this.cHp1X1;
    let cHp1X2 = this.cHp1X2;
    let cHp1Y1 = this.cHp1Y1;
    let cHp1Y2 = this.cHp1Y2;
    let cHp2X1 = this.cHp2X1;
    let cHp2X2 = this.cHp2X2;
    let cHp2Y1 = this.cHp2Y1;
    let cHp2Y2 = this.cHp2Y2;

    let pcmIdx = pcmStartIdx;
    let byteOffset = fallbackByteOffset;

    for (let k = 0; k < count; k++) {
      const l = bDlyL[k];
      const r = bDlyR[k];

      const lLow = bLLow[k];
      const lVocal = bLVoc[k];
      const lAir = bLAir[k];
      const rLow = bRLow[k];
      const rVocal = bRVoc[k];
      const rAir = bRAir[k];
      const yLfe = bLfe[k];

      const vMid = (lVocal + rVocal) * 0.5;
      const vSide = (lVocal - rVocal) * 0.5;
      const lowSide = (lLow - rLow) * 0.5;
      const airSide = (lAir - rAir) * 0.5;

      pwrL = pwrL * ps + l * l * pa;
      pwrR = pwrR * ps + r * r * pa;
      pwrCross = pwrCross * ps + l * r * pa;

      const totalPwr = pwrL + pwrR + 1e-7;
      const twoCross = 2 * pwrCross;
      const rawCorr = twoCross / totalPwr;
      const corrNorm = rawCorr > 1 ? 1 : rawCorr < -1 ? -1 : rawCorr;
      const pwrM = 0.25 * (pwrL + pwrR + twoCross);
      const pwrS = 0.25 * (pwrL + pwrR - twoCross);

      vPwrL = vPwrL * ps + lVocal * lVocal * pa;
      vPwrR = vPwrR * ps + rVocal * rVocal * pa;
      vPwrM = vPwrM * ps + vMid * vMid * pa;
      vPwrS = vPwrS * ps + vSide * vSide * pa;
      const vTotalPwr = vPwrL + vPwrR + 1e-10;

      const antiCorr = corrNorm < 0 ? (corrNorm < -1 ? 1 : -corrNorm) : 0;
      const rawSurrDom = (pwrS - pwrM) / (pwrM + pwrS + 1e-7);
      const surrDominance = rawSurrDom <= 0 ? 0 : rawSurrDom >= 1 ? 1 : rawSurrDom;
      const domFloor = surrDominance > 0.08 ? surrDominance : 0.08;
      const rawSurrCancel = Math.sqrt(antiCorr * domFloor) * 1.02;
      const targetSurrCancel = rawSurrCancel >= 1 ? 1 : rawSurrCancel;
      smoothedSurrCancel +=
        (targetSurrCancel - smoothedSurrCancel) * (targetSurrCancel > smoothedSurrCancel ? cAtk : cRel);
      const surrCancel = smoothedSurrCancel;

      // STFT frequency-domain dry Center outputs (zero EQ filter, zero reverb, phase-matched to LR4 bands)
      const extractedCenter = bCVoc[k];
      const extractedLowCenter = bCLow[k];
      const extractedAirCenter = bCAir[k];
      // Strict post-process isolation: when LFE is soloed alongside C (FL/FR/SL/SR muted),
      // exclude <175 Hz extractedLowCenter from Center (C) so LFE owns sub/bass exclusively
      // and zero low-band energy bleeds past the 180 Hz HPF skirt into C.
      const lfeMultiSolo =
        (tgtGLFE > 0.001 || curGLFE > 0.001) &&
        tgtGFL <= 0.001 &&
        tgtGFR <= 0.001 &&
        tgtGSL <= 0.001 &&
        tgtGSR <= 0.001;
      const cLowBlend = lfeMultiSolo ? 0 : centerLowAmt;
      const fullRangeCenter =
        extractedCenter + extractedLowCenter * cLowBlend + extractedAirCenter * centerAirAmt;

      const diffLR = vPwrL - vPwrR;
      const absDiffLR = diffLR < 0 ? -diffLR : diffLR;
      const rawOverlap = 1 - absDiffLR / vTotalPwr;
      const stereoOverlap = rawOverlap > 0 ? rawOverlap : 0;
      const sideMusicBoost = vSide * stereoWidthBoost * stereoOverlap * (1 - antiCorr);
      const surrAtten = surrCancel * antiPhaseMask;

      const centerCut = extractedCenter * vocalCancel;
      const lowCenterCut = extractedLowCenter * lowCenterCancel;
      const airCenterCut = extractedAirCenter * airCenterCancel;
      const vSideAtten = vSide * surrAtten;
      const frontVocalL = lVocal - centerCut + sideMusicBoost - vSideAtten;
      const frontVocalR = rVocal - centerCut - sideMusicBoost + vSideAtten;

      const lowSideAtten = lowSide * surrAtten;
      const airSideAtten = airSide * surrAtten;
      const frontBeatAirL =
        (lLow - lowCenterCut - lowSideAtten + (lAir - airCenterCut - airSideAtten)) * frontBeatAirGain;
      const frontBeatAirR =
        (rLow - lowCenterCut + lowSideAtten + (rAir - airCenterCut + airSideAtten)) * frontBeatAirGain;

      const frontL = frontBeatAirL + frontVocalL;
      const frontR = frontBeatAirR + frontVocalR;

      // Static-gain directional surround extraction (zero gate/expander/AGC/side-ratio pumping on SL/SR)
      const lDiffMid = lVocal - extractedCenter;
      const rDiffMid = rVocal - extractedCenter;
      const lDiffAir = (lAir - extractedAirCenter) * airSurrWeight;
      const rDiffAir = (rAir - extractedAirCenter) * airSurrWeight;

      const slRaw = (lDiffMid + lDiffAir) * surroundBase;
      const srRaw = (rDiffMid + rDiffAir) * surroundBase;

      const slHp = alphaSurHp * (slHpPrevY + slRaw - slHpPrevX);
      slHpPrevX = slRaw;
      slHpPrevY = slHp;
      slLpY = slLpY + alphaSurLp * (slHp - slLpY);

      const srHp = alphaSurHp * (srHpPrevY + srRaw - srHpPrevX);
      srHpPrevX = srRaw;
      srHpPrevY = srHp;
      srLpY = srLpY + alphaSurLp * (srHp - srLpY);

      const surrReverbFb = this.surrReverbFb;
      ringSL[iSL] = slLpY + (earlyDiffMix > 0 ? slEchoDampY * surrReverbFb : 0);
      let tDirL = iSL - tapDirectSL;
      if (tDirL < 0) tDirL += rLenSL;
      let surroundOutSL = ringSL[tDirL];
      if (earlyDiffMix > 0) {
        let tDiffL = iSL - tapDiffSL;
        if (tDiffL < 0) tDiffL += rLenSL;
        slEchoDampY = slEchoDampY + alphaEchoDamp * (ringSL[tDiffL] - slEchoDampY);
        surroundOutSL = surroundOutSL + slEchoDampY * earlyDiffMix;
      }
      if (++iSL >= rLenSL) iSL = 0;

      ringSR[iSR] = srLpY + (earlyDiffMix > 0 ? srEchoDampY * surrReverbFb : 0);
      let tDirR = iSR - tapDirectSR;
      if (tDirR < 0) tDirR += rLenSR;
      let surroundOutSR = ringSR[tDirR];
      if (earlyDiffMix > 0) {
        let tDiffR = iSR - tapDiffSR;
        if (tDiffR < 0) tDiffR += rLenSR;
        srEchoDampY = srEchoDampY + alphaEchoDamp * (ringSR[tDiffR] - srEchoDampY);
        surroundOutSR = surroundOutSR + srEchoDampY * earlyDiffMix;
      }
      if (++iSR >= rLenSR) iSR = 0;

      curGFL += (tgtGFL - curGFL) * gAlpha;
      curGFR += (tgtGFR - curGFR) * gAlpha;
      curGC += (tgtGC - curGC) * gAlpha;
      curGLFE += (tgtGLFE - curGLFE) * gAlpha;
      curGSL += (tgtGSL - curGSL) * gAlpha;
      curGSR += (tgtGSR - curGSR) * gAlpha;
      curSoloMix += (tgtSoloMix - curSoloMix) * gAlpha;

      const matrixCenterSig = fullRangeCenter * centerAmt;
      // During LFE+C multi-solo: route full-band >175 Hz dry mid (zero <175 Hz low band, zero STFT dulling)
      // directly into the shared 180 Hz 24 dB/oct Butterworth HPF so C retains full single-solo clarity & level.
      const lfeMultiSoloDryCenter = (lVocal + rVocal + (lAir + rAir)) * 0.5 * 0.90;
      // Leak guard: never let pre-matrix 0.5*(L+R) soloCenterSig bleed into centerPreHpf during LFE+C multi-solo transition
      if (lfeMultiSolo) curSoloMix = 0;
      const soloCenterSig = lfeMultiSolo ? 0 : bSoloC[k] * 0.90;
      const centerPreHpf =
        lfeMultiSolo && tgtGC > 0.001
          ? lfeMultiSoloDryCenter
          : matrixCenterSig * (1 - curSoloMix) + soloCenterSig * curSoloMix;
      // Shared 180 Hz 24 dB/oct (2 cascaded 2nd-order Butterworth) HPF on BOTH C and C-Solo
      const cY1 = hcB0 * centerPreHpf + hcB1 * cHp1X1 + hcB2 * cHp1X2 - hcA1 * cHp1Y1 - hcA2 * cHp1Y2;
      cHp1X2 = cHp1X1;
      cHp1X1 = centerPreHpf;
      cHp1Y2 = cHp1Y1;
      cHp1Y1 = cY1;
      const centerOutSig = hcB0 * cY1 + hcB1 * cHp2X1 + hcB2 * cHp2X2 - hcA1 * cHp2Y1 - hcA2 * cHp2Y2;
      cHp2X2 = cHp2X1;
      cHp2X1 = cY1;
      cHp2Y2 = cHp2Y1;
      cHp2Y1 = centerOutSig;

      const o0 = frontL * curGFL;
      const o1 = frontR * curGFR;
      const o2 = tgtGC <= 0.001 && curGC <= 1e-6 ? 0 : centerOutSig * curGC;
      const o3 = tgtGLFE <= 0.001 && curGLFE <= 1e-6 ? 0 : yLfe * (lfeBoost * curGLFE);
      const o4 = surroundOutSL * curGSL;
      const o5 = surroundOutSR * curGSR;

      let fade = 1.0;
      const fGlobal = chunkFrameBase + k;
      if (applyEndFade && fGlobal >= fadeStart) {
        const p = (totalChunkFrames - 1 - fGlobal) / fadeLen;
        fade = p <= 0 ? 0 : p >= 1 ? 1 : p;
      }

      const s0 = softLimit95(o0) * fade;
      const s1 = softLimit95(o1) * fade;
      const s2 = softLimit95(o2) * fade;
      const s3 = softLimit95(o3) * fade;
      const s4 = softLimit95(o4) * fade;
      const s5 = softLimit95(o5) * fade;

      if ((fGlobal & 63) === 0) {
        sumSq[0] += s0 * s0;
        sumSq[1] += s1 * s1;
        sumSq[2] += s2 * s2;
        sumSq[3] += s3 * s3;
        sumSq[4] += s4 * s4;
        sumSq[5] += s5 * s5;
      }

      if (pcm16) {
        pcm16[pcmIdx] = s0 <= -1 ? -32767 : s0 >= 1 ? 32767 : Math.round(s0 * 32767);
        pcm16[pcmIdx + 1] = s1 <= -1 ? -32767 : s1 >= 1 ? 32767 : Math.round(s1 * 32767);
        pcm16[pcmIdx + 2] = s2 <= -1 ? -32767 : s2 >= 1 ? 32767 : Math.round(s2 * 32767);
        pcm16[pcmIdx + 3] = s3 <= -1 ? -32767 : s3 >= 1 ? 32767 : Math.round(s3 * 32767);
        pcm16[pcmIdx + 4] = s4 <= -1 ? -32767 : s4 >= 1 ? 32767 : Math.round(s4 * 32767);
        pcm16[pcmIdx + 5] = s5 <= -1 ? -32767 : s5 >= 1 ? 32767 : Math.round(s5 * 32767);
        pcmIdx += 6;
      } else if (fallbackView) {
        fallbackView.setInt16(byteOffset, floatToPcm16(s0), true);
        fallbackView.setInt16(byteOffset + 2, floatToPcm16(s1), true);
        fallbackView.setInt16(byteOffset + 4, floatToPcm16(s2), true);
        fallbackView.setInt16(byteOffset + 6, floatToPcm16(s3), true);
        fallbackView.setInt16(byteOffset + 8, floatToPcm16(s4), true);
        fallbackView.setInt16(byteOffset + 10, floatToPcm16(s5), true);
        byteOffset += 12;
      }
    }

    this.curGFL = curGFL;
    this.curGFR = curGFR;
    this.curGC = curGC;
    this.curGLFE = curGLFE;
    this.curGSL = curGSL;
    this.curGSR = curGSR;
    this.curCenterSoloMix = curSoloMix;
    this.cHp1X1 = cHp1X1;
    this.cHp1X2 = cHp1X2;
    this.cHp1Y1 = cHp1Y1;
    this.cHp1Y2 = cHp1Y2;
    this.cHp2X1 = cHp2X1;
    this.cHp2X2 = cHp2X2;
    this.cHp2Y1 = cHp2Y1;
    this.cHp2Y2 = cHp2Y2;

    this.pwrL = pwrL;
    this.pwrR = pwrR;
    this.pwrCross = pwrCross;
    this.vPwrL = vPwrL;
    this.vPwrR = vPwrR;
    this.vPwrM = vPwrM;
    this.vPwrS = vPwrS;
    this.smoothedSurrCancel = smoothedSurrCancel;

    this.slHpPrevX = slHpPrevX;
    this.slHpPrevY = slHpPrevY;
    this.srHpPrevX = srHpPrevX;
    this.srHpPrevY = srHpPrevY;
    this.slLpY = slLpY;
    this.srLpY = srLpY;
    this.slEchoDampY = slEchoDampY;
    this.srEchoDampY = srEchoDampY;

    this.idxSL = iSL;
    this.idxSR = iSR;
  }

  private mixSubBlockFloat(
    _leftIn: Float32Array,
    _rightIn: Float32Array,
    sOff: number,
    count: number,
    flOut: Float32Array,
    frOut: Float32Array,
    cOut: Float32Array,
    lfeOut: Float32Array,
    slOut: Float32Array,
    srOut: Float32Array,
    writeOffset = sOff,
  ): void {
    const bDlyL = this.bufDlyL;
    const bDlyR = this.bufDlyR;
    const bLLow = this.bufLLow;
    const bLVoc = this.bufLVocal;
    const bLAir = this.bufLAir;
    const bRLow = this.bufRLow;
    const bRVoc = this.bufRVocal;
    const bRAir = this.bufRAir;
    const bCLow = this.bufCLow;
    const bCVoc = this.bufCVocal;
    const bCAir = this.bufCAir;
    const bSoloC = this.bufSoloC;
    const bLfe = this.bufLfe;

    const ps = this.pwrSmooth;
    const pa = this.pwrAlpha;
    const cAtk = this.corrAttackAlpha;
    const cRel = this.corrReleaseAlpha;
    let pwrL = this.pwrL;
    let pwrR = this.pwrR;
    let pwrCross = this.pwrCross;
    let vPwrL = this.vPwrL;
    let vPwrR = this.vPwrR;
    let vPwrM = this.vPwrM;
    let vPwrS = this.vPwrS;
    let smoothedSurrCancel = this.smoothedSurrCancel;

    const alphaSurHp = this.alphaSurHp;
    const alphaSurLp = this.alphaSurLp;
    const alphaEchoDamp = this.alphaEchoDamp;
    let slHpPrevX = this.slHpPrevX;
    let slHpPrevY = this.slHpPrevY;
    let srHpPrevX = this.srHpPrevX;
    let srHpPrevY = this.srHpPrevY;
    let slLpY = this.slLpY;
    let srLpY = this.srLpY;
    let slEchoDampY = this.slEchoDampY;
    let srEchoDampY = this.srEchoDampY;

    const ringSL = this.ringSL;
    const ringSR = this.ringSR;
    const rLenSL = this.ringLenSL;
    const rLenSR = this.ringLenSR;
    const tapDirectSL = this.tapDirectSL;
    const tapDirectSR = this.tapDirectSR;
    const tapDiffSL = this.tapDiffSL;
    const tapDiffSR = this.tapDiffSR;
    let iSL = this.idxSL;
    let iSR = this.idxSR;

    const centerAmt = this.centerAmt;
    const centerLowAmt = this.centerLowAmt;
    const centerAirAmt = this.centerAirAmt;
    const lowCenterCancel = this.lowCenterCancel;
    const airCenterCancel = this.airCenterCancel;
    const lfeBoost = this.lfeBoost;
    const tgtGFL = this.tgtGFL;
    const tgtGFR = this.tgtGFR;
    const tgtGC = this.tgtGC;
    const tgtGLFE = this.tgtGLFE;
    const tgtGSL = this.tgtGSL;
    const tgtGSR = this.tgtGSR;
    let curGFL = this.curGFL;
    let curGFR = this.curGFR;
    let curGC = this.curGC;
    let curGLFE = this.curGLFE;
    let curGSL = this.curGSL;
    let curGSR = this.curGSR;
    const tgtSoloMix = this.centerSoloActive ? 1 : 0;
    let curSoloMix = this.curCenterSoloMix;
    const gAlpha = this.gainSmoothAlpha;

    const vocalCancel = this.vocalCancel;
    const stereoWidthBoost = this.stereoWidthBoost;
    const frontBeatAirGain = this.frontBeatAirGain;
    const antiPhaseMask = this.antiPhaseMask;
    const surroundBase = this.surroundGain;
    const airSurrWeight = this.airSurrWeight;
    const earlyDiffMix = this.earlyDiffMix;
    const hc = this.hpCenter180C;
    const hcB0 = hc.b0;
    const hcB1 = hc.b1;
    const hcB2 = hc.b2;
    const hcA1 = hc.a1;
    const hcA2 = hc.a2;
    let cHp1X1 = this.cHp1X1;
    let cHp1X2 = this.cHp1X2;
    let cHp1Y1 = this.cHp1Y1;
    let cHp1Y2 = this.cHp1Y2;
    let cHp2X1 = this.cHp2X1;
    let cHp2X2 = this.cHp2X2;
    let cHp2Y1 = this.cHp2Y1;
    let cHp2Y2 = this.cHp2Y2;

    for (let k = 0; k < count; k++) {
      const l = bDlyL[k];
      const r = bDlyR[k];

      const lLow = bLLow[k];
      const lVocal = bLVoc[k];
      const lAir = bLAir[k];
      const rLow = bRLow[k];
      const rVocal = bRVoc[k];
      const rAir = bRAir[k];
      const yLfe = bLfe[k];

      const vMid = (lVocal + rVocal) * 0.5;
      const vSide = (lVocal - rVocal) * 0.5;
      const lowSide = (lLow - rLow) * 0.5;
      const airSide = (lAir - rAir) * 0.5;

      pwrL = pwrL * ps + l * l * pa;
      pwrR = pwrR * ps + r * r * pa;
      pwrCross = pwrCross * ps + l * r * pa;

      const totalPwr = pwrL + pwrR + 1e-7;
      const twoCross = 2 * pwrCross;
      const rawCorr = twoCross / totalPwr;
      const corrNorm = rawCorr > 1 ? 1 : rawCorr < -1 ? -1 : rawCorr;
      const pwrM = 0.25 * (pwrL + pwrR + twoCross);
      const pwrS = 0.25 * (pwrL + pwrR - twoCross);

      vPwrL = vPwrL * ps + lVocal * lVocal * pa;
      vPwrR = vPwrR * ps + rVocal * rVocal * pa;
      vPwrM = vPwrM * ps + vMid * vMid * pa;
      vPwrS = vPwrS * ps + vSide * vSide * pa;
      const vTotalPwr = vPwrL + vPwrR + 1e-10;

      const antiCorr = corrNorm < 0 ? (corrNorm < -1 ? 1 : -corrNorm) : 0;
      const rawSurrDom = (pwrS - pwrM) / (pwrM + pwrS + 1e-7);
      const surrDominance = rawSurrDom <= 0 ? 0 : rawSurrDom >= 1 ? 1 : rawSurrDom;
      const domFloor = surrDominance > 0.08 ? surrDominance : 0.08;
      const rawSurrCancel = Math.sqrt(antiCorr * domFloor) * 1.02;
      const targetSurrCancel = rawSurrCancel >= 1 ? 1 : rawSurrCancel;
      smoothedSurrCancel +=
        (targetSurrCancel - smoothedSurrCancel) * (targetSurrCancel > smoothedSurrCancel ? cAtk : cRel);
      const surrCancel = smoothedSurrCancel;

      const extractedCenter = bCVoc[k];
      const extractedLowCenter = bCLow[k];
      const extractedAirCenter = bCAir[k];
      // Strict post-process isolation: when LFE is soloed alongside C (FL/FR/SL/SR muted),
      // exclude <175 Hz low-band from Center (C) so zero bass bleeds past the 180 Hz HPF skirt into C.
      const lfeMultiSolo =
        (tgtGLFE > 0.001 || curGLFE > 0.001) &&
        tgtGFL <= 0.001 &&
        tgtGFR <= 0.001 &&
        tgtGSL <= 0.001 &&
        tgtGSR <= 0.001;
      const cLowBlend = lfeMultiSolo ? 0 : centerLowAmt;
      const fullRangeCenter =
        extractedCenter + extractedLowCenter * cLowBlend + extractedAirCenter * centerAirAmt;

      const diffLR = vPwrL - vPwrR;
      const absDiffLR = diffLR < 0 ? -diffLR : diffLR;
      const rawOverlap = 1 - absDiffLR / vTotalPwr;
      const stereoOverlap = rawOverlap > 0 ? rawOverlap : 0;
      const sideMusicBoost = vSide * stereoWidthBoost * stereoOverlap * (1 - antiCorr);
      const surrAtten = surrCancel * antiPhaseMask;

      const centerCut = extractedCenter * vocalCancel;
      const lowCenterCut = extractedLowCenter * lowCenterCancel;
      const airCenterCut = extractedAirCenter * airCenterCancel;
      const vSideAtten = vSide * surrAtten;
      const frontVocalL = lVocal - centerCut + sideMusicBoost - vSideAtten;
      const frontVocalR = rVocal - centerCut - sideMusicBoost + vSideAtten;

      const lowSideAtten = lowSide * surrAtten;
      const airSideAtten = airSide * surrAtten;
      const frontBeatAirL =
        (lLow - lowCenterCut - lowSideAtten + (lAir - airCenterCut - airSideAtten)) * frontBeatAirGain;
      const frontBeatAirR =
        (rLow - lowCenterCut + lowSideAtten + (rAir - airCenterCut + airSideAtten)) * frontBeatAirGain;

      const frontL = frontBeatAirL + frontVocalL;
      const frontR = frontBeatAirR + frontVocalR;

      // Static-gain directional surround extraction (zero gate/expander/AGC/side-ratio pumping on SL/SR)
      const lDiffMid = lVocal - extractedCenter;
      const rDiffMid = rVocal - extractedCenter;
      const lDiffAir = (lAir - extractedAirCenter) * airSurrWeight;
      const rDiffAir = (rAir - extractedAirCenter) * airSurrWeight;

      const slRaw = (lDiffMid + lDiffAir) * surroundBase;
      const srRaw = (rDiffMid + rDiffAir) * surroundBase;

      const slHp = alphaSurHp * (slHpPrevY + slRaw - slHpPrevX);
      slHpPrevX = slRaw;
      slHpPrevY = slHp;
      slLpY = slLpY + alphaSurLp * (slHp - slLpY);

      const srHp = alphaSurHp * (srHpPrevY + srRaw - srHpPrevX);
      srHpPrevX = srRaw;
      srHpPrevY = srHp;
      srLpY = srLpY + alphaSurLp * (srHp - srLpY);

      const surrReverbFb = this.surrReverbFb;
      ringSL[iSL] = slLpY + (earlyDiffMix > 0 ? slEchoDampY * surrReverbFb : 0);
      let tDirL = iSL - tapDirectSL;
      if (tDirL < 0) tDirL += rLenSL;
      let surroundOutSL = ringSL[tDirL];
      if (earlyDiffMix > 0) {
        let tDiffL = iSL - tapDiffSL;
        if (tDiffL < 0) tDiffL += rLenSL;
        slEchoDampY = slEchoDampY + alphaEchoDamp * (ringSL[tDiffL] - slEchoDampY);
        surroundOutSL = surroundOutSL + slEchoDampY * earlyDiffMix;
      }
      if (++iSL >= rLenSL) iSL = 0;

      ringSR[iSR] = srLpY + (earlyDiffMix > 0 ? srEchoDampY * surrReverbFb : 0);
      let tDirR = iSR - tapDirectSR;
      if (tDirR < 0) tDirR += rLenSR;
      let surroundOutSR = ringSR[tDirR];
      if (earlyDiffMix > 0) {
        let tDiffR = iSR - tapDiffSR;
        if (tDiffR < 0) tDiffR += rLenSR;
        srEchoDampY = srEchoDampY + alphaEchoDamp * (ringSR[tDiffR] - srEchoDampY);
        surroundOutSR = surroundOutSR + srEchoDampY * earlyDiffMix;
      }
      if (++iSR >= rLenSR) iSR = 0;

      curGFL += (tgtGFL - curGFL) * gAlpha;
      curGFR += (tgtGFR - curGFR) * gAlpha;
      curGC += (tgtGC - curGC) * gAlpha;
      curGLFE += (tgtGLFE - curGLFE) * gAlpha;
      curGSL += (tgtGSL - curGSL) * gAlpha;
      curGSR += (tgtGSR - curGSR) * gAlpha;
      curSoloMix += (tgtSoloMix - curSoloMix) * gAlpha;

      const matrixCenterSig = fullRangeCenter * centerAmt;
      // During LFE+C multi-solo: route full-band >175 Hz dry mid (zero <175 Hz low band, zero STFT dulling)
      // directly into the shared 180 Hz 24 dB/oct Butterworth HPF so C retains full single-solo clarity & level.
      const lfeMultiSoloDryCenter = (lVocal + rVocal + (lAir + rAir)) * 0.5 * 0.90;
      // Leak guard: never let pre-matrix 0.5*(L+R) soloCenterSig bleed into centerPreHpf during LFE+C multi-solo transition
      if (lfeMultiSolo) curSoloMix = 0;
      const soloCenterSig = lfeMultiSolo ? 0 : bSoloC[k] * 0.90;
      const centerPreHpf =
        lfeMultiSolo && tgtGC > 0.001
          ? lfeMultiSoloDryCenter
          : matrixCenterSig * (1 - curSoloMix) + soloCenterSig * curSoloMix;
      // Shared 180 Hz 24 dB/oct (2 cascaded 2nd-order Butterworth) HPF on BOTH C and C-Solo
      const cY1 = hcB0 * centerPreHpf + hcB1 * cHp1X1 + hcB2 * cHp1X2 - hcA1 * cHp1Y1 - hcA2 * cHp1Y2;
      cHp1X2 = cHp1X1;
      cHp1X1 = centerPreHpf;
      cHp1Y2 = cHp1Y1;
      cHp1Y1 = cY1;
      const centerOutSig = hcB0 * cY1 + hcB1 * cHp2X1 + hcB2 * cHp2X2 - hcA1 * cHp2Y1 - hcA2 * cHp2Y2;
      cHp2X2 = cHp2X1;
      cHp2X1 = cY1;
      cHp2Y2 = cHp2Y1;
      cHp2Y1 = centerOutSig;

      const o0 = frontL * curGFL;
      const o1 = frontR * curGFR;
      const o2 = tgtGC <= 0.001 && curGC <= 1e-6 ? 0 : centerOutSig * curGC;
      const o3 = tgtGLFE <= 0.001 && curGLFE <= 1e-6 ? 0 : yLfe * (lfeBoost * curGLFE);
      const o4 = surroundOutSL * curGSL;
      const o5 = surroundOutSR * curGSR;

      const outIdx = writeOffset + k;
      flOut[outIdx] = softLimit95(o0);
      frOut[outIdx] = softLimit95(o1);
      cOut[outIdx] = softLimit95(o2);
      lfeOut[outIdx] = softLimit95(o3);
      slOut[outIdx] = softLimit95(o4);
      srOut[outIdx] = softLimit95(o5);
    }

    this.curGFL = curGFL;
    this.curGFR = curGFR;
    this.curGC = curGC;
    this.curGLFE = curGLFE;
    this.curGSL = curGSL;
    this.curGSR = curGSR;
    this.curCenterSoloMix = curSoloMix;
    this.cHp1X1 = cHp1X1;
    this.cHp1X2 = cHp1X2;
    this.cHp1Y1 = cHp1Y1;
    this.cHp1Y2 = cHp1Y2;
    this.cHp2X1 = cHp2X1;
    this.cHp2X2 = cHp2X2;
    this.cHp2Y1 = cHp2Y1;
    this.cHp2Y2 = cHp2Y2;

    this.pwrL = pwrL;
    this.pwrR = pwrR;
    this.pwrCross = pwrCross;
    this.vPwrL = vPwrL;
    this.vPwrR = vPwrR;
    this.vPwrM = vPwrM;
    this.vPwrS = vPwrS;
    this.smoothedSurrCancel = smoothedSurrCancel;

    this.slHpPrevX = slHpPrevX;
    this.slHpPrevY = slHpPrevY;
    this.srHpPrevX = srHpPrevX;
    this.srHpPrevY = srHpPrevY;
    this.slLpY = slLpY;
    this.srLpY = srLpY;
    this.slEchoDampY = slEchoDampY;
    this.srEchoDampY = srEchoDampY;

    this.idxSL = iSL;
    this.idxSR = iSR;
  }

  /**
   * Real-time AudioWorklet entry point: renders stereo input into 6 discrete 5.1 output buffers
   * AND ITU-R BS.775 stereo downmix buffers cleanly in one pass with zero allocations.
   */
  processStereoBlockToSixAndDownmix(
    leftIn: Float32Array,
    rightIn: Float32Array,
    flOut: Float32Array,
    frOut: Float32Array,
    cOut: Float32Array,
    lfeOut: Float32Array,
    slOut: Float32Array,
    srOut: Float32Array,
    stereoOutL: Float32Array,
    stereoOutR: Float32Array,
    frameCount = leftIn.length,
  ): void {
    const n = Math.min(frameCount, leftIn.length, rightIn.length, flOut.length);
    for (let pos = 0; pos < n; pos += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, n - pos);
      cOut.fill(0, pos, pos + count);
      lfeOut.fill(0, pos, pos + count);
      this.filterSubBlock(leftIn, rightIn, pos, count);
      this.mixSubBlockFloat(leftIn, rightIn, pos, count, flOut, frOut, cOut, lfeOut, slOut, srOut, pos);
      downmixSixChannelsToStereo(flOut, frOut, cOut, lfeOut, slOut, srOut, stereoOutL, stereoOutR, count, pos);
    }
  }

  processToFloatArrays(
    leftIn: Float32Array,
    rightIn: Float32Array,
    start: number,
    end: number,
    fl: Float32Array,
    fr: Float32Array,
    c: Float32Array,
    lfe: Float32Array,
    sl: Float32Array,
    sr: Float32Array,
  ): void {
    for (let pos = start; pos < end; pos += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, end - pos);
      c.fill(0, pos, pos + count);
      lfe.fill(0, pos, pos + count);
      this.filterSubBlock(leftIn, rightIn, pos, count);
      this.mixSubBlockFloat(leftIn, rightIn, pos, count, fl, fr, c, lfe, sl, sr, pos);
    }
  }

  processRangeToWavBytes(
    leftIn: Float32Array,
    rightIn: Float32Array,
    startFrame: number,
    frameCount: number,
    sampleRate: number,
    sumSq: Float64Array,
    applyEndFade: boolean,
  ): Uint8Array {
    const headerSize = 68;
    const dataSize = frameCount * 12;
    const buffer = new ArrayBuffer(headerSize + dataSize);
    const view = new DataView(buffer);
    const offset = writeSixChannelWavHeader(view, frameCount, sampleRate);
    const pcm16 = IS_LITTLE_ENDIAN
      ? new Int16Array(buffer, headerSize, frameCount * 6)
      : null;

    const fadeLen = applyEndFade ? Math.min(frameCount, 1024) : 0;
    const fadeStart = frameCount - fadeLen;

    for (let f = 0; f < frameCount; f += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, frameCount - f);
      this.filterSubBlock(leftIn, rightIn, startFrame + f, count);
      this.mixSubBlockWav(
        leftIn,
        rightIn,
        startFrame + f,
        count,
        pcm16,
        f * 6,
        pcm16 ? null : view,
        offset + f * 12,
        sumSq,
        frameCount,
        f,
        fadeStart,
        fadeLen,
        applyEndFade,
      );
    }

    return new Uint8Array(buffer);
  }

  /**
   * Streams interleaved Int16 stereo PCM directly in 4096-frame L1 scratch blocks into a 6-channel
   * WAVEFORMATEXTENSIBLE WAV without allocating huge intermediate Float32Array(N) buffers.
   */
  processInterleavedInt16StereoToWavBytes(
    pcm16In: Int16Array,
    startFrame: number,
    pcmFrameCount: number,
    sampleRate: number,
    sumSq: Float64Array,
    applyEndFade: boolean,
    carryLeft?: Float32Array | null,
    carryRight?: Float32Array | null,
  ): Uint8Array {
    const carryCount =
      carryLeft && carryRight ? Math.min(carryLeft.length, carryRight.length) : 0;
    const totalFrames = carryCount + pcmFrameCount;
    const headerSize = 68;
    const dataSize = totalFrames * 12;
    const buffer = new ArrayBuffer(headerSize + dataSize);
    const view = new DataView(buffer);
    const offset = writeSixChannelWavHeader(view, totalFrames, sampleRate);
    const outPcm16 = IS_LITTLE_ENDIAN
      ? new Int16Array(buffer, headerSize, totalFrames * 6)
      : null;

    const fadeLen = applyEndFade ? Math.min(totalFrames, 1024) : 0;
    const fadeStart = totalFrames - fadeLen;
    let outFramePos = 0;

    if (carryCount > 0 && carryLeft && carryRight) {
      for (let f = 0; f < carryCount; f += BLOCK_FRAMES) {
        const count = Math.min(BLOCK_FRAMES, carryCount - f);
        this.filterSubBlock(carryLeft, carryRight, f, count);
        this.mixSubBlockWav(
          carryLeft,
          carryRight,
          f,
          count,
          outPcm16,
          outFramePos * 6,
          outPcm16 ? null : view,
          offset + outFramePos * 12,
          sumSq,
          totalFrames,
          outFramePos,
          fadeStart,
          fadeLen,
          applyEndFade,
        );
        outFramePos += count;
      }
    }

    const scL = this.scratchInL;
    const scR = this.scratchInR;
    const inv32768 = 1 / 32768;

    for (let f = 0; f < pcmFrameCount; f += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, pcmFrameCount - f);
      let idx = (startFrame + f) * 2;
      for (let k = 0; k < count; k++, idx += 2) {
        scL[k] = pcm16In[idx] * inv32768;
        scR[k] = pcm16In[idx + 1] * inv32768;
      }
      this.filterSubBlock(scL, scR, 0, count);
      this.mixSubBlockWav(
        scL,
        scR,
        0,
        count,
        outPcm16,
        outFramePos * 6,
        outPcm16 ? null : view,
        offset + outFramePos * 12,
        sumSq,
        totalFrames,
        outFramePos,
        fadeStart,
        fadeLen,
        applyEndFade,
      );
      outFramePos += count;
    }

    return new Uint8Array(buffer);
  }
}

export function matrixUpmixStereoToSixChannels(
  leftIn: Float32Array,
  rightIn: Float32Array,
  gains: Record<ChannelId, number>,
  profile: UpmixProfile,
  sampleRate = 48000,
): Float32Array[] {
  const length = Math.min(leftIn.length, rightIn.length);
  const fl = new Float32Array(length);
  const fr = new Float32Array(length);
  const c = new Float32Array(length);
  const lfe = new Float32Array(length);
  const sl = new Float32Array(length);
  const sr = new Float32Array(length);

  if (length === 0) {
    return [fl, fr, c, lfe, sl, sr];
  }

  const processor = new StreamingMatrixUpmix51(gains, profile, sampleRate);
  const chunkSize = 48000 * 10;
  for (let chunkStart = 0; chunkStart < length; chunkStart += chunkSize) {
    const chunkEnd = Math.min(length, chunkStart + chunkSize);
    processor.processToFloatArrays(leftIn, rightIn, chunkStart, chunkEnd, fl, fr, c, lfe, sl, sr);
  }

  const channelsList = [fl, fr, c, lfe, sl, sr];
  let peak = 0;
  for (const chArr of channelsList) {
    for (let i = 0; i < length; i++) {
      const abs = Math.abs(chArr[i]);
      if (abs > peak) peak = abs;
    }
  }
  if (peak > 0.95) {
    const scale = 0.95 / peak;
    for (const chArr of channelsList) {
      for (let i = 0; i < length; i++) {
        chArr[i] *= scale;
      }
    }
  }

  return channelsList;
}

/**
 * Streaming single-pass stereo-to-5.1 matrix upmix directly into a 6-channel WAVEFORMATEXTENSIBLE
 * PCM16 WAV Uint8Array + RMS summary, avoiding massive 6xFloat32Array heap spikes.
 */
export function encodeMatrixUpmixStereoToSixChannelWav(
  leftIn: Float32Array,
  rightIn: Float32Array,
  gains: Record<ChannelId, number>,
  profile: UpmixProfile,
  sampleRate = 48000,
): { wavBytes: Uint8Array; channelRms: Record<ChannelId, number> } {
  const maxFrames = 600 * 48000;
  const totalAvailable = Math.min(leftIn.length, rightIn.length);
  const numFrames = Math.min(totalAvailable, maxFrames);
  const isTruncated = totalAvailable > maxFrames;
  const processor = new StreamingMatrixUpmix51(gains, profile, sampleRate);
  const sumSq = new Float64Array(6);
  const wavBytes = processor.processRangeToWavBytes(
    leftIn,
    rightIn,
    0,
    numFrames,
    sampleRate,
    sumSq,
    isTruncated,
  );
  const sampleCount = Math.max(1, Math.ceil(numFrames / 64));
  const channelRms: Record<ChannelId, number> = {
    FL: Math.min(1, Math.sqrt(sumSq[0] / sampleCount)),
    FR: Math.min(1, Math.sqrt(sumSq[1] / sampleCount)),
    C: Math.min(1, Math.sqrt(sumSq[2] / sampleCount)),
    LFE: Math.min(1, Math.sqrt(sumSq[3] / sampleCount)),
    SL: Math.min(1, Math.sqrt(sumSq[4] / sampleCount)),
    SR: Math.min(1, Math.sqrt(sumSq[5] / sampleCount)),
  };
  return { wavBytes, channelRms };
}

/**
 * Streaming single-pass encoder for already-discrete 6-channel audio ([FL, FR, C, LFE, SL, SR])
 * directly into a 6-channel WAVEFORMATEXTENSIBLE PCM16 WAV Uint8Array + RMS summary.
 */
export function encodeDiscreteSixChannelsToWav(
  sourceChannels: readonly Float32Array[],
  gains: Record<ChannelId, number>,
  sampleRate = 48000,
  startFrame = 0,
  frameCount?: number,
  sumSqAccum?: Float64Array,
): { wavBytes: Uint8Array; channelRms: Record<ChannelId, number> } {
  const maxFrames = 600 * 48000;
  const totalAvailable = sourceChannels[0]?.length ?? 0;
  const maxAllowed = Math.min(totalAvailable, maxFrames);
  const count = Math.max(0, Math.min(frameCount ?? maxAllowed - startFrame, maxAllowed - startFrame));
  const isTruncated = totalAvailable > maxFrames && startFrame + count >= maxFrames;
  const fadeLen = isTruncated ? Math.min(count, 1024) : 0;

  const headerSize = 68;
  const buffer = new ArrayBuffer(headerSize + count * 12);
  const view = new DataView(buffer);
  let offset = writeSixChannelWavHeader(view, count, sampleRate);
  const pcm16 = IS_LITTLE_ENDIAN ? new Int16Array(buffer, headerSize, count * 6) : null;

  const fl = sourceChannels[0];
  const fr = sourceChannels[1] ?? fl;
  const c = sourceChannels[2] ?? fl;
  const lfe = sourceChannels[3] ?? fl;
  const sl = sourceChannels[4] ?? fl;
  const sr = sourceChannels[5] ?? fr;

  const gFL = gains.FL;
  const gFR = gains.FR;
  const gC = gains.C;
  const gLFE = gains.LFE;
  const gSL = gains.SL;
  const gSR = gains.SR;
  const sumSq = sumSqAccum ?? new Float64Array(6);
  const fadeStart = count - fadeLen;
  let pcmIdx = 0;

  for (let f = 0; f < count; f++) {
    const i = startFrame + f;
    let fade = 1.0;
    if (isTruncated && f >= fadeStart) {
      fade = Math.max(0, Math.min(1, (count - 1 - f) / fadeLen));
    }
    const s0 = softLimit95((fl[i] ?? 0) * gFL) * fade;
    const s1 = softLimit95((fr[i] ?? 0) * gFR) * fade;
    const s2 = softLimit95((c[i] ?? 0) * gC) * fade;
    const s3 = softLimit95((lfe[i] ?? 0) * gLFE) * fade;
    const s4 = softLimit95((sl[i] ?? 0) * gSL) * fade;
    const s5 = softLimit95((sr[i] ?? 0) * gSR) * fade;

    if ((f & 63) === 0) {
      sumSq[0] += s0 * s0;
      sumSq[1] += s1 * s1;
      sumSq[2] += s2 * s2;
      sumSq[3] += s3 * s3;
      sumSq[4] += s4 * s4;
      sumSq[5] += s5 * s5;
    }

    if (pcm16) {
      pcm16[pcmIdx] = floatToPcm16(s0);
      pcm16[pcmIdx + 1] = floatToPcm16(s1);
      pcm16[pcmIdx + 2] = floatToPcm16(s2);
      pcm16[pcmIdx + 3] = floatToPcm16(s3);
      pcm16[pcmIdx + 4] = floatToPcm16(s4);
      pcm16[pcmIdx + 5] = floatToPcm16(s5);
      pcmIdx += 6;
    } else {
      view.setInt16(offset, floatToPcm16(s0), true);
      view.setInt16(offset + 2, floatToPcm16(s1), true);
      view.setInt16(offset + 4, floatToPcm16(s2), true);
      view.setInt16(offset + 6, floatToPcm16(s3), true);
      view.setInt16(offset + 8, floatToPcm16(s4), true);
      view.setInt16(offset + 10, floatToPcm16(s5), true);
      offset += 12;
    }
  }

  const sampleCount = Math.max(1, Math.ceil(count / 64));
  const channelRms: Record<ChannelId, number> = {
    FL: Math.min(1, Math.sqrt(sumSq[0] / sampleCount)),
    FR: Math.min(1, Math.sqrt(sumSq[1] / sampleCount)),
    C: Math.min(1, Math.sqrt(sumSq[2] / sampleCount)),
    LFE: Math.min(1, Math.sqrt(sumSq[3] / sampleCount)),
    SL: Math.min(1, Math.sqrt(sumSq[4] / sampleCount)),
    SR: Math.min(1, Math.sqrt(sumSq[5] / sampleCount)),
  };
  return { wavBytes: new Uint8Array(buffer), channelRms };
}

/**
 * Applies channel gains/mutes/solos to an already-discrete 6-channel source ([FL, FR, C, LFE, SL, SR]).
 */
export function applyGainsToSixChannels(
  sourceChannels: readonly Float32Array[],
  gains: Record<ChannelId, number>,
): Float32Array[] {
  const order: ChannelId[] = ['FL', 'FR', 'C', 'LFE', 'SL', 'SR'];
  return order.map((id, chIdx) => {
    const src = sourceChannels[chIdx] ?? new Float32Array(sourceChannels[0]?.length ?? 0);
    const out = new Float32Array(src.length);
    const g = gains[id];
    for (let i = 0; i < src.length; i++) {
      out[i] = softLimit(src[i] * g);
    }
    return out;
  });
}

/**
 * Computes normalized RMS energy (0..1) per channel across the generated 6-channel mix
 * for user-facing separation verification.
 */
export function computeSixChannelRmsSummary(
  sixChannels: readonly Float32Array[],
): Record<ChannelId, number> {
  const order: ChannelId[] = ['FL', 'FR', 'C', 'LFE', 'SL', 'SR'];
  const summary: Record<ChannelId, number> = {
    FL: 0,
    FR: 0,
    C: 0,
    LFE: 0,
    SL: 0,
    SR: 0,
  };

  for (let ch = 0; ch < 6; ch++) {
    const arr = sixChannels[ch];
    if (!arr || arr.length === 0) continue;
    const step = Math.max(1, Math.floor(arr.length / 4096));
    let sumSq = 0;
    let count = 0;
    for (let i = 0; i < arr.length; i += step) {
      sumSq += arr[i] * arr[i];
      count++;
    }
    summary[order[ch]] = count > 0 ? Math.min(1, Math.sqrt(sumSq / count)) : 0;
  }

  return summary;
}

export interface TrackEnergyFrame {
  FL: number;
  FR: number;
  C: number;
  LFE: number;
  SL: number;
  SR: number;
  lfeBeat: number;
}

/**
 * Maps linear RMS amplitude (0..1) to a broadcast/studio dBFS perceptual meter level (0..0.97)
 * across [-46 dBFS .. -1 dBFS], preventing commercial -10 LUFS tracks or transients from
 * pinning level bars permanently at 100%.
 */
export function rmsToStudioMeterLevel(rms: number, offsetDb = 0): number {
  if (!Number.isFinite(rms) || rms <= 1e-4) return 0;
  const db = 20 * Math.log10(Math.min(1.5, rms)) + offsetDb;
  const minDb = -46;
  const maxDb = -1;
  const norm = Math.max(0, Math.min(1, (db - minDb) / (maxDb - minDb)));
  if (norm <= 0) return 0;
  return Math.min(0.97, Math.pow(norm, 1.35));
}

/**
 * Computes real-time subwoofer bass beat intensity (0..0.95) from current low-frequency level
 * against an exponential moving average baseline.
 */
export function computeBassBeatIntensity(
  currentBassLevel: number,
  movingAvgBass: number,
  previousBeat: number,
): { nextAvg: number; beat: number } {
  const safeCurrent = Math.max(0, Math.min(0.97, currentBassLevel));
  const nextAvg = movingAvgBass <= 0 ? safeCurrent : movingAvgBass * 0.88 + safeCurrent * 0.12;
  const threshold = Math.max(0.08, nextAvg * 1.07);
  const delta =
    safeCurrent > threshold
      ? Math.min(0.95, (safeCurrent - threshold) * 2.5 + safeCurrent * 0.62)
      : 0;
  const decayed = previousBeat * 0.78;
  const beat = Math.max(decayed, Math.min(0.95, Math.max(delta, safeCurrent * 0.62)));
  return { nextAvg, beat };
}

/**
 * Extracts a normalized 6-channel reactive energy envelope from decoded stereo PCM samples
 * so the Acoustic Stage Monitor reflects track dynamics when loaded or converting.
 */
export function extractTrackEnergyProfile(
  leftIn: Float32Array,
  rightIn: Float32Array,
  bins = 48,
): TrackEnergyFrame[] {
  const length = Math.min(leftIn.length, rightIn.length);
  if (length === 0 || bins <= 0) return [];

  const frames: TrackEnergyFrame[] = [];
  const windowSize = Math.max(1, Math.floor(length / bins));
  let avgBass = 0;
  let prevBeat = 0;
  let lowState = 0;

  for (let b = 0; b < bins; b++) {
    const start = b * windowSize;
    const end = Math.min(length, start + windowSize);
    const step = Math.max(1, Math.floor((end - start) / 128));

    let sumL = 0;
    let sumR = 0;
    let sumMid = 0;
    let sumSide = 0;
    let sumBass = 0;
    let count = 0;

    for (let i = start; i < end; i += step) {
      const l = leftIn[i];
      const r = rightIn[i];
      const mid = (l + r) * 0.5;
      const side = (l - r) * 0.5;
      lowState = lowState * 0.82 + mid * 0.18;

      sumL += l * l;
      sumR += r * r;
      sumMid += mid * mid;
      sumSide += side * side;
      sumBass += lowState * lowState;
      count++;
    }

    const inv = count > 0 ? 1 / count : 1;
    const fl = Math.min(1, Math.sqrt(sumL * inv) * 2.2);
    const fr = Math.min(1, Math.sqrt(sumR * inv) * 2.2);
    const c = Math.min(1, Math.sqrt(sumMid * inv) * 2.1);
    const lfeRaw = Math.min(1, Math.sqrt(sumBass * inv) * 3.1);
    const sideRms = Math.min(1, Math.sqrt(sumSide * inv) * 2.8);
    const sl = Math.min(1, fl * 0.55 + sideRms * 0.65);
    const sr = Math.min(1, fr * 0.55 + sideRms * 0.65);

    const beatState = computeBassBeatIntensity(lfeRaw, avgBass, prevBeat);
    avgBass = beatState.nextAvg;
    prevBeat = beatState.beat;

    frames.push({
      FL: fl,
      FR: fr,
      C: c,
      LFE: lfeRaw,
      SL: sl,
      SR: sr,
      lfeBeat: beatState.beat,
    });
  }

  return frames;
}

export interface Binaural8DOptions {
  sampleRate?: number;
  orbitPeriodSec?: number;
  reverbMix?: number;
  bassAnchor?: number;
}

/**
 * Computes continuous unwrapped azimuth angle theta (in degrees) for 360-degree 8D spatial audio rotation
 * with strictly constant, uniform angular velocity (360° / orbitPeriodSec):
 * 1. Center (C) [0° / front center stage] at p = 0.0
 * 2. Front Left (FL) [-30°] at p = 30/360 (1/12)
 * 3. Surround Left (SL) [-110°] at p = 110/360
 * 4. Direct Rear [-180°] at p = 0.5
 * 5. Surround Right (SR) [+110° / unwrapped -250°] at p = 250/360
 * 6. Front Right (FR) [+30° / unwrapped -330°] at p = 330/360 (11/12)
 * 7. Returning seamlessly back to Center (C) [0° / unwrapped -360°] at p = 1.0
 */
export function get8dAzimuthDegrees(progress: number): number {
  if (progress === 1.0) return -360;
  const p = ((progress % 1) + 1) % 1;
  return p === 0 ? 0 : -360 * p;
}

/**
 * Returns wrapped azimuth angle in [-180, 180] degrees.
 */
export function wrapAzimuth180(deg: number): number {
  const norm = ((((deg + 180) % 360) + 360) % 360) - 180;
  return norm === -180 ? 180 : norm;
}

/**
 * Returns standard 0..360 display angle for SVG radar rotation and sector labeling.
 */
export function wrapAzimuth360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

const ORBIT_LUT_N = 4096;
const ORBIT_PAN_LUT = new Float64Array(ORBIT_LUT_N + 2);
const ORBIT_DEPTH_LUT = new Float64Array(ORBIT_LUT_N + 2);
const ORBIT_GAINL_LUT = new Float64Array(ORBIT_LUT_N + 2);
const ORBIT_GAINR_LUT = new Float64Array(ORBIT_LUT_N + 2);
(() => {
  for (let i = 0; i < ORBIT_LUT_N + 2; i++) {
    const p = (i % ORBIT_LUT_N) / ORBIT_LUT_N;
    const rad = -2 * Math.PI * p;
    const pan = Math.sin(rad);
    const depth = Math.cos(rad);
    // Keep natural acoustic far-ear head-diffraction crossfeed (~16 dB ILD max, no harsh single-ear vacuum)
    const panHalf = (pan * 0.80 + 1) * 0.25 * Math.PI;
    ORBIT_PAN_LUT[i] = pan;
    ORBIT_DEPTH_LUT[i] = depth;
    ORBIT_GAINL_LUT[i] = Math.cos(panHalf);
    ORBIT_GAINR_LUT[i] = Math.sin(panHalf);
  }
})();

/**
 * True 360-degree 8D Binaural Spatial Audio DSP processor for headphones.
 * Combines:
 * 1. Constant-velocity 360-deg clockwise azimuth panning law (Center -> FL -> SL -> SR -> FR -> Center)
 * 2. Sub-millisecond Interaural Time Difference (ITD <= 0.62 ms across head width)
 * 3. Panning-frequency pinna & head-shadowing dynamic LPF (3.8 kHz behind head -> 16 kHz front)
 * 4. Multi-tap concert hall early reflections & diffuse stereo reverb tail
 * 5. Center-locked sub-bass warmth (<120 Hz) so bass hits remain grounded while vocals/melody orbit
 */
export class Streaming8DBinaural {
  private readonly sampleRate: number;
  private readonly orbitPeriodSec: number;
  private readonly reverbMix: number;
  private readonly bassAnchor: number;

  private readonly itdBufLen: number;
  private readonly itdBufL: Float32Array;
  private readonly itdBufR: Float32Array;
  private itdWrite = 0;

  private readonly tap1Len: number;
  private readonly tap2Len: number;
  private readonly tap3Len: number;
  private readonly verbBufL: Float32Array;
  private readonly verbBufR: Float32Array;
  private verbIdx = 0;

  private pinnaStateL = 0;
  private pinnaStateR = 0;
  private reverbDampL = 0;
  private reverbDampR = 0;
  private subBassState = 0;

  private readonly dt: number;
  private readonly twoPiDt: number;
  private readonly maxItdSamples: number;
  private readonly subAlpha: number;
  private readonly invOrbitSamples: number;
  private readonly verbLen: number;
  private sampleIndex = 0;

  private ctrlCountdown8d = 0;
  private cachedGainL = 0.7071;
  private cachedGainR = 0.7071;
  private cachedPresence = 1;
  private cachedDelayL = 0;
  private cachedDelayR = 0;
  private cachedAlphaL = 0.5;
  private cachedAlphaR = 0.5;
  private cachedCenterWeight = 0.28;

  private readonly scratchInL = new Float32Array(BLOCK_FRAMES);
  private readonly scratchInR = new Float32Array(BLOCK_FRAMES);

  constructor(options: Binaural8DOptions = {}) {
    this.sampleRate = options.sampleRate ?? 48000;
    this.orbitPeriodSec = Math.max(2.0, options.orbitPeriodSec ?? 8.0);
    this.reverbMix = Math.max(0, Math.min(0.45, options.reverbMix ?? 0.24));
    this.bassAnchor = Math.max(0, Math.min(0.6, options.bassAnchor ?? 0.28));

    this.itdBufLen = Math.max(16, Math.ceil(this.sampleRate * 0.002));
    this.itdBufL = new Float32Array(this.itdBufLen);
    this.itdBufR = new Float32Array(this.itdBufLen);

    this.tap1Len = Math.max(8, Math.round(this.sampleRate * 0.019));
    this.tap2Len = Math.max(8, Math.round(this.sampleRate * 0.031));
    this.tap3Len = Math.max(8, Math.round(this.sampleRate * 0.047));
    this.verbBufL = new Float32Array(this.tap3Len + 1);
    this.verbBufR = new Float32Array(this.tap3Len + 1);
    this.verbLen = this.verbBufL.length;

    this.dt = 1 / this.sampleRate;
    this.twoPiDt = 2 * Math.PI * this.dt;
    this.maxItdSamples = this.sampleRate * 0.00062;
    this.subAlpha = this.dt / (1 / (2 * Math.PI * 115) + this.dt);
    this.invOrbitSamples = 1 / (this.sampleRate * this.orbitPeriodSec);
  }

  private runBlock(
    leftIn: Float32Array,
    rightIn: Float32Array,
    sOff: number,
    count: number,
    outFloatL: Float32Array | null,
    outFloatR: Float32Array | null,
    floatOutStart: number,
    pcm16: Int16Array | null,
    pcmStartIdx: number,
    fallbackView: DataView | null,
    fallbackByteOffset: number,
    totalEmitFrames: number,
    emitFrameBase: number,
    fadeStart: number,
    fadeLen: number,
    applyEndFade: boolean,
  ): void {
    const itdBufL = this.itdBufL;
    const itdBufR = this.itdBufR;
    const itdLen = this.itdBufLen;
    let itdWrite = this.itdWrite;

    const verbBufL = this.verbBufL;
    const verbBufR = this.verbBufR;
    const vLen = this.verbLen;
    const tap1Len = this.tap1Len;
    const tap2Len = this.tap2Len;
    const tap3Len = this.tap3Len;
    let vIdx = this.verbIdx;

    let pinnaStateL = this.pinnaStateL;
    let pinnaStateR = this.pinnaStateR;
    let reverbDampL = this.reverbDampL;
    let reverbDampR = this.reverbDampR;
    let subBassState = this.subBassState;

    const subAlpha = this.subAlpha;
    const twoPiDt = this.twoPiDt;
    const maxItdSamples = this.maxItdSamples;
    const invOrbitSamples = this.invOrbitSamples;
    const reverbMix = this.reverbMix;
    const bassAnchor = this.bassAnchor;

    let sampleIndex = this.sampleIndex;
    let ctrlCountdown8d = this.ctrlCountdown8d;
    let cachedGainL = this.cachedGainL;
    let cachedGainR = this.cachedGainR;
    let cachedPresence = this.cachedPresence;
    let cachedDelayL = this.cachedDelayL;
    let cachedDelayR = this.cachedDelayR;
    let cachedAlphaL = this.cachedAlphaL;
    let cachedAlphaR = this.cachedAlphaR;
    let cachedCenterWeight = this.cachedCenterWeight;

    const panLut = ORBIT_PAN_LUT;
    const depthLut = ORBIT_DEPTH_LUT;
    const gainLLut = ORBIT_GAINL_LUT;
    const gainRLut = ORBIT_GAINR_LUT;

    let pcmIdx = pcmStartIdx;
    let byteOff = fallbackByteOffset;

    for (let k = 0; k < count; k++) {
      const l = leftIn[sOff + k];
      const r = rightIn[sOff + k];
      const mono = (l + r) * 0.5;
      const widthSide = (l - r) * 0.25;

      subBassState = subBassState + subAlpha * (mono - subBassState);
      const orbitMid = mono - subBassState * 0.45;
      itdBufL[itdWrite] = orbitMid + widthSide;
      itdBufR[itdWrite] = orbitMid - widthSide;

      // Per-sample LUT lookup eliminates 6 kHz staircase zipper steps in ITD and L/R pan
      const progress = sampleIndex * invOrbitSamples;
      const pWrap = progress - Math.floor(progress);
      const lutPos = pWrap * ORBIT_LUT_N;
      const lutIdx = lutPos | 0;
      const lutFrac = lutPos - lutIdx;

      const p0 = panLut[lutIdx];
      const pan = p0 + (panLut[lutIdx + 1] - p0) * lutFrac;
      const d0 = depthLut[lutIdx];
      const depth = d0 + (depthLut[lutIdx + 1] - d0) * lutFrac;
      const gL0 = gainLLut[lutIdx];
      cachedGainL = gL0 + (gainLLut[lutIdx + 1] - gL0) * lutFrac;
      const gR0 = gainRLut[lutIdx];
      cachedGainR = gR0 + (gainRLut[lutIdx + 1] - gR0) * lutFrac;

      const rearDepthNorm = (depth + 1) * 0.5;
      cachedPresence = 0.82 + 0.18 * rearDepthNorm;
      cachedDelayL = pan > 0 ? pan * maxItdSamples : 0;
      cachedDelayR = pan < 0 ? -pan * maxItdSamples : 0;

      const rearCutoff = 3800 + 11700 * rearDepthNorm;
      const cutoffL = rearCutoff - (pan > 0 ? pan * 1800 : 0);
      const cutoffR = rearCutoff - (pan < 0 ? -pan * 1800 : 0);
      const wcL = twoPiDt * (cutoffL > 2400 ? cutoffL : 2400);
      const wcR = twoPiDt * (cutoffR > 2400 ? cutoffR : 2400);
      cachedAlphaL = wcL / (1 + wcL);
      cachedAlphaR = wcR / (1 + wcR);
      cachedCenterWeight = depth > 0 ? depth * 0.22 : 0;
      sampleIndex++;

      // Read fractional ITD left
      const intDL = cachedDelayL | 0;
      let i0L = itdWrite - intDL;
      if (i0L < 0) i0L += itdLen;
      let i1L = i0L - 1;
      if (i1L < 0) i1L += itdLen;
      const fracL = cachedDelayL - intDL;
      const delayedL = itdBufL[i0L] * (1 - fracL) + itdBufL[i1L] * fracL;

      // Read fractional ITD right
      const intDR = cachedDelayR | 0;
      let i0R = itdWrite - intDR;
      if (i0R < 0) i0R += itdLen;
      let i1R = i0R - 1;
      if (i1R < 0) i1R += itdLen;
      const fracR = cachedDelayR - intDR;
      const delayedR = itdBufR[i0R] * (1 - fracR) + itdBufR[i1R] * fracR;

      if (++itdWrite >= itdLen) itdWrite = 0;

      pinnaStateL = pinnaStateL + cachedAlphaL * (delayedL * cachedGainL * cachedPresence - pinnaStateL);
      pinnaStateR = pinnaStateR + cachedAlphaR * (delayedR * cachedGainR * cachedPresence - pinnaStateR);

      let idx1 = vIdx - tap1Len;
      if (idx1 < 0) idx1 += vLen;
      let idx2 = vIdx - tap2Len;
      if (idx2 < 0) idx2 += vLen;
      let idx3 = vIdx - tap3Len;
      if (idx3 < 0) idx3 += vLen;

      const reflL = verbBufL[idx1] * 0.45 + verbBufR[idx2] * 0.32 + verbBufL[idx3] * 0.23;
      const reflR = verbBufR[idx1] * 0.45 + verbBufL[idx2] * 0.32 + verbBufR[idx3] * 0.23;

      reverbDampL = reverbDampL * 0.68 + reflL * 0.32;
      reverbDampR = reverbDampR * 0.68 + reflR * 0.32;

      const fbL = pinnaStateL * 0.55 + reverbDampR * 0.34;
      const fbR = pinnaStateR * 0.55 + reverbDampL * 0.34;
      verbBufL[vIdx] = fbL > 1 ? 1 : fbL < -1 ? -1 : fbL;
      verbBufR[vIdx] = fbR > 1 ? 1 : fbR < -1 ? -1 : fbR;
      if (++vIdx >= vLen) vIdx = 0;

      const centerBlend = mono * cachedCenterWeight;
      const bassFill = subBassState * (bassAnchor * 0.85);
      const rawOutL = pinnaStateL * 0.94 + reverbDampL * reverbMix + bassFill + centerBlend;
      const rawOutR = pinnaStateR * 0.94 + reverbDampR * reverbMix + bassFill + centerBlend;

      if (outFloatL && outFloatR) {
        outFloatL[floatOutStart + k] = softLimit95(rawOutL);
        outFloatR[floatOutStart + k] = softLimit95(rawOutR);
      } else {
        let fade = 1.0;
        const fGlobal = emitFrameBase + k;
        if (applyEndFade && fGlobal >= fadeStart) {
          const p = (totalEmitFrames - 1 - fGlobal) / fadeLen;
          fade = p <= 0 ? 0 : p >= 1 ? 1 : p;
        }
        const lOut = softLimit95(rawOutL) * fade;
        const rOut = softLimit95(rawOutR) * fade;

        if (pcm16) {
          pcm16[pcmIdx] = lOut <= -1 ? -32767 : lOut >= 1 ? 32767 : Math.round(lOut * 32767);
          pcm16[pcmIdx + 1] = rOut <= -1 ? -32767 : rOut >= 1 ? 32767 : Math.round(rOut * 32767);
          pcmIdx += 2;
        } else if (fallbackView) {
          fallbackView.setInt16(byteOff, floatToPcm16(lOut), true);
          fallbackView.setInt16(byteOff + 2, floatToPcm16(rOut), true);
          byteOff += 4;
        }
      }
    }

    this.itdWrite = itdWrite;
    this.verbIdx = vIdx;
    this.pinnaStateL = pinnaStateL;
    this.pinnaStateR = pinnaStateR;
    this.reverbDampL = reverbDampL;
    this.reverbDampR = reverbDampR;
    this.subBassState = subBassState;
    this.sampleIndex = sampleIndex;
    this.ctrlCountdown8d = ctrlCountdown8d;
    this.cachedGainL = cachedGainL;
    this.cachedGainR = cachedGainR;
    this.cachedPresence = cachedPresence;
    this.cachedDelayL = cachedDelayL;
    this.cachedDelayR = cachedDelayR;
    this.cachedAlphaL = cachedAlphaL;
    this.cachedAlphaR = cachedAlphaR;
    this.cachedCenterWeight = cachedCenterWeight;
  }

  processRangeToFloatArrays(
    leftIn: Float32Array,
    rightIn: Float32Array,
    start: number,
    end: number,
    outL: Float32Array,
    outR: Float32Array,
  ): void {
    const count = Math.max(0, end - start);
    if (count === 0) return;
    this.runBlock(leftIn, rightIn, start, count, outL, outR, start, null, 0, null, 0, count, 0, count, 0, false);
  }

  processRangeToPcm16Bytes(
    leftIn: Float32Array,
    rightIn: Float32Array,
    startFrame: number,
    frameCount: number,
    includeWavHeader: boolean,
    applyEndFade: boolean,
  ): Uint8Array {
    const headerSize = includeWavHeader ? 44 : 0;
    const buffer = new ArrayBuffer(headerSize + frameCount * 4);
    const view = includeWavHeader ? new DataView(buffer) : null;
    const offset =
      includeWavHeader && view ? writeStereoWavHeader(view, frameCount, this.sampleRate) : 0;
    const pcm16 = IS_LITTLE_ENDIAN
      ? new Int16Array(buffer, headerSize, frameCount * 2)
      : null;
    const fallbackView = pcm16 ? null : view ?? new DataView(buffer);
    const fadeLen = applyEndFade ? Math.min(frameCount, 1024) : 0;
    const fadeStart = frameCount - fadeLen;

    this.runBlock(
      leftIn,
      rightIn,
      startFrame,
      frameCount,
      null,
      null,
      0,
      pcm16,
      0,
      fallbackView,
      offset,
      frameCount,
      0,
      fadeStart,
      fadeLen,
      applyEndFade,
    );

    return new Uint8Array(buffer);
  }

  processInterleavedInt16StereoToPcm16Bytes(
    pcm16In: Int16Array,
    startFrame: number,
    pcmFrameCount: number,
    includeWavHeader: boolean,
    applyEndFade: boolean,
    carryLeft?: Float32Array | null,
    carryRight?: Float32Array | null,
  ): Uint8Array {
    const carryCount =
      carryLeft && carryRight ? Math.min(carryLeft.length, carryRight.length) : 0;
    const totalFrames = carryCount + pcmFrameCount;
    const headerSize = includeWavHeader ? 44 : 0;
    const buffer = new ArrayBuffer(headerSize + totalFrames * 4);
    const view = includeWavHeader ? new DataView(buffer) : null;
    const offset =
      includeWavHeader && view ? writeStereoWavHeader(view, totalFrames, this.sampleRate) : 0;
    const outPcm16 = IS_LITTLE_ENDIAN
      ? new Int16Array(buffer, headerSize, totalFrames * 2)
      : null;
    const fallbackView = outPcm16 ? null : view ?? new DataView(buffer);
    const fadeLen = applyEndFade ? Math.min(totalFrames, 1024) : 0;
    const fadeStart = totalFrames - fadeLen;
    let outFramePos = 0;

    if (carryCount > 0 && carryLeft && carryRight) {
      for (let f = 0; f < carryCount; f += BLOCK_FRAMES) {
        const count = Math.min(BLOCK_FRAMES, carryCount - f);
        this.runBlock(
          carryLeft,
          carryRight,
          f,
          count,
          null,
          null,
          0,
          outPcm16,
          outFramePos * 2,
          fallbackView,
          offset + outFramePos * 4,
          totalFrames,
          outFramePos,
          fadeStart,
          fadeLen,
          applyEndFade,
        );
        outFramePos += count;
      }
    }

    const scL = this.scratchInL;
    const scR = this.scratchInR;
    const inv32768 = 1 / 32768;

    for (let f = 0; f < pcmFrameCount; f += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, pcmFrameCount - f);
      let idx = (startFrame + f) * 2;
      for (let k = 0; k < count; k++, idx += 2) {
        scL[k] = pcm16In[idx] * inv32768;
        scR[k] = pcm16In[idx + 1] * inv32768;
      }
      this.runBlock(
        scL,
        scR,
        0,
        count,
        null,
        null,
        0,
        outPcm16,
        outFramePos * 2,
        fallbackView,
        offset + outFramePos * 4,
        totalFrames,
        outFramePos,
        fadeStart,
        fadeLen,
        applyEndFade,
      );
      outFramePos += count;
    }

    return new Uint8Array(buffer);
  }
}

export function processStereoTo8dBinaural(
  leftIn: Float32Array,
  rightIn: Float32Array,
  options: Binaural8DOptions = {},
): { left: Float32Array; right: Float32Array } {
  const maxFrames = 600 * 48000;
  const length = Math.min(leftIn.length, rightIn.length, maxFrames);
  const outL = new Float32Array(length);
  const outR = new Float32Array(length);
  if (length === 0) {
    return { left: outL, right: outR };
  }

  const processor = new Streaming8DBinaural(options);
  const chunkSize = 48000 * 10;
  for (let chunkStart = 0; chunkStart < length; chunkStart += chunkSize) {
    const chunkEnd = Math.min(length, chunkStart + chunkSize);
    processor.processRangeToFloatArrays(leftIn, rightIn, chunkStart, chunkEnd, outL, outR);
  }

  let peak = 0;
  for (let i = 0; i < length; i++) {
    const absL = Math.abs(outL[i]);
    const absR = Math.abs(outR[i]);
    if (absL > peak) peak = absL;
    if (absR > peak) peak = absR;
  }
  if (peak > 0.95) {
    const scale = 0.95 / peak;
    for (let i = 0; i < length; i++) {
      outL[i] *= scale;
      outR[i] *= scale;
    }
  }

  return { left: outL, right: outR };
}

/**
 * Streams stereo input through 8D Binaural DSP into small 15-second PCM16 chunks (+ 44-byte RIFF header)
 * so Blob assembly never requires allocating a huge contiguous ArrayBuffer.
 */
export function encodeStereo8dBinauralWavChunks(
  leftIn: Float32Array,
  rightIn: Float32Array,
  options: Binaural8DOptions = {},
  chunkDurationSec = 15,
): { chunks: Uint8Array[]; totalFrames: number; totalBytes: number } {
  const sampleRate = options.sampleRate ?? 48000;
  const maxFrames = 600 * 48000;
  const totalAvailable = Math.min(leftIn.length, rightIn.length);
  const totalFrames = Math.min(totalAvailable, maxFrames);
  const isTruncated = totalAvailable > maxFrames;

  const headerBuf = new ArrayBuffer(44);
  writeStereoWavHeader(new DataView(headerBuf), totalFrames, sampleRate);
  const chunks: Uint8Array[] = [new Uint8Array(headerBuf)];

  const processor = new Streaming8DBinaural(options);
  const chunkFrames = Math.max(1024, Math.floor(sampleRate * chunkDurationSec));
  for (let start = 0; start < totalFrames; start += chunkFrames) {
    const count = Math.min(chunkFrames, totalFrames - start);
    const isLast = start + count >= totalFrames;
    chunks.push(
      processor.processRangeToPcm16Bytes(leftIn, rightIn, start, count, false, isTruncated && isLast),
    );
  }

  return { chunks, totalFrames, totalBytes: 44 + totalFrames * 4 };
}

/**
 * Single-pass streaming 8D Binaural WAV encoder (zero intermediate outL/outR Float32Array buffers).
 */
export function encodeStereo8dBinauralToWav(
  leftIn: Float32Array,
  rightIn: Float32Array,
  options: Binaural8DOptions = {},
): Uint8Array {
  const maxFrames = 600 * 48000;
  const totalAvailable = Math.min(leftIn.length, rightIn.length);
  const numFrames = Math.min(totalAvailable, maxFrames);
  const processor = new Streaming8DBinaural(options);
  return processor.processRangeToPcm16Bytes(
    leftIn,
    rightIn,
    0,
    numFrames,
    true,
    totalAvailable > maxFrames,
  );
}

/**
 * True Discrete 6-Channel 5.1 Rotating 8D Processor (for DVD Players & Home Theaters).
 *
 * Unlike headphone-only 2-channel binaural 8D, this processor routes a real 6-channel
 * Dolby Digital 5.1 soundfield:
 * - Pure 4th-order Butterworth 115 Hz LR4 low-pass feeds grounded sub-bass steadily to LFE.
 * - Full-range main audio (65 Hz+ punch, vocals, and crisp highs) orbits clockwise across all
 *   5 physical room speakers (C -> FR -> SR -> SL -> FL -> C) using C1-continuous,
 *   equal-time, constant-power sine/cosine panning (gA^2 + gB^2 === 1.0 everywhere).
 * - Honors live 6-channel mixer gains, mutes, solos, and dynamic orbit speed updates.
 */
export class Streaming51Rotating8D {
  private readonly sampleRate: number;
  private orbitPeriodSec: number;
  private phaseInc: number;
  private phase = 0;

  private tgtGFL: number;
  private tgtGFR: number;
  private tgtGC: number;
  private tgtGLFE: number;
  private tgtGSL: number;
  private tgtGSR: number;

  private curGFL: number;
  private curGFR: number;
  private curGC: number;
  private curGLFE: number;
  private curGSL: number;
  private curGSR: number;
  private readonly gainSmoothAlpha: number;

  private readonly lfeC: BiquadCoeffs;
  private readonly hpSubC: BiquadCoeffs;
  private readonly hpCenter180C: BiquadCoeffs;
  private cHp1X1 = 0;
  private cHp1X2 = 0;
  private cHp1Y1 = 0;
  private cHp1Y2 = 0;
  private cHp2X1 = 0;
  private cHp2X2 = 0;
  private cHp2Y1 = 0;
  private cHp2Y2 = 0;
  // 4 biquads * 4 doubles [x1, x2, y1, y2]: [0..3] lfe1, [4..7] lfe2, [8..11] hp1, [12..15] hp2
  private readonly fltState = new Float64Array(16);
  private readonly bufLfe = new Float64Array(BLOCK_FRAMES);
  private readonly bufMain = new Float64Array(BLOCK_FRAMES);
  private readonly scratchInL = new Float32Array(BLOCK_FRAMES);
  private readonly scratchInR = new Float32Array(BLOCK_FRAMES);

  private readonly lfeBoost = 0.96;
  private readonly ambientFloor = 0.08;

  constructor(
    gains: Record<ChannelId, number>,
    orbitPeriodSec = 8.0,
    sampleRate = 48000,
  ) {
    this.sampleRate = sampleRate;
    this.orbitPeriodSec = Math.max(2.0, orbitPeriodSec);
    this.phaseInc = 1 / (this.sampleRate * this.orbitPeriodSec);

    this.tgtGFL = gains.FL;
    this.tgtGFR = gains.FR;
    this.tgtGC = gains.C;
    this.tgtGLFE = gains.LFE;
    this.tgtGSL = gains.SL;
    this.tgtGSR = gains.SR;

    this.curGFL = gains.FL;
    this.curGFR = gains.FR;
    this.curGC = gains.C;
    this.curGLFE = gains.LFE;
    this.curGSL = gains.SL;
    this.curGSR = gains.SR;

    this.gainSmoothAlpha = 1 - Math.exp(-1 / (sampleRate * 0.015));
    this.lfeC = createButterworthLpfCoeffs(115, sampleRate);
    this.hpSubC = createButterworthHpfCoeffs(65, sampleRate);
    this.hpCenter180C = createButterworthHpfCoeffs(180, sampleRate);
  }

  setMixConfig(gains: Record<ChannelId, number>, orbitPeriodSec?: number): void {
    this.tgtGFL = gains.FL;
    this.tgtGFR = gains.FR;
    this.tgtGC = gains.C;
    this.tgtGLFE = gains.LFE;
    this.tgtGSL = gains.SL;
    this.tgtGSR = gains.SR;
    if (orbitPeriodSec !== undefined && Number.isFinite(orbitPeriodSec)) {
      this.orbitPeriodSec = Math.max(2.0, orbitPeriodSec);
      this.phaseInc = 1 / (this.sampleRate * this.orbitPeriodSec);
    }
  }

  getPhase(): number {
    return this.phase;
  }

  private filterSubBlock(leftIn: Float32Array, rightIn: Float32Array, sOff: number, count: number): void {
    const bLfe = this.bufLfe;
    const bMain = this.bufMain;
    for (let i = 0; i < count; i++) {
      const m = (leftIn[sOff + i] + rightIn[sOff + i]) * 0.5;
      bLfe[i] = m;
      bMain[i] = m;
    }
    const fs = this.fltState;
    const lfe = this.lfeC;
    const hp = this.hpSubC;
    biquadInPlace(bLfe, count, lfe.b0, lfe.b1, lfe.b2, lfe.a1, lfe.a2, fs, 0);
    biquadInPlace(bLfe, count, lfe.b0, lfe.b1, lfe.b2, lfe.a1, lfe.a2, fs, 4);
    biquadInPlace(bMain, count, hp.b0, hp.b1, hp.b2, hp.a1, hp.a2, fs, 8);
    biquadInPlace(bMain, count, hp.b0, hp.b1, hp.b2, hp.a1, hp.a2, fs, 12);
  }

  /**
   * Computes constant-power clockwise orbit weights for the 5 main speakers:
   * seg 0: C -> FR, seg 1: FR -> SR, seg 2: SR -> SL, seg 3: SL -> FL, seg 4: FL -> C.
   */
  private mixSubBlockWav(
    sOff: number,
    count: number,
    pcm16: Int16Array | null,
    pcmStartIdx: number,
    fallbackView: DataView | null,
    fallbackByteOffset: number,
    sumSq: Float64Array,
    totalChunkFrames: number,
    chunkFrameBase: number,
    fadeStart: number,
    fadeLen: number,
    applyEndFade: boolean,
  ): void {
    const bLfe = this.bufLfe;
    const bMain = this.bufMain;
    const halfPi = Math.PI * 0.5;
    const floor = this.ambientFloor;
    const orbitScale = 1 - floor * 0.35;
    const lfeBoost = this.lfeBoost;
    const phaseInc = this.phaseInc;
    let phase = this.phase;

    const tgtGFL = this.tgtGFL;
    const tgtGFR = this.tgtGFR;
    const tgtGC = this.tgtGC;
    const tgtGLFE = this.tgtGLFE;
    const tgtGSL = this.tgtGSL;
    const tgtGSR = this.tgtGSR;
    let curGFL = this.curGFL;
    let curGFR = this.curGFR;
    let curGC = this.curGC;
    let curGLFE = this.curGLFE;
    let curGSL = this.curGSL;
    let curGSR = this.curGSR;
    const gAlpha = this.gainSmoothAlpha;

    let pcmIdx = pcmStartIdx;
    let byteOffset = fallbackByteOffset;
    void sOff;

    for (let k = 0; k < count; k++) {
      const main = bMain[k];
      const yLfe = bLfe[k];

      const scaled = phase * 5;
      const seg = scaled >= 5 ? 0 : Math.floor(scaled);
      const u = scaled - seg;
      const gA = Math.cos(u * halfPi) * orbitScale;
      const gB = Math.sin(u * halfPi) * orbitScale;

      let wFL = floor;
      let wFR = floor;
      let wC = floor;
      let wSL = floor;
      let wSR = floor;

      if (seg === 0) {
        wC += gA;
        wFR += gB;
      } else if (seg === 1) {
        wFR += gA;
        wSR += gB;
      } else if (seg === 2) {
        wSR += gA;
        wSL += gB;
      } else if (seg === 3) {
        wSL += gA;
        wFL += gB;
      } else {
        wFL += gA;
        wC += gB;
      }

      phase += phaseInc;
      if (phase >= 1) phase -= 1;

      curGFL += (tgtGFL - curGFL) * gAlpha;
      curGFR += (tgtGFR - curGFR) * gAlpha;
      curGC += (tgtGC - curGC) * gAlpha;
      curGLFE += (tgtGLFE - curGLFE) * gAlpha;
      curGSL += (tgtGSL - curGSL) * gAlpha;
      curGSR += (tgtGSR - curGSR) * gAlpha;

      const o0 = main * wFL * curGFL;
      const o1 = main * wFR * curGFR;
      const cPreHpf = main * wC;
      const hc = this.hpCenter180C;
      const cY1 =
        hc.b0 * cPreHpf +
        hc.b1 * this.cHp1X1 +
        hc.b2 * this.cHp1X2 -
        hc.a1 * this.cHp1Y1 -
        hc.a2 * this.cHp1Y2;
      this.cHp1X2 = this.cHp1X1;
      this.cHp1X1 = cPreHpf;
      this.cHp1Y2 = this.cHp1Y1;
      this.cHp1Y1 = cY1;
      const cHp =
        hc.b0 * cY1 +
        hc.b1 * this.cHp2X1 +
        hc.b2 * this.cHp2X2 -
        hc.a1 * this.cHp2Y1 -
        hc.a2 * this.cHp2Y2;
      this.cHp2X2 = this.cHp2X1;
      this.cHp2X1 = cY1;
      this.cHp2Y2 = this.cHp2Y1;
      this.cHp2Y1 = cHp;
      const o2 = tgtGC <= 0.001 && curGC <= 1e-6 ? 0 : cHp * curGC;
      const o3 = tgtGLFE <= 0.001 && curGLFE <= 1e-6 ? 0 : yLfe * (lfeBoost * curGLFE);
      const o4 = main * wSL * curGSL;
      const o5 = main * wSR * curGSR;

      let fade = 1.0;
      const fGlobal = chunkFrameBase + k;
      if (applyEndFade && fGlobal >= fadeStart) {
        const p = (totalChunkFrames - 1 - fGlobal) / fadeLen;
        fade = p <= 0 ? 0 : p >= 1 ? 1 : p;
      }

      const s0 = softLimit95(o0) * fade;
      const s1 = softLimit95(o1) * fade;
      const s2 = softLimit95(o2) * fade;
      const s3 = softLimit95(o3) * fade;
      const s4 = softLimit95(o4) * fade;
      const s5 = softLimit95(o5) * fade;

      if ((fGlobal & 63) === 0) {
        sumSq[0] += s0 * s0;
        sumSq[1] += s1 * s1;
        sumSq[2] += s2 * s2;
        sumSq[3] += s3 * s3;
        sumSq[4] += s4 * s4;
        sumSq[5] += s5 * s5;
      }

      if (pcm16) {
        pcm16[pcmIdx] = s0 <= -1 ? -32767 : s0 >= 1 ? 32767 : Math.round(s0 * 32767);
        pcm16[pcmIdx + 1] = s1 <= -1 ? -32767 : s1 >= 1 ? 32767 : Math.round(s1 * 32767);
        pcm16[pcmIdx + 2] = s2 <= -1 ? -32767 : s2 >= 1 ? 32767 : Math.round(s2 * 32767);
        pcm16[pcmIdx + 3] = s3 <= -1 ? -32767 : s3 >= 1 ? 32767 : Math.round(s3 * 32767);
        pcm16[pcmIdx + 4] = s4 <= -1 ? -32767 : s4 >= 1 ? 32767 : Math.round(s4 * 32767);
        pcm16[pcmIdx + 5] = s5 <= -1 ? -32767 : s5 >= 1 ? 32767 : Math.round(s5 * 32767);
        pcmIdx += 6;
      } else if (fallbackView) {
        fallbackView.setInt16(byteOffset, floatToPcm16(s0), true);
        fallbackView.setInt16(byteOffset + 2, floatToPcm16(s1), true);
        fallbackView.setInt16(byteOffset + 4, floatToPcm16(s2), true);
        fallbackView.setInt16(byteOffset + 6, floatToPcm16(s3), true);
        fallbackView.setInt16(byteOffset + 8, floatToPcm16(s4), true);
        fallbackView.setInt16(byteOffset + 10, floatToPcm16(s5), true);
        byteOffset += 12;
      }
    }

    this.phase = phase;
    this.curGFL = curGFL;
    this.curGFR = curGFR;
    this.curGC = curGC;
    this.curGLFE = curGLFE;
    this.curGSL = curGSL;
    this.curGSR = curGSR;
  }

  private mixSubBlockFloat(
    count: number,
    flOut: Float32Array,
    frOut: Float32Array,
    cOut: Float32Array,
    lfeOut: Float32Array,
    slOut: Float32Array,
    srOut: Float32Array,
    writeOffset: number,
  ): void {
    const bLfe = this.bufLfe;
    const bMain = this.bufMain;
    const halfPi = Math.PI * 0.5;
    const floor = this.ambientFloor;
    const orbitScale = 1 - floor * 0.35;
    const lfeBoost = this.lfeBoost;
    const phaseInc = this.phaseInc;
    let phase = this.phase;

    const tgtGFL = this.tgtGFL;
    const tgtGFR = this.tgtGFR;
    const tgtGC = this.tgtGC;
    const tgtGLFE = this.tgtGLFE;
    const tgtGSL = this.tgtGSL;
    const tgtGSR = this.tgtGSR;
    let curGFL = this.curGFL;
    let curGFR = this.curGFR;
    let curGC = this.curGC;
    let curGLFE = this.curGLFE;
    let curGSL = this.curGSL;
    let curGSR = this.curGSR;
    const gAlpha = this.gainSmoothAlpha;

    for (let k = 0; k < count; k++) {
      const main = bMain[k];
      const yLfe = bLfe[k];

      const scaled = phase * 5;
      const seg = scaled >= 5 ? 0 : Math.floor(scaled);
      const u = scaled - seg;
      const gA = Math.cos(u * halfPi) * orbitScale;
      const gB = Math.sin(u * halfPi) * orbitScale;

      let wFL = floor;
      let wFR = floor;
      let wC = floor;
      let wSL = floor;
      let wSR = floor;

      if (seg === 0) {
        wC += gA;
        wFR += gB;
      } else if (seg === 1) {
        wFR += gA;
        wSR += gB;
      } else if (seg === 2) {
        wSR += gA;
        wSL += gB;
      } else if (seg === 3) {
        wSL += gA;
        wFL += gB;
      } else {
        wFL += gA;
        wC += gB;
      }

      phase += phaseInc;
      if (phase >= 1) phase -= 1;

      curGFL += (tgtGFL - curGFL) * gAlpha;
      curGFR += (tgtGFR - curGFR) * gAlpha;
      curGC += (tgtGC - curGC) * gAlpha;
      curGLFE += (tgtGLFE - curGLFE) * gAlpha;
      curGSL += (tgtGSL - curGSL) * gAlpha;
      curGSR += (tgtGSR - curGSR) * gAlpha;

      const outIdx = writeOffset + k;
      flOut[outIdx] = softLimit95(main * wFL * curGFL);
      frOut[outIdx] = softLimit95(main * wFR * curGFR);
      const cPreHpf = main * wC;
      const hc = this.hpCenter180C;
      const cY1 =
        hc.b0 * cPreHpf +
        hc.b1 * this.cHp1X1 +
        hc.b2 * this.cHp1X2 -
        hc.a1 * this.cHp1Y1 -
        hc.a2 * this.cHp1Y2;
      this.cHp1X2 = this.cHp1X1;
      this.cHp1X1 = cPreHpf;
      this.cHp1Y2 = this.cHp1Y1;
      this.cHp1Y1 = cY1;
      const cHp =
        hc.b0 * cY1 +
        hc.b1 * this.cHp2X1 +
        hc.b2 * this.cHp2X2 -
        hc.a1 * this.cHp2Y1 -
        hc.a2 * this.cHp2Y2;
      this.cHp2X2 = this.cHp2X1;
      this.cHp2X1 = cY1;
      this.cHp2Y2 = this.cHp2Y1;
      this.cHp2Y1 = cHp;
      cOut[outIdx] = tgtGC <= 0.001 && curGC <= 1e-6 ? 0 : softLimit95(cHp * curGC);
      lfeOut[outIdx] = tgtGLFE <= 0.001 && curGLFE <= 1e-6 ? 0 : softLimit95(yLfe * (lfeBoost * curGLFE));
      slOut[outIdx] = softLimit95(main * wSL * curGSL);
      srOut[outIdx] = softLimit95(main * wSR * curGSR);
    }

    this.phase = phase;
    this.curGFL = curGFL;
    this.curGFR = curGFR;
    this.curGC = curGC;
    this.curGLFE = curGLFE;
    this.curGSL = curGSL;
    this.curGSR = curGSR;
  }

  processStereoBlockToSixAndDownmix(
    leftIn: Float32Array,
    rightIn: Float32Array,
    flOut: Float32Array,
    frOut: Float32Array,
    cOut: Float32Array,
    lfeOut: Float32Array,
    slOut: Float32Array,
    srOut: Float32Array,
    stereoOutL: Float32Array,
    stereoOutR: Float32Array,
    frameCount: number,
  ): void {
    for (let pos = 0; pos < frameCount; pos += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, frameCount - pos);
      cOut.fill(0, pos, pos + count);
      if (lfeOut !== cOut) lfeOut.fill(0, pos, pos + count);
      this.filterSubBlock(leftIn, rightIn, pos, count);
      this.mixSubBlockFloat(count, flOut, frOut, cOut, lfeOut, slOut, srOut, pos);
      downmixSixChannelsToStereo(flOut, frOut, cOut, lfeOut, slOut, srOut, stereoOutL, stereoOutR, count, pos);
    }
  }

  processRangeToFloatArrays(
    leftIn: Float32Array,
    rightIn: Float32Array,
    startFrame: number,
    endFrame: number,
    fl: Float32Array,
    fr: Float32Array,
    c: Float32Array,
    lfe: Float32Array,
    sl: Float32Array,
    sr: Float32Array,
  ): void {
    for (let pos = startFrame; pos < endFrame; pos += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, endFrame - pos);
      this.filterSubBlock(leftIn, rightIn, pos, count);
      this.mixSubBlockFloat(count, fl, fr, c, lfe, sl, sr, pos);
    }
  }

  processRangeToWavBytes(
    leftIn: Float32Array,
    rightIn: Float32Array,
    startFrame: number,
    endFrame: number,
    sampleRate: number,
    sumSq: Float64Array,
    applyEndFade: boolean,
  ): Uint8Array {
    const numFrames = Math.max(0, endFrame - startFrame);
    const buffer = new ArrayBuffer(68 + numFrames * 12);
    const view = new DataView(buffer);
    const dataOffset = writeSixChannelWavHeader(view, numFrames, sampleRate);
    const pcm16 = dataOffset % 2 === 0 ? new Int16Array(buffer, dataOffset, numFrames * 6) : null;
    const fadeLen = Math.max(1, Math.min(Math.round(sampleRate * 0.25), numFrames));
    const fadeStart = numFrames - fadeLen;

    for (let relPos = 0; relPos < numFrames; relPos += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, numFrames - relPos);
      this.filterSubBlock(leftIn, rightIn, startFrame + relPos, count);
      this.mixSubBlockWav(
        relPos,
        count,
        pcm16,
        relPos * 6,
        view,
        dataOffset + relPos * 12,
        sumSq,
        numFrames,
        relPos,
        fadeStart,
        fadeLen,
        applyEndFade,
      );
    }

    return new Uint8Array(buffer);
  }

  processInterleavedInt16StereoToWavBytes(
    pcm16In: Int16Array,
    startFrame: number,
    frameCount: number,
    sampleRate: number,
    sumSq: Float64Array,
    applyEndFade: boolean,
    prefixLeft?: Float32Array | null,
    prefixRight?: Float32Array | null,
  ): Uint8Array {
    const prefixLen = prefixLeft && prefixRight ? Math.min(prefixLeft.length, prefixRight.length) : 0;
    const numFrames = Math.max(0, prefixLen + frameCount);
    const buffer = new ArrayBuffer(68 + numFrames * 12);
    const view = new DataView(buffer);
    const dataOffset = writeSixChannelWavHeader(view, numFrames, sampleRate);
    const pcm16Out = dataOffset % 2 === 0 ? new Int16Array(buffer, dataOffset, numFrames * 6) : null;
    const fadeLen = Math.max(1, Math.min(Math.round(sampleRate * 0.25), numFrames));
    const fadeStart = numFrames - fadeLen;
    const scratchL = this.scratchInL;
    const scratchR = this.scratchInR;
    const inv32768 = 1 / 32768;

    for (let relPos = 0; relPos < numFrames; relPos += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, numFrames - relPos);
      for (let k = 0; k < count; k++) {
        const g = relPos + k;
        if (g < prefixLen) {
          scratchL[k] = prefixLeft![g];
          scratchR[k] = prefixRight![g];
        } else {
          const sIdx = (startFrame + (g - prefixLen)) * 2;
          scratchL[k] = pcm16In[sIdx] * inv32768;
          scratchR[k] = pcm16In[sIdx + 1] * inv32768;
        }
      }
      this.filterSubBlock(scratchL, scratchR, 0, count);
      this.mixSubBlockWav(
        relPos,
        count,
        pcm16Out,
        relPos * 6,
        view,
        dataOffset + relPos * 12,
        sumSq,
        numFrames,
        relPos,
        fadeStart,
        fadeLen,
        applyEndFade,
      );
    }

    return new Uint8Array(buffer);
  }
}

