import { FFFSType, FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';
import type {
  Ac3BitrateKbps,
  ChannelConfig,
  ChannelId,
  ConversionPhase,
  ConversionResult,
  ExportFormat,
  SpatialContainerFormat,
  UpmixProfile,
} from './audioTypes';
import {
  buildFfmpegChunkDecodeArgs,
  buildStereoWavHeaderBytes,
  computeAdaptiveChunkDurationSec,
  computeChunkWindows,
  isFastInputSeekFormat,
  parseAudioHeaderBytes,
} from './audioHeader';
import {
  buildFfmpegArgsForFormat,
  buildOutputFilename,
  computeEffectiveChannelGains,
  isValidAc3Bitstream,
  sanitizeInputExtension,
} from './channelMath';

import { createAbortError, isAbortError } from './backgroundConversion';

let ffmpegSingleton: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;
let conversionInFlight = false;

const TARGET_SAMPLE_RATE = 48000;
const CHUNK_DURATION_SEC = 20;
const MAX_DURATION_SEC_DESKTOP = 5400; // 90 minutes via streaming chunks
const MAX_DURATION_SEC_MOBILE = 3600; // 60 minutes on mobile devices
const MEMFS_FAST_WRITE_MAX_BYTES_DESKTOP = 32 * 1024 * 1024;
const MEMFS_FAST_WRITE_MAX_BYTES_MOBILE = 16 * 1024 * 1024;

function isLikelyMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

function yieldToEventLoop(): Promise<void> {
  if (typeof MessageChannel !== 'undefined') {
    return new Promise((resolve) => {
      const mc = new MessageChannel();
      mc.port1.onmessage = () => {
        mc.port1.close();
        mc.port2.close();
        resolve();
      };
      mc.port2.postMessage(null);
    });
  }
  return Promise.resolve();
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export interface ConvertOptions {
  sourceFile?: File | Blob;
  sourceBytes?: Uint8Array;
  durationSec?: number;
  sourceChannels?: number;
  sourceFilename: string;
  exportFormat?: ExportFormat;
  spatialContainer?: SpatialContainerFormat;
  orbitPeriodSec?: number;
  bitrateKbps: Ac3BitrateKbps;
  channels: ChannelConfig[];
  upmixProfile: UpmixProfile;
  signal?: AbortSignal;
  onPhaseChange?: (phase: ConversionPhase) => void;
  onProgress?: (percent: number, estimatedRemainingMs?: number | null) => void;
  onLog?: (line: string) => void;
}

class DspWorkerClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();

  constructor() {
    this.worker = new Worker(new URL('../workers/spatialDsp.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (event: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const { id, ok, result, error } = event.data;
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (ok) {
        entry.resolve(result);
      } else {
        entry.reject(new Error(error || 'Spatial DSP worker error'));
      }
    };
    this.worker.onerror = (err) => {
      const msg = err.message || 'Spatial DSP worker crashed';
      for (const [, entry] of this.pending) {
        entry.reject(new Error(msg));
      }
      this.pending.clear();
    };
  }

  private call<T>(type: string, payload?: unknown, transfer: Transferable[] = []): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
      });
      this.worker.postMessage(payload !== undefined ? { id, type, payload } : { id, type }, transfer);
    });
  }

  init(payload: {
    mode: '5.1' | '8d' | '5.1-8d';
    isDiscrete6Ch: boolean;
    effectiveGains: Record<ChannelId, number>;
    upmixProfile: UpmixProfile;
    sampleRate: number;
    orbitPeriodSec: number;
  }): Promise<void> {
    return this.call<void>('init', payload);
  }

  processChunk(
    wavBytes: Uint8Array,
    applyEndFade: boolean,
    emitRawStereoPcm = false,
    isLastChunk = true,
  ): Promise<{ outBuffer: ArrayBuffer; byteLength: number }> {
    const wavBuf =
      wavBytes.byteOffset === 0 && wavBytes.byteLength === wavBytes.buffer.byteLength
        ? (wavBytes.buffer as ArrayBuffer)
        : (wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength) as ArrayBuffer);

    return this.call<{ outBuffer: ArrayBuffer; byteLength: number }>(
      'processChunk',
      { wavBuffer: wavBuf, applyEndFade, emitRawStereoPcm, isLastChunk },
      [wavBuf],
    );
  }

  processFloatChunk(
    leftSlice: Float32Array,
    rightSlice: Float32Array,
    applyEndFade: boolean,
    emitRawStereoPcm = false,
    isLastChunk = true,
  ): Promise<{ outBuffer: ArrayBuffer; byteLength: number }> {
    const leftBuf =
      leftSlice.byteOffset === 0 && leftSlice.byteLength === leftSlice.buffer.byteLength
        ? (leftSlice.buffer as ArrayBuffer)
        : (leftSlice.buffer.slice(
            leftSlice.byteOffset,
            leftSlice.byteOffset + leftSlice.byteLength,
          ) as ArrayBuffer);
    const rightBuf =
      rightSlice.byteOffset === 0 && rightSlice.byteLength === rightSlice.buffer.byteLength
        ? (rightSlice.buffer as ArrayBuffer)
        : (rightSlice.buffer.slice(
            rightSlice.byteOffset,
            rightSlice.byteOffset + rightSlice.byteLength,
          ) as ArrayBuffer);

    return this.call<{ outBuffer: ArrayBuffer; byteLength: number }>(
      'processFloatChunk',
      { leftBuffer: leftBuf, rightBuffer: rightBuf, applyEndFade, emitRawStereoPcm, isLastChunk },
      [leftBuf, rightBuf],
    );
  }

  finish(): Promise<{ channelRms: Record<ChannelId, number> }> {
    return this.call<{ channelRms: Record<ChannelId, number> }>('finish');
  }

  terminate() {
    for (const [, entry] of this.pending) {
      entry.reject(createAbortError('Spatial DSP worker terminated'));
    }
    this.pending.clear();
    this.worker.terminate();
  }
}

function resetFfmpegWorker(): void {
  try {
    ffmpegSingleton?.terminate();
  } catch {
    // Ignore termination errors
  }
  ffmpegSingleton = null;
  loadPromise = null;
}

function isMemoryAllocationError(err: unknown): boolean {
  const msg = (err instanceof Error ? `${err.name} ${err.message}` : String(err)).toLowerCase();
  return (
    msg.includes('array buffer allocation failed') ||
    msg.includes('allocation failed') ||
    msg.includes('memory') ||
    msg.includes('oom') ||
    msg.includes('out of bounds') ||
    msg.includes('rangeerror')
  );
}

async function getLoadedFfmpeg(): Promise<FFmpeg> {
  if (ffmpegSingleton?.loaded) {
    return ffmpegSingleton;
  }
  if (loadPromise) {
    return loadPromise;
  }

  loadPromise = (async () => {
    const ffmpeg = new FFmpeg();
    const baseURL = `${window.location.origin}/ffmpeg`;
    console.info('[Surround X][FFmpeg] Loading local WASM core from', baseURL);

    const [coreURL, wasmURL] = await Promise.all([
      toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
      toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
    ]);

    await ffmpeg.load({ coreURL, wasmURL });
    ffmpegSingleton = ffmpeg;
    console.info('[Surround X][FFmpeg] Core initialized successfully');
    return ffmpeg;
  })();

  try {
    return await loadPromise;
  } catch (err) {
    loadPromise = null;
    ffmpegSingleton = null;
    throw err;
  }
}

/**
 * Quietly pre-loads and compiles the local FFmpeg WASM core in the background
 * when a track is selected so conversion starts immediately on click.
 */
export function warmupFfmpegEngine(): void {
  if (typeof window === 'undefined' || ffmpegSingleton?.loaded || loadPromise) {
    return;
  }
  void getLoadedFfmpeg().catch(() => undefined);
}

async function decodeStereoFastViaWebAudio(
  sourceBlob: Blob,
  targetSampleRate: number,
  requireStereoOrMono: boolean,
  maxDurationSec: number,
  signal?: AbortSignal,
): Promise<{ left: Float32Array; right: Float32Array; durationSec: number } | null> {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  let tempCtx: AudioContext | null = null;
  try {
    const encodedBuf = await raceWithAbort(sourceBlob.arrayBuffer(), signal);
    if (signal?.aborted) return null;

    tempCtx = new AudioCtx({ sampleRate: targetSampleRate });
    const decoded = await raceWithAbort(tempCtx.decodeAudioData(encodedBuf), signal);
    if (signal?.aborted) return null;

    if (requireStereoOrMono && decoded.numberOfChannels >= 6) {
      return null;
    }
    if (!Number.isFinite(decoded.duration) || decoded.duration <= 0 || decoded.duration > maxDurationSec) {
      return null;
    }

    let finalBuffer = decoded;
    if (decoded.sampleRate !== targetSampleRate && typeof OfflineAudioContext !== 'undefined') {
      const targetFrames = Math.max(1, Math.round(decoded.duration * targetSampleRate));
      const outChannels = decoded.numberOfChannels >= 2 ? 2 : 1;
      const offline = new OfflineAudioContext(outChannels, targetFrames, targetSampleRate);
      const srcNode = offline.createBufferSource();
      srcNode.buffer = decoded;
      srcNode.connect(offline.destination);
      srcNode.start(0);
      finalBuffer = await raceWithAbort(offline.startRendering(), signal);
      if (signal?.aborted) return null;
    }

    const left = finalBuffer.getChannelData(0);
    const right =
      finalBuffer.numberOfChannels >= 2
        ? finalBuffer.getChannelData(1)
        : new Float32Array(left);

    return {
      left,
      right,
      durationSec: finalBuffer.duration,
    };
  } catch {
    return null;
  } finally {
    if (tempCtx && tempCtx.state !== 'closed') {
      await tempCtx.close().catch(() => undefined);
    }
  }
}

function parseProbeMetadataFromLogs(lines: string[]): {
  durationSec: number | null;
  sourceChannels: number | null;
} {
  let durationSec: number | null = null;
  let sourceChannels: number | null = null;

  for (const line of lines) {
    const durMatch = line.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
    if (durMatch) {
      const h = Number(durMatch[1]);
      const m = Number(durMatch[2]);
      const s = Number(durMatch[3]);
      if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
        durationSec = h * 3600 + m * 60 + s;
      }
    }
    if (/Stream\s+#\d+:\d+.*Audio:/i.test(line)) {
      if (/\b5\.1|\b6 channels\b|\b7\.1/i.test(line)) {
        sourceChannels = 6;
      } else if (/\bmono\b|\b1 channels\b/i.test(line)) {
        sourceChannels = 1;
      } else if (/\bstereo\b|\b2 channels\b/i.test(line)) {
        sourceChannels = 2;
      }
    }
  }

  return { durationSec, sourceChannels };
}

function formatFriendlyError(err: unknown, recentLogs: string[]): string {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();

  if (lower.includes('sharedarraybuffer') || lower.includes('cross-origin')) {
    return 'Browser threading restriction detected. Please reload the page and try again.';
  }
  if (isMemoryAllocationError(err)) {
    return 'Browser memory or WebAssembly allocation limit reached on this device. Try a shorter track or close background tabs.';
  }
  if (lower.includes('invalid data') || lower.includes('could not find codec') || lower.includes('moov atom')) {
    return 'Unable to decode this audio container. Please verify the file is a valid MP3, WAV, FLAC, M4A, AAC, or OGG audio track.';
  }

  const errorLog = [...recentLogs]
    .reverse()
    .find((line) => /error|invalid|failed|unable|not found/i.test(line));

  if (errorLog) {
    return `Audio conversion failed: ${errorLog}`;
  }
  return rawMessage || 'Unexpected audio encoding error occurred. Check browser console for details.';
}

function getMimeTypeForExport(
  format: ExportFormat,
  spatialContainer: SpatialContainerFormat,
): string {
  switch (format) {
    case 'ac3':
    case '8d-51-ac3':
      return 'audio/ac3';
    case 'dts':
      return 'audio/vnd.dts';
    case 'flac':
      return 'audio/flac';
    case '8d-spatial':
      return spatialContainer === 'wav' ? 'audio/wav' : 'audio/mpeg';
  }
}

function getCodecLabel(
  format: ExportFormat,
  spatialContainer: SpatialContainerFormat,
  bitrateKbps: Ac3BitrateKbps,
): string {
  switch (format) {
    case 'ac3':
      return `${bitrateKbps} kbps AC3`;
    case '8d-51-ac3':
      return `${bitrateKbps} kbps 5.1 8D AC3`;
    case 'dts':
      return '768 kbps DTS';
    case 'flac':
      return 'Lossless FLAC';
    case '8d-spatial':
      return spatialContainer === 'wav' ? '8D Binaural WAV' : '320 kbps 8D MP3';
  }
}

export async function convertAudioToAc3(options: ConvertOptions): Promise<ConversionResult> {
  const {
    sourceFile,
    sourceBytes,
    durationSec = 0,
    sourceChannels = 2,
    sourceFilename,
    exportFormat = 'ac3',
    spatialContainer = 'mp3',
    orbitPeriodSec = 8.0,
    bitrateKbps,
    channels,
    upmixProfile,
    signal,
    onPhaseChange,
    onProgress,
    onLog,
  } = options;

  if (signal?.aborted) {
    throw createAbortError();
  }

  const hasValidFile = sourceFile && sourceFile.size > 0;
  const hasValidBytes = sourceBytes && sourceBytes.byteLength > 0;
  if (!hasValidFile && !hasValidBytes) {
    throw new Error('No audio source provided for conversion.');
  }
  if (conversionInFlight) {
    throw new Error('Another conversion is already in progress. Please wait for it to finish.');
  }

  conversionInFlight = true;
  const startedAt = performance.now();
  const recentLogs: string[] = [];
  const statusLogs: string[] = [];
  let highestProgress = -1;
  let lastProgressEmitAt = 0;

  const emitProgress = (pct: number, estimatedRemainingMs?: number | null) => {
    const clamped = Math.max(highestProgress, Math.min(100, Math.round(pct)));
    const now = performance.now();
    if (
      clamped === highestProgress &&
      (estimatedRemainingMs == null || now - lastProgressEmitAt < 400)
    ) {
      return;
    }
    highestProgress = clamped;
    lastProgressEmitAt = now;
    onProgress?.(clamped, estimatedRemainingMs);
  };

  const pushStatus = (line: string) => {
    statusLogs.push(line);
    onLog?.(line);
  };

  let ffmpeg: FFmpeg | null = null;
  let dspWorker: DspWorkerClient | null = null;
  let mountDir = '';
  let concatMountDir = '';
  let fallbackRawName = '';
  let runId = '';
  let outExt = '';
  const procSegmentFiles: string[] = [];
  const procSegmentBlobs: { name: string; blob: Blob }[] = [];
  const decSegmentBlobs = new Map<string, Blob>();
  const tempDecodeSegmentFiles: string[] = [];
  let probeLogs: string[] | null = null;
  let concatListFile = '';
  let virtualOutputName = '';
  let chunkDecWav = '';
  let chunkSegIn = '';
  let chunkSegOut = '';

  const ffmpegLogListener = ({ message }: { message: string }) => {
    if (recentLogs.length >= 48) recentLogs.shift();
    recentLogs.push(message);
    if (probeLogs && probeLogs.length < 240) {
      probeLogs.push(message);
    }
  };

  const attachFfmpegListeners = (instance: FFmpeg) => {
    instance.on('log', ffmpegLogListener);
  };

  const detachFfmpegListeners = (instance: FFmpeg | null) => {
    instance?.off('log', ffmpegLogListener);
  };

  let abortListener: (() => void) | null = null;

  const throwIfCancelled = () => {
    if (signal?.aborted) {
      throw createAbortError();
    }
  };

  try {
    abortListener = () => {
      try {
        dspWorker?.terminate();
      } catch {
        // Ignore worker termination error
      }
      resetFfmpegWorker();
    };
    signal?.addEventListener('abort', abortListener, { once: true });

    const is8dMode = exportFormat === '8d-spatial';
    const is51Rotating8d = exportFormat === '8d-51-ac3';
    const isAc3Output = exportFormat === 'ac3' || is51Rotating8d;
    const workerMode: '5.1' | '8d' | '5.1-8d' = is8dMode
      ? '8d'
      : is51Rotating8d
        ? '5.1-8d'
        : '5.1';
    const is8dWavDirect = is8dMode && spatialContainer === 'wav';
    const mobileDevice = isLikelyMobileDevice();
    const maxDurationSec = mobileDevice ? MAX_DURATION_SEC_MOBILE : MAX_DURATION_SEC_DESKTOP;
    const fastWebAudioMaxBytes = mobileDevice ? 14 * 1024 * 1024 : 36 * 1024 * 1024;
    const fastWebAudioMaxDurationSec = mobileDevice ? 240 : 900;

    const fileToMount =
      sourceFile instanceof File
        ? sourceFile
        : sourceFile instanceof Blob
          ? sourceFile
          : new Blob([sourceBytes as unknown as BlobPart]);
    const ext = sanitizeInputExtension(sourceFilename);
    outExt = exportFormat === 'dts' ? 'dts' : exportFormat === 'flac' ? 'flac' : 'ac3';
    runId = Date.now().toString(36);

    const alwaysNativeBitstream = ext === 'ac3' || ext === 'dts';
    const isVideoContainer =
      ext === 'mp4' ||
      ext === 'mov' ||
      ext === 'mkv' ||
      ext === 'webm' ||
      ext === 'm4v';
    const skipWebAudioForHeavyContainer =
      (ext === 'wav' && fileToMount.size > 18 * 1024 * 1024) ||
      (isVideoContainer && fileToMount.size > 14 * 1024 * 1024);
    const canTryFastDecode =
      fileToMount.size > 0 &&
      fileToMount.size <= fastWebAudioMaxBytes &&
      !skipWebAudioForHeavyContainer &&
      (durationSec <= 0 || durationSec <= fastWebAudioMaxDurationSec) &&
      (is8dMode || is51Rotating8d || (sourceChannels < 6 && !alwaysNativeBitstream));

    onPhaseChange?.('loading-engine');
    emitProgress(4);
    pushStatus(
      canTryFastDecode
        ? `Initializing fast decoder & ${is51Rotating8d ? '5.1 8D AC3' : exportFormat.toUpperCase()} worker...`
        : exportFormat === '8d-spatial'
          ? 'Initializing streaming WASM decoder & 8D DSP worker...'
          : is51Rotating8d
            ? 'Initializing streaming WASM decoder & 5.1 8D Rotating AC3 worker...'
            : `Initializing zero-copy WASM & ${exportFormat.toUpperCase()} streaming worker...`,
    );

    dspWorker = new DspWorkerClient();
    const fastDecodePromise = canTryFastDecode
      ? decodeStereoFastViaWebAudio(
          fileToMount,
          TARGET_SAMPLE_RATE,
          !is8dMode,
          fastWebAudioMaxDurationSec,
          signal,
        )
      : Promise.resolve(null);
    const ffmpegPromise =
      is8dWavDirect && canTryFastDecode
        ? Promise.resolve(null)
        : raceWithAbort(getLoadedFfmpeg(), signal);

    const [fastAudioInitial, loadedFfmpeg] = await Promise.all([fastDecodePromise, ffmpegPromise]);
    let fastAudio = fastAudioInitial;
    throwIfCancelled();

    if (loadedFfmpeg) {
      ffmpeg = loadedFfmpeg;
      attachFfmpegListeners(ffmpeg);
    } else if (!fastAudio) {
      ffmpeg = await raceWithAbort(getLoadedFfmpeg(), signal);
      throwIfCancelled();
      attachFfmpegListeners(ffmpeg);
    }

    onPhaseChange?.('preparing-audio');
    emitProgress(12);

    const outputBlobParts: BlobPart[] = [];
    let outputByteSize = 0;
    let totalRawPcmBytes = 0;
    let encodedBlockCount = 0;

    let useSeamlessConcat = false;
    let useDirectWavIntermediateBlobs = false;
    let seamlessExpectedBlocks = 1;
    let resolvedEffectiveDurationSec = durationSec > 0 ? durationSec : 60;

    const encodeProcessedBlock = async (
      processedBytes: Uint8Array,
      blockIndex: number,
    ): Promise<void> => {
      throwIfCancelled();
      if (is8dWavDirect) {
        outputBlobParts.push(new Blob([processedBytes as unknown as BlobPart]));
        totalRawPcmBytes += processedBytes.byteLength;
        encodedBlockCount++;
        return;
      }

      if (useSeamlessConcat && useDirectWavIntermediateBlobs) {
        const segWavName = `proc_${runId}_${String(blockIndex).padStart(3, '0')}.wav`;
        procSegmentBlobs.push({
          name: segWavName,
          blob: new Blob([processedBytes as unknown as BlobPart], { type: 'audio/wav' }),
        });
        encodedBlockCount++;
        return;
      }

      if (!ffmpeg) {
        ffmpeg = await raceWithAbort(getLoadedFfmpeg(), signal);
        attachFfmpegListeners(ffmpeg);
      }

      if (useSeamlessConcat) {
        await ffmpeg.writeFile(chunkSegIn, processedBytes, { signal });
        const segFlacName = `proc_${runId}_${String(blockIndex).padStart(3, '0')}.flac`;
        const encExit = await ffmpeg.exec(
          [
            '-y',
            '-nostats',
            '-loglevel',
            'error',
            '-i',
            chunkSegIn,
            '-vn',
            '-c:a',
            'flac',
            '-compression_level',
            exportFormat === 'flac' ? '1' : '0',
            '-ar',
            String(TARGET_SAMPLE_RATE),
            '-ac',
            is8dMode ? '2' : '6',
            segFlacName,
          ],
          -1,
          { signal },
        );
        await ffmpeg.deleteFile(chunkSegIn).catch(() => undefined);

        if (encExit !== 0) {
          throw new Error(`FFmpeg lossless segment encoder returned exit code (${encExit}).`);
        }
        const segFlacBytes = await ffmpeg.readFile(segFlacName, 'binary', { signal });
        await ffmpeg.deleteFile(segFlacName).catch(() => undefined);
        if (!(segFlacBytes instanceof Uint8Array) || segFlacBytes.byteLength === 0) {
          throw new Error('FFmpeg produced an empty lossless audio segment.');
        }
        procSegmentBlobs.push({
          name: segFlacName,
          blob: new Blob([segFlacBytes as unknown as BlobPart], { type: 'audio/flac' }),
        });
        encodedBlockCount++;
        return;
      }

      if (is8dMode) {
        await ffmpeg.writeFile(chunkSegIn, processedBytes, { signal });
        const encExit = await ffmpeg.exec(
          [
            '-y',
            '-nostats',
            '-loglevel',
            'error',
            '-i',
            chunkSegIn,
            '-vn',
            '-c:a',
            'libmp3lame',
            '-b:a',
            '320k',
            '-compression_level',
            '5',
            '-ar',
            String(TARGET_SAMPLE_RATE),
            '-ac',
            '2',
            chunkSegOut,
          ],
          -1,
          { signal },
        );
        await ffmpeg.deleteFile(chunkSegIn).catch(() => undefined);

        if (encExit !== 0) {
          throw new Error(`FFmpeg 8D MP3 segment encoder returned exit code (${encExit}).`);
        }

        const mp3Seg = await ffmpeg.readFile(chunkSegOut, 'binary', { signal });
        await ffmpeg.deleteFile(chunkSegOut).catch(() => undefined);
        if (!(mp3Seg instanceof Uint8Array) || mp3Seg.byteLength === 0) {
          throw new Error('FFmpeg produced an empty 8D MP3 segment.');
        }
        outputBlobParts.push(mp3Seg as unknown as BlobPart);
        outputByteSize += mp3Seg.byteLength;
        encodedBlockCount++;
        return;
      }

      // Single-block 5.1 AC3 / DTS direct encode
      await ffmpeg.writeFile(chunkSegIn, processedBytes, { signal });
      const encArgs = [
        '-nostats',
        '-loglevel',
        'error',
        ...buildFfmpegArgsForFormat(chunkSegIn, chunkSegOut, exportFormat, {
          bitrateKbps,
        }),
      ];
      const encExit = await ffmpeg.exec(encArgs, -1, { signal });
      await ffmpeg.deleteFile(chunkSegIn).catch(() => undefined);

      if (encExit !== 0) {
        throw new Error(`FFmpeg ${exportFormat.toUpperCase()} encoder failed (exit ${encExit}).`);
      }

      const segOutBytes = await ffmpeg.readFile(chunkSegOut, 'binary', { signal });
      await ffmpeg.deleteFile(chunkSegOut).catch(() => undefined);

      if (!(segOutBytes instanceof Uint8Array) || segOutBytes.byteLength === 0) {
        throw new Error(`FFmpeg produced an empty ${exportFormat.toUpperCase()} segment.`);
      }
      if (encodedBlockCount === 0 && isAc3Output && !isValidAc3Bitstream(segOutBytes)) {
        throw new Error('Output stream failed Dolby Digital AC3 syncword verification.');
      }

      outputBlobParts.push(segOutBytes as unknown as BlobPart);
      outputByteSize += segOutBytes.byteLength;
      encodedBlockCount++;
    };

    if (fastAudio) {
      const resolvedDurationSec = fastAudio.durationSec;
      resolvedEffectiveDurationSec = Math.min(maxDurationSec, resolvedDurationSec);
      const totalFrames = Math.min(
        fastAudio.left.length,
        fastAudio.right.length,
        maxDurationSec * TARGET_SAMPLE_RATE,
      );
      const effectiveGains = computeEffectiveChannelGains(channels);
      const chunkDurationSec = computeAdaptiveChunkDurationSec(
        fileToMount.size,
        resolvedDurationSec,
        false,
        mobileDevice,
      );
      const chunkFrames = Math.max(4096, Math.round(chunkDurationSec * TARGET_SAMPLE_RATE));
      const totalChunks = Math.max(1, Math.ceil(totalFrames / chunkFrames));

      pushStatus(
        `Fast-decoded ${(fileToMount.size / (1024 * 1024)).toFixed(1)} MB (${resolvedDurationSec.toFixed(1)}s @ 48 kHz) · ${totalChunks} ${totalChunks === 1 ? 'block' : 'blocks'}`,
      );

      await raceWithAbort(
        dspWorker.init({
          mode: workerMode,
          isDiscrete6Ch: false,
          effectiveGains,
          upmixProfile,
          sampleRate: TARGET_SAMPLE_RATE,
          orbitPeriodSec,
        }),
        signal,
      );

      emitProgress(20);

      if (is8dMode) {
        onPhaseChange?.('processing-8d');
      } else if (isAc3Output) {
        onPhaseChange?.('encoding-ac3');
      } else {
        onPhaseChange?.('encoding-output');
      }

      chunkSegIn = `seg_in_${runId}.wav`;
      chunkSegOut = `seg_out_${runId}.${is8dMode ? 'mp3' : outExt}`;
      seamlessExpectedBlocks = totalChunks;
      useSeamlessConcat = !is8dWavDirect && (exportFormat === 'flac' || totalChunks > 1);
      const estFastPcmBytes = resolvedDurationSec * TARGET_SAMPLE_RATE * (is8dMode ? 4 : 12);
      useDirectWavIntermediateBlobs =
        useSeamlessConcat &&
        exportFormat !== 'flac' &&
        estFastPcmBytes <= (mobileDevice ? 260 * 1024 * 1024 : 1300 * 1024 * 1024);

      const startFastChunkDsp = (chunkIdx: number) => {
        const startFrame = chunkIdx * chunkFrames;
        const endFrame = Math.min(totalFrames, startFrame + chunkFrames);
        const isLast = chunkIdx === totalChunks - 1;
        const shouldFadeEnd = isLast && resolvedDurationSec >= maxDurationSec - 1;
        return dspWorker!.processFloatChunk(
          fastAudio!.left.subarray(startFrame, endFrame),
          fastAudio!.right.subarray(startFrame, endFrame),
          shouldFadeEnd,
          is8dWavDirect,
          isLast,
        );
      };

      const progressSpan = useSeamlessConcat ? 64 : 74;
      let emaBlockMs = 0;
      let pendingDspPromise: Promise<{ outBuffer: ArrayBuffer; byteLength: number }> | null =
        startFastChunkDsp(0);

      for (let i = 0; i < totalChunks; i++) {
        throwIfCancelled();
        const blockStart = performance.now();
        const workerRes = await raceWithAbort(pendingDspPromise!, signal);
        pendingDspPromise = i + 1 < totalChunks ? startFastChunkDsp(i + 1) : null;

        if (workerRes.byteLength === 0) {
          if (i < totalChunks - 1 || encodedBlockCount > 0) {
            continue;
          }
          throw new Error('Spatial DSP worker returned an empty audio block.');
        }

        const processedBytes = new Uint8Array(workerRes.outBuffer, 0, workerRes.byteLength);
        await encodeProcessedBlock(processedBytes, i);

        const blockElapsed = performance.now() - blockStart;
        emaBlockMs = emaBlockMs === 0 ? blockElapsed : emaBlockMs * 0.65 + blockElapsed * 0.35;
        const remainingBlocks = totalChunks - (i + 1);
        const tailMs = useSeamlessConcat ? 1400 : 0;
        const estRemainingMs =
          remainingBlocks > 0 ? Math.max(500, Math.round(emaBlockMs * remainingBlocks + tailMs)) : tailMs;

        emitProgress(20 + ((i + 1) / totalChunks) * progressSpan, estRemainingMs);
        await yieldToEventLoop();
      }
      fastAudio = null;
      throwIfCancelled();
    } else {
      if (!ffmpeg) {
        ffmpeg = await raceWithAbort(getLoadedFfmpeg(), signal);
        throwIfCancelled();
        attachFfmpegListeners(ffmpeg);
      }

      let inputPath = '';
      const workerMountPath = `/in_${runId}`;
      const safeMountFileName = `src_${runId}.${ext}`;
      let mountedViaWorkerFs = false;

      // Zero-FFmpeg direct PCM16 slice check for heavy 48 kHz stereo WAV files
      let directWavInfo: { dataOffset: number; dataSize: number } | null = null;
      if (ext === 'wav' && fileToMount.size >= 48) {
        try {
          const hdrSlice = new Uint8Array(
            await raceWithAbort(fileToMount.slice(0, Math.min(fileToMount.size, 8192)).arrayBuffer(), signal),
          );
          const parsedWav = parseAudioHeaderBytes(hdrSlice, sourceFilename, fileToMount.size);
          if (
            parsedWav.isPcm16Stereo48kWav &&
            parsedWav.dataOffset !== undefined &&
            parsedWav.dataSize !== undefined
          ) {
            directWavInfo = {
              dataOffset: parsedWav.dataOffset,
              dataSize: parsedWav.dataSize,
            };
          }
        } catch {
          directWavInfo = null;
        }
      }

      if (!directWavInfo) {
        const memfsFastLimit = mobileDevice
          ? MEMFS_FAST_WRITE_MAX_BYTES_MOBILE
          : MEMFS_FAST_WRITE_MAX_BYTES_DESKTOP;
        if (fileToMount.size <= memfsFastLimit) {
          try {
            fallbackRawName = `raw_${runId}.${ext}`;
            const memBytes = sourceBytes
              ? sourceBytes.slice()
              : new Uint8Array(await raceWithAbort(fileToMount.arrayBuffer(), signal));
            await ffmpeg.writeFile(fallbackRawName, memBytes, { signal });
            inputPath = fallbackRawName;
            pushStatus(
              `Loaded ${(fileToMount.size / (1024 * 1024)).toFixed(1)} MB directly into WASM MEMFS for high-speed decoding`,
            );
          } catch (memWriteErr) {
            if (isAbortError(memWriteErr) || signal?.aborted) throw createAbortError();
            fallbackRawName = '';
          }
        }

        if (!inputPath) {
          try {
            await ffmpeg.createDir(workerMountPath, { signal });
            await ffmpeg.mount(
              FFFSType.WORKERFS,
              { blobs: [{ name: safeMountFileName, data: fileToMount }] },
              workerMountPath,
            );
            inputPath = `${workerMountPath}/${safeMountFileName}`;
            mountDir = workerMountPath;
            mountedViaWorkerFs = true;
            pushStatus(
              `Mounted ${(fileToMount.size / (1024 * 1024)).toFixed(1)} MB via zero-copy WORKERFS stream`,
            );
          } catch (mountErr) {
            console.warn('[Surround X][WORKERFS] Falling back to MEMFS write:', mountErr);
            fallbackRawName = `raw_${runId}.${ext}`;
            const bytesToWrite = sourceBytes
              ? sourceBytes.slice()
              : new Uint8Array(await raceWithAbort(fileToMount.arrayBuffer(), signal));
            await ffmpeg.writeFile(fallbackRawName, bytesToWrite, { signal });
            inputPath = fallbackRawName;
          }
        }
      }

      // Probe stream metadata if browser metadata duration wasn't already resolved
      let resolvedDurationSec = directWavInfo
        ? directWavInfo.dataSize / (TARGET_SAMPLE_RATE * 4)
        : durationSec;
      let resolvedSourceChannels = directWavInfo ? 2 : sourceChannels;
      if (resolvedDurationSec <= 0 && inputPath) {
        probeLogs = [];
        try {
          await ffmpeg.exec(['-i', inputPath], -1, { signal }).catch(() => 1);
          throwIfCancelled();
          const probed = parseProbeMetadataFromLogs(probeLogs);
          if (probed.durationSec && probed.durationSec > 0) {
            resolvedDurationSec = probed.durationSec;
          }
          if (probed.sourceChannels && probed.sourceChannels > 0) {
            resolvedSourceChannels = probed.sourceChannels;
          }
        } finally {
          probeLogs = null;
        }
      }
      if (resolvedDurationSec <= 0) {
        resolvedDurationSec = CHUNK_DURATION_SEC;
      }

      const effectiveDurationSec = Math.min(maxDurationSec, resolvedDurationSec);
      resolvedEffectiveDurationSec = effectiveDurationSec;
      const isDiscrete6Ch = !is8dMode && !is51Rotating8d && resolvedSourceChannels >= 6;
      const decodeChannels = isDiscrete6Ch ? 6 : 2;
      const adaptiveChunkSec = computeAdaptiveChunkDurationSec(
        fileToMount.size,
        effectiveDurationSec,
        isDiscrete6Ch,
        mobileDevice,
      );
      const windows = computeChunkWindows(
        effectiveDurationSec,
        adaptiveChunkSec,
        maxDurationSec,
      );
      const effectiveGains = computeEffectiveChannelGains(channels);

      await raceWithAbort(
        dspWorker.init({
          mode: workerMode,
          isDiscrete6Ch,
          effectiveGains,
          upmixProfile,
          sampleRate: TARGET_SAMPLE_RATE,
          orbitPeriodSec,
        }),
        signal,
      );

      chunkDecWav = `dec_${runId}.wav`;
      chunkSegIn = `seg_in_${runId}.wav`;
      chunkSegOut = `seg_out_${runId}.${is8dMode ? 'mp3' : outExt}`;

      const estOutPcmBytes = effectiveDurationSec * TARGET_SAMPLE_RATE * (is8dMode ? 4 : 12);
      const maxDirectWavOutBytes = mobileDevice ? 260 * 1024 * 1024 : 1300 * 1024 * 1024;
      useDirectWavIntermediateBlobs = exportFormat !== 'flac' && estOutPcmBytes <= maxDirectWavOutBytes;

      const useLinearSegmentedPass = !directWavInfo && windows.length > 1 && !isFastInputSeekFormat(ext);

      if (useLinearSegmentedPass) {
        // O(N) linear single-pass demux/decode into compact segments (eliminates O(N^2) output seeking)
        const estStereoPcmBytes = effectiveDurationSec * TARGET_SAMPLE_RATE * 4;
        const useFlacSegments =
          isDiscrete6Ch ||
          estStereoPcmBytes > (mobileDevice ? 80 * 1024 * 1024 : 160 * 1024 * 1024);
        const segExt = useFlacSegments ? 'flac' : 'wav';
        const segPrefix = `segdec_${runId}_`;
        const segPattern = `${segPrefix}%03d.${segExt}`;

        pushStatus(
          `Decoding ${Math.round(effectiveDurationSec)}s ${ext.toUpperCase()} linearly (${adaptiveChunkSec}s ${useFlacSegments ? 'FLAC-0' : 'fast PCM'} segments · ${decodeChannels}ch @ 48 kHz)...`,
        );
        emitProgress(15);

        const segPassStart = performance.now();
        const segProgressListener = ({ progress, time }: { progress?: number; time?: number }) => {
          let frac = 0;
          if (typeof time === 'number' && Number.isFinite(time) && time > 0) {
            frac = Math.min(1, time / 1_000_000 / Math.max(1, effectiveDurationSec));
          } else if (typeof progress === 'number' && Number.isFinite(progress) && progress > 0 && progress <= 1) {
            frac = progress;
          }
          if (frac > 0.02) {
            const elapsedSeg = performance.now() - segPassStart;
            const estDecodeRemMs = (elapsedSeg / frac) * (1 - frac);
            const estEncodeMs = Math.max(2000, elapsedSeg * (is8dWavDirect ? 0.5 : 1.4));
            emitProgress(15 + frac * 19, Math.round(estDecodeRemMs + estEncodeMs));
          }
        };

        ffmpeg.on('progress', segProgressListener);
        let segExit = 0;
        try {
          const segArgs = [
            '-y',
            '-i',
            inputPath,
            '-vn',
            '-sn',
            '-dn',
            '-t',
            String(Math.ceil(effectiveDurationSec) + 2),
            '-ar',
            String(TARGET_SAMPLE_RATE),
            '-ac',
            String(decodeChannels),
            '-c:a',
            useFlacSegments ? 'flac' : 'pcm_s16le',
            ...(useFlacSegments ? ['-compression_level', '0'] : []),
            '-f',
            'segment',
            '-segment_time',
            String(adaptiveChunkSec),
            '-reset_timestamps',
            '1',
            segPattern,
          ];
          segExit = await ffmpeg.exec(segArgs, -1, { signal });
        } finally {
          ffmpeg.off('progress', segProgressListener);
        }
        throwIfCancelled();

        // Free source file immediately after single-pass decode to minimize peak MEMFS usage
        if (fallbackRawName) {
          await ffmpeg.deleteFile(fallbackRawName).catch(() => undefined);
          fallbackRawName = '';
        }
        if (mountDir) {
          await ffmpeg.unmount(mountDir).catch(() => undefined);
          await ffmpeg.deleteDir(mountDir).catch(() => undefined);
          mountDir = '';
        }

        if (segExit !== 0) {
          throw new Error(`FFmpeg could not decode input audio container (exit code ${segExit}).`);
        }

        const dirEntries = await ffmpeg.listDir('.', { signal });
        const segFiles = dirEntries
          .filter((entry) => !entry.isDir && entry.name.startsWith(segPrefix))
          .map((entry) => entry.name)
          .sort();
        tempDecodeSegmentFiles.push(...segFiles);

        if (segFiles.length === 0) {
          throw new Error('FFmpeg linear decoder produced no audio segments.');
        }

        // Evict decode segments out of 32-bit WASM MEMFS into browser Blobs before DSP/encode
        // so decode and encode memory footprints never stack inside WebAssembly.Memory.
        if (segFiles.length > 2) {
          for (const segName of segFiles) {
            throwIfCancelled();
            const bytes = await ffmpeg.readFile(segName, 'binary', { signal });
            await ffmpeg.deleteFile(segName).catch(() => undefined);
            if (bytes instanceof Uint8Array && bytes.byteLength > 0) {
              decSegmentBlobs.set(segName, new Blob([bytes as unknown as BlobPart]));
            }
          }
        }

        if (is8dMode) {
          onPhaseChange?.('processing-8d');
        } else if (isAc3Output) {
          onPhaseChange?.('encoding-ac3');
        } else {
          onPhaseChange?.('encoding-output');
        }
        emitProgress(35);

        seamlessExpectedBlocks = segFiles.length;
        useSeamlessConcat = !is8dWavDirect && (exportFormat === 'flac' || segFiles.length > 1);
        const progressSpan = useSeamlessConcat ? 50 : 60;
        let emaStepMs = 0;
        let prevProcessedBytes: Uint8Array | null = null;
        let prevIdx = -1;

        for (let i = 0; i < segFiles.length; i++) {
          throwIfCancelled();
          const stepStart = performance.now();
          const segName = segFiles[i];
          const isLast = i === segFiles.length - 1;
          const evictedBlob = decSegmentBlobs.get(segName);
          if (evictedBlob) {
            decSegmentBlobs.delete(segName);
          }

          let rawWavBytes: Uint8Array;
          if (useFlacSegments) {
            if (evictedBlob) {
              const evictedArr = new Uint8Array(
                await raceWithAbort(evictedBlob.arrayBuffer(), signal),
              );
              await ffmpeg.writeFile(segName, evictedArr, { signal });
            }
            const decExit = await ffmpeg.exec(
              [
                '-y',
                '-nostats',
                '-loglevel',
                'error',
                '-i',
                segName,
                '-ar',
                String(TARGET_SAMPLE_RATE),
                '-ac',
                String(decodeChannels),
                '-c:a',
                'pcm_s16le',
                chunkDecWav,
              ],
              -1,
              { signal },
            );
            await ffmpeg.deleteFile(segName).catch(() => undefined);
            if (decExit !== 0) {
              throw new Error(`FFmpeg intermediate segment decode failed (exit code ${decExit}).`);
            }
            const readRes = await ffmpeg.readFile(chunkDecWav, 'binary', { signal });
            await ffmpeg.deleteFile(chunkDecWav).catch(() => undefined);
            if (!(readRes instanceof Uint8Array) || readRes.byteLength <= 44) {
              if (i === 0) {
                throw new Error('FFmpeg produced an empty intermediate PCM stream.');
              }
              rawWavBytes = new Uint8Array(0);
            } else {
              rawWavBytes = readRes;
            }
          } else {
            const readRes = evictedBlob
              ? new Uint8Array(await raceWithAbort(evictedBlob.arrayBuffer(), signal))
              : await ffmpeg.readFile(segName, 'binary', { signal });
            if (!evictedBlob) {
              await ffmpeg.deleteFile(segName).catch(() => undefined);
            }
            if (!(readRes instanceof Uint8Array) || readRes.byteLength <= 44) {
              if (i === 0) {
                throw new Error('FFmpeg produced an empty intermediate PCM stream.');
              }
              rawWavBytes = new Uint8Array(0);
            } else {
              rawWavBytes = readRes;
            }
          }

          const shouldFadeEnd = isLast && resolvedDurationSec >= maxDurationSec - 1;
          const emitRawPcm = is8dMode && spatialContainer === 'wav';

          // Overlap DSP worker on segment i concurrently with FFmpeg encoding of segment i-1
          const currentDspPromise = dspWorker.processChunk(
            rawWavBytes,
            shouldFadeEnd,
            emitRawPcm,
            isLast,
          );
          const prevEncodePromise: Promise<void> = prevProcessedBytes
            ? encodeProcessedBlock(prevProcessedBytes, prevIdx)
            : Promise.resolve();

          const [, workerRes]: [void, { outBuffer: ArrayBuffer; byteLength: number }] =
            await raceWithAbort(Promise.all([prevEncodePromise, currentDspPromise]), signal);
          prevProcessedBytes = null;

          if (workerRes.byteLength > 0) {
            prevProcessedBytes = new Uint8Array(workerRes.outBuffer, 0, workerRes.byteLength);
            prevIdx = i;
          } else if (isLast && encodedBlockCount === 0) {
            throw new Error('Spatial DSP worker returned an empty audio block.');
          }

          const stepElapsed = performance.now() - stepStart;
          emaStepMs = emaStepMs === 0 ? stepElapsed : emaStepMs * 0.65 + stepElapsed * 0.35;
          const remainingSteps = segFiles.length - (i + 1);
          const tailMs = (prevProcessedBytes ? emaStepMs : 0) + (exportFormat === 'flac' ? 1200 : 0);
          const estRemainingMs = Math.max(500, Math.round(emaStepMs * remainingSteps + tailMs));

          emitProgress(35 + ((i + 0.5) / segFiles.length) * progressSpan, estRemainingMs);
          await yieldToEventLoop();
        }

        if (prevProcessedBytes) {
          await encodeProcessedBlock(prevProcessedBytes, prevIdx);
          prevProcessedBytes = null;
        }
        const tailAssemblyEtaMs = useSeamlessConcat
          ? Math.max(1200, Math.round(effectiveDurationSec * (is8dMode ? 22 : exportFormat === 'dts' ? 45 : 28)))
          : 0;
        emitProgress(35 + progressSpan, tailAssemblyEtaMs);
        throwIfCancelled();
      } else {
        // O(1) direct WAV slice or O(1) FFmpeg input-seek path (WAV / FLAC / AIFF) or single-block short stream
        pushStatus(
          directWavInfo
            ? `Direct PCM streaming ${windows.length} ${windows.length === 1 ? 'block' : 'blocks'} (${Math.round(effectiveDurationSec)}s · zero-decode fast path)`
            : `Streaming ${windows.length} ${windows.length === 1 ? 'block' : 'blocks'} (${Math.round(effectiveDurationSec)}s · ${decodeChannels}ch @ 48 kHz)${mountedViaWorkerFs ? ' [WORKERFS]' : ' [MEMFS]'}`,
        );
        emitProgress(16);

        if (is8dMode) {
          onPhaseChange?.('processing-8d');
        } else if (isAc3Output) {
          onPhaseChange?.('encoding-ac3');
        } else {
          onPhaseChange?.('encoding-output');
        }

        seamlessExpectedBlocks = windows.length;
        useSeamlessConcat = !is8dWavDirect && (exportFormat === 'flac' || windows.length > 1);
        const progressSpan = useSeamlessConcat ? 68 : 78;
        let emaStepMs = 0;
        let prevProcessedBytes: Uint8Array | null = null;
        let prevIdx = -1;

        for (let i = 0; i < windows.length; i++) {
          throwIfCancelled();
          const stepStart = performance.now();
          const win = windows[i];
          const isLast = i === windows.length - 1;
          const decodeDur = isLast ? win.durationSec + 8 : win.durationSec;

          let rawWavBytes: Uint8Array;
          if (directWavInfo) {
            const dataEnd = directWavInfo.dataOffset + directWavInfo.dataSize;
            const byteStart =
              directWavInfo.dataOffset + Math.round(win.startSec * TARGET_SAMPLE_RATE) * 4;
            const sliceLen = isLast
              ? Math.max(0, dataEnd - byteStart)
              : Math.min(
                  Math.max(0, dataEnd - byteStart),
                  Math.round(win.durationSec * TARGET_SAMPLE_RATE) * 4,
                );
            const alignedLen = sliceLen - (sliceLen % 4);
            if (alignedLen <= 0) {
              if (i > 0) {
                if (prevProcessedBytes) {
                  await encodeProcessedBlock(prevProcessedBytes, prevIdx);
                  prevProcessedBytes = null;
                }
                break;
              }
              throw new Error('WAV file contains no readable PCM frames.');
            }
            const pcmBuf = await raceWithAbort(
              fileToMount.slice(byteStart, byteStart + alignedLen).arrayBuffer(),
              signal,
            );
            const hdr = buildStereoWavHeaderBytes(alignedLen, TARGET_SAMPLE_RATE);
            const wavChunk = new Uint8Array(44 + alignedLen);
            wavChunk.set(hdr, 0);
            wavChunk.set(new Uint8Array(pcmBuf), 44);
            rawWavBytes = wavChunk;
          } else {
            const decArgs = buildFfmpegChunkDecodeArgs({
              inputPath,
              outputWavPath: chunkDecWav,
              startSec: win.startSec,
              durationSec: decodeDur,
              targetSampleRate: TARGET_SAMPLE_RATE,
              decodeChannels,
              inputExt: ext,
            });

            const decExit = await ffmpeg.exec(decArgs, -1, { signal });
            if (decExit !== 0) {
              if (i > 0) {
                await ffmpeg.deleteFile(chunkDecWav).catch(() => undefined);
                break;
              }
              throw new Error(`FFmpeg could not decode input audio container (exit code ${decExit}).`);
            }

            const readWav = await ffmpeg.readFile(chunkDecWav, 'binary', { signal });
            await ffmpeg.deleteFile(chunkDecWav).catch(() => undefined);

            if (!(readWav instanceof Uint8Array) || readWav.byteLength <= 44) {
              if (i > 0) {
                if (prevProcessedBytes) {
                  await encodeProcessedBlock(prevProcessedBytes, prevIdx);
                  prevProcessedBytes = null;
                }
                break;
              }
              throw new Error('FFmpeg produced an empty intermediate PCM stream.');
            }
            rawWavBytes = readWav;
          }

          const shouldFadeEnd = isLast && resolvedDurationSec >= maxDurationSec - 1;
          const emitRawPcm = is8dMode && spatialContainer === 'wav';

          // Overlap DSP worker on block i concurrently with FFmpeg encoding of block i-1
          const currentDspPromise = dspWorker.processChunk(
            rawWavBytes,
            shouldFadeEnd,
            emitRawPcm,
            isLast,
          );
          const prevEncodePromise: Promise<void> = prevProcessedBytes
            ? encodeProcessedBlock(prevProcessedBytes, prevIdx)
            : Promise.resolve();

          const [, workerRes]: [void, { outBuffer: ArrayBuffer; byteLength: number }] =
            await raceWithAbort(Promise.all([prevEncodePromise, currentDspPromise]), signal);
          prevProcessedBytes = null;

          if (workerRes.byteLength > 0) {
            prevProcessedBytes = new Uint8Array(workerRes.outBuffer, 0, workerRes.byteLength);
            prevIdx = i;
          } else if (isLast && encodedBlockCount === 0) {
            throw new Error('Spatial DSP worker returned an empty audio block.');
          }

          const stepElapsed = performance.now() - stepStart;
          emaStepMs = emaStepMs === 0 ? stepElapsed : emaStepMs * 0.65 + stepElapsed * 0.35;
          const remainingSteps = windows.length - (i + 1);
          const tailMs = (prevProcessedBytes ? emaStepMs : 0) + (exportFormat === 'flac' ? 1200 : 0);
          const estRemainingMs = Math.max(500, Math.round(emaStepMs * remainingSteps + tailMs));

          emitProgress(16 + ((i + 0.5) / windows.length) * progressSpan, estRemainingMs);
          await yieldToEventLoop();
        }

        if (prevProcessedBytes) {
          await encodeProcessedBlock(prevProcessedBytes, prevIdx);
          prevProcessedBytes = null;
        }
        const tailAssemblyEtaMs = useSeamlessConcat
          ? Math.max(1200, Math.round(effectiveDurationSec * (is8dMode ? 22 : exportFormat === 'dts' ? 45 : 28)))
          : 0;
        emitProgress(16 + progressSpan, tailAssemblyEtaMs);
        throwIfCancelled();
      }
    }

    if (encodedBlockCount === 0) {
      throw new Error('Conversion finished without producing any encoded audio blocks.');
    }

    onPhaseChange?.('encoding-output');

    if (useSeamlessConcat) {
      if (!ffmpeg) {
        ffmpeg = await raceWithAbort(getLoadedFfmpeg(), signal);
        attachFfmpegListeners(ffmpeg);
      }
      // Unmount source input before final assembly to maximize available WASM resources
      if (fallbackRawName) {
        await ffmpeg.deleteFile(fallbackRawName).catch(() => undefined);
        fallbackRawName = '';
      }
      if (mountDir) {
        await ffmpeg.unmount(mountDir).catch(() => undefined);
        await ffmpeg.deleteDir(mountDir).catch(() => undefined);
        mountDir = '';
      }

      if (procSegmentBlobs.length === 0) {
        throw new Error(`FFmpeg finished without writing any ${exportFormat.toUpperCase()} audio blocks.`);
      }

      if (exportFormat === 'flac' && procSegmentBlobs.length === 1) {
        const singleBlob = procSegmentBlobs[0].blob;
        procSegmentBlobs.length = 0;
        if (singleBlob.size === 0) {
          throw new Error('FFmpeg produced an empty FLAC stream.');
        }
        outputBlobParts.push(singleBlob);
        outputByteSize = singleBlob.size;
      } else {
        const finalExt = is8dMode ? 'mp3' : outExt;
        virtualOutputName = `output_${runId}.${finalExt}`;
        const concatDirCandidate = `/concat_${runId}`;
        let mountedConcat = false;

        try {
          await ffmpeg.createDir(concatDirCandidate, { signal });
          await ffmpeg.mount(
            FFFSType.WORKERFS,
            {
              blobs: procSegmentBlobs.map((seg) => ({
                name: seg.name,
                data: seg.blob,
              })),
            },
            concatDirCandidate,
          );
          concatMountDir = concatDirCandidate;
          mountedConcat = true;
        } catch (concatMountErr) {
          console.warn('[Surround X][WORKERFS] Concat mount failed, using MEMFS fallback:', concatMountErr);
          await ffmpeg.deleteDir(concatDirCandidate).catch(() => undefined);
          for (const seg of procSegmentBlobs) {
            const bytes = new Uint8Array(await raceWithAbort(seg.blob.arrayBuffer(), signal));
            await ffmpeg.writeFile(seg.name, bytes, { signal });
            procSegmentFiles.push(seg.name);
          }
        }

        let inputArgs: string[];
        if (procSegmentBlobs.length === 1) {
          const singlePath = mountedConcat
            ? `${concatMountDir}/${procSegmentBlobs[0].name}`
            : procSegmentBlobs[0].name;
          inputArgs = ['-i', singlePath];
        } else {
          concatListFile = `plist_${runId}.txt`;
          const concatManifest = procSegmentBlobs
            .map((seg) => `file '${mountedConcat ? `${concatMountDir}/${seg.name}` : seg.name}'`)
            .join('\n');
          await ffmpeg.writeFile(concatListFile, new TextEncoder().encode(concatManifest), { signal });
          inputArgs = ['-f', 'concat', '-safe', '0', '-i', concatListFile];
        }

        let codecArgs: string[];
        if (is8dMode) {
          codecArgs = [
            '-vn',
            '-c:a',
            'libmp3lame',
            '-b:a',
            '320k',
            '-compression_level',
            '5',
            '-ar',
            String(TARGET_SAMPLE_RATE),
            '-ac',
            '2',
          ];
        } else if (isAc3Output) {
          codecArgs = [
            '-vn',
            '-c:a',
            'ac3',
            '-b:a',
            `${bitrateKbps}k`,
            '-ar',
            String(TARGET_SAMPLE_RATE),
            '-ac',
            '6',
          ];
        } else if (exportFormat === 'dts') {
          codecArgs = [
            '-vn',
            '-af',
            'aformat=channel_layouts=5.1(side)',
            '-c:a',
            'dca',
            '-strict',
            '-2',
            '-b:a',
            '768k',
            '-ar',
            String(TARGET_SAMPLE_RATE),
            '-ac',
            '6',
          ];
        } else {
          codecArgs = [
            '-vn',
            '-c:a',
            'flac',
            '-compression_level',
            '2',
            '-ar',
            String(TARGET_SAMPLE_RATE),
            '-ac',
            '6',
          ];
        }

        const concatArgs = [
          '-y',
          '-nostats',
          '-loglevel',
          'error',
          ...inputArgs,
          ...codecArgs,
          virtualOutputName,
        ];
        const baseConcatPct = Math.max(highestProgress, 84);
        const targetDurSec = Math.max(1, resolvedEffectiveDurationSec);
        const concatStart = performance.now();
        const concatProgressListener = ({ progress, time }: { progress?: number; time?: number }) => {
          let frac = 0;
          if (typeof time === 'number' && Number.isFinite(time) && time > 0) {
            frac = Math.min(1, time / 1_000_000 / targetDurSec);
          } else if (typeof progress === 'number' && Number.isFinite(progress) && progress > 0 && progress <= 1) {
            frac = progress;
          }
          if (frac > 0.02) {
            const elapsedConcat = performance.now() - concatStart;
            const estRemMs = Math.max(250, Math.round((elapsedConcat / frac) * (1 - frac)));
            emitProgress(baseConcatPct + frac * (96 - baseConcatPct), estRemMs);
          }
        };
        ffmpeg.on('progress', concatProgressListener);
        let concatExit = 0;
        try {
          concatExit = await ffmpeg.exec(concatArgs, -1, { signal });
        } finally {
          ffmpeg.off('progress', concatProgressListener);
        }

        if (concatMountDir) {
          await ffmpeg.unmount(concatMountDir).catch(() => undefined);
          await ffmpeg.deleteDir(concatMountDir).catch(() => undefined);
          concatMountDir = '';
        }
        procSegmentBlobs.length = 0;
        for (const f of procSegmentFiles) {
          await ffmpeg.deleteFile(f).catch(() => undefined);
        }
        if (concatListFile) {
          await ffmpeg.deleteFile(concatListFile).catch(() => undefined);
        }

        if (concatExit !== 0) {
          throw new Error(`FFmpeg continuous ${exportFormat.toUpperCase()} assembly failed (exit ${concatExit}).`);
        }

        const mergedOut = await ffmpeg.readFile(virtualOutputName, 'binary', { signal });
        await ffmpeg.deleteFile(virtualOutputName).catch(() => undefined);
        if (!(mergedOut instanceof Uint8Array) || mergedOut.byteLength === 0) {
          throw new Error(`FFmpeg produced an empty assembled ${exportFormat.toUpperCase()} file.`);
        }
        if (isAc3Output && !isValidAc3Bitstream(mergedOut)) {
          throw new Error('Output stream failed Dolby Digital AC3 syncword verification.');
        }
        outputBlobParts.push(new Blob([mergedOut as unknown as BlobPart]));
        outputByteSize = mergedOut.byteLength;
      }
    }

    const { channelRms } = await raceWithAbort(dspWorker.finish(), signal);
    emitProgress(97, 300);

    const outputFilename = buildOutputFilename(sourceFilename, exportFormat, spatialContainer);
    let finalBlobParts = outputBlobParts;
    if (is8dMode && spatialContainer === 'wav') {
      const header = buildStereoWavHeaderBytes(totalRawPcmBytes, TARGET_SAMPLE_RATE);
      finalBlobParts = [header as unknown as BlobPart, ...outputBlobParts];
      outputByteSize = header.byteLength + totalRawPcmBytes;
    }

    const blob = new Blob(finalBlobParts as unknown as BlobPart[], {
      type: getMimeTypeForExport(exportFormat, spatialContainer),
    });
    const url = URL.createObjectURL(blob);

    emitProgress(100, 0);
    onPhaseChange?.('completed');

    const elapsedMs = Math.round(performance.now() - startedAt);
    pushStatus(
      `Verified ${
        is8dMode
          ? '8D Spatial'
          : is51Rotating8d
            ? '5.1 8D Rotating AC3'
            : `5.1 ${exportFormat.toUpperCase()}`
      } output: ${outputFilename} (${outputByteSize.toLocaleString()} B in ${elapsedMs} ms)`,
    );

    return {
      blob,
      url,
      outputFilename,
      sizeBytes: outputByteSize,
      format: exportFormat,
      codecLabel: getCodecLabel(exportFormat, spatialContainer, bitrateKbps),
      bitrateKbps:
        isAc3Output
          ? bitrateKbps
          : exportFormat === 'dts'
            ? 768
            : is8dMode && spatialContainer === 'mp3'
              ? 320
              : undefined,
      sampleRate: TARGET_SAMPLE_RATE,
      channels: is8dMode ? 2 : 6,
      elapsedMs,
      usedCustomMix: true,
      channelRms: is8dMode ? undefined : channelRms,
      statusLogs,
    };
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) {
      resetFfmpegWorker();
      onPhaseChange?.('idle');
      throw createAbortError();
    }
    if (isMemoryAllocationError(err)) {
      resetFfmpegWorker();
    }
    console.error('[Surround X][Conversion Error]', err);
    onPhaseChange?.('error');
    const friendlyMessage = formatFriendlyError(err, recentLogs);
    throw new Error(friendlyMessage);
  } finally {
    if (abortListener) {
      signal?.removeEventListener('abort', abortListener);
    }
    dspWorker?.terminate();
    detachFfmpegListeners(ffmpeg);
    decSegmentBlobs.clear();
    procSegmentBlobs.length = 0;
    probeLogs = null;
    if (ffmpeg && ffmpeg.loaded && !signal?.aborted) {
      if (concatMountDir) {
        await ffmpeg.unmount(concatMountDir).catch(() => undefined);
        await ffmpeg.deleteDir(concatMountDir).catch(() => undefined);
      }
      if (mountDir) {
        await ffmpeg.unmount(mountDir).catch(() => undefined);
        await ffmpeg.deleteDir(mountDir).catch(() => undefined);
      }
      for (const fname of [
        fallbackRawName,
        chunkDecWav,
        chunkSegIn,
        chunkSegOut,
        concatListFile,
        virtualOutputName,
        ...procSegmentFiles,
        ...tempDecodeSegmentFiles,
      ]) {
        if (fname) {
          await ffmpeg.deleteFile(fname).catch(() => undefined);
        }
      }
    }
    conversionInFlight = false;
  }
}
