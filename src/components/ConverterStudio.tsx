import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileAudio,
  Loader2,
  Pause,
  Play,
  Share2,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  INITIAL_CHANNELS,
  type Ac3BitrateKbps,
  type AudioTrackMetadata,
  type ChannelConfig,
  type ChannelId,
  type ConversionPhase,
  type ConversionResult,
  type ExportFormat,
  type SpatialContainerFormat,
  type UpmixProfile,
} from '../utils/audioTypes';
import {
  clampGainDb,
  createDemoStereoWavBuffer,
  formatDuration,
  formatFileSize,
  isSupportedAudioFile,
  type TrackEnergyFrame,
} from '../utils/channelMath';
import { cancelChannelVoice, speakChannelName } from '../utils/channelVoice';
import { convertAudioToAc3, warmupFfmpegEngine } from '../utils/ffmpegConverter';
import {
  backgroundConversionManager,
  clearJobSnapshot,
  computeConversionTelemetry,
  getRuntimeEnvironmentLabel,
  isAbortError,
} from '../utils/backgroundConversion';
import {
  StageAudioPlayer,
  ZERO_LEVELS,
  type ChannelLevels,
} from '../utils/stageAudioPlayer';
import {
  detectDownloadCapabilities,
  isAndroidNativeRuntime,
  openNativeOutputFile,
  shareOrSaveOutputFallback,
  triggerReliableDownload,
  type DownloadStatusState,
} from '../utils/fileDownload';
import { AcousticStageMonitor, type StageActivityMode } from './AcousticStageMonitor';
import { Spatial8DRadar } from './Spatial8DRadar';
import { CreativeThinkingCard } from './CreativeThinkingCard';
import { LiquidGlassButton, LiquidGlassLink } from './LiquidGlassButton';

interface ConverterStudioProps {
  demoRequestKey?: number;
  initialExportFormat?: ExportFormat;
  onReturnWelcome: () => void;
}

const FORMAT_OPTIONS: { value: ExportFormat; label: string; sub: string; featured?: boolean }[] = [
  { value: 'ac3', label: 'AC3', sub: '5.1 Dolby' },
  { value: 'dts', label: 'DTS', sub: '5.1 768k' },
  { value: 'flac', label: 'FLAC', sub: '5.1 Lossless' },
  { value: '8d-spatial', label: '8D Headphone', sub: '.mp3 / .wav' },
  { value: '8d-51-ac3', label: 'True 5.1 Rotating 8D', sub: 'AC3 · DVD & Home Theater Orbit', featured: true },
];

const BITRATE_OPTIONS: { value: Ac3BitrateKbps; label: string }[] = [
  { value: 384, label: '384 kbps' },
  { value: 448, label: '448 kbps' },
  { value: 640, label: '640 kbps' },
];

const UPMIX_OPTIONS: { value: UpmixProfile; label: string }[] = [
  { value: 'cinema-pro', label: 'Cinema Pro' },
  { value: 'ambient-hall', label: 'Ambient Hall' },
  { value: 'direct-discrete', label: 'Direct Discrete' },
];

const SPATIAL_CONTAINER_OPTIONS: { value: SpatialContainerFormat; label: string }[] = [
  { value: 'mp3', label: 'MP3 · 320 kbps' },
  { value: 'wav', label: 'WAV · Lossless' },
];

const ORBIT_SPEED_OPTIONS: { value: number; label: string }[] = [
  { value: 12, label: 'Slow (12s)' },
  { value: 8, label: 'Medium (8s)' },
  { value: 4.5, label: 'Fast (4.5s)' },
];

const PHASE_LABELS: Record<ConversionPhase, string> = {
  idle: 'Ready',
  'loading-engine': 'Initializing WASM spatial audio engine...',
  'preparing-audio': 'Preparing 48 kHz audio buffer...',
  'processing-8d': 'Rendering 360° 8D binaural spatial rotation...',
  'encoding-ac3': 'Encoding 5.1 AC3 surround stream...',
  'encoding-output': 'Encoding final spatial audio stream...',
  completed: 'Spatial audio mastering complete',
  error: 'Conversion encountered an error',
};

export function ConverterStudio({
  demoRequestKey = 0,
  initialExportFormat = 'ac3',
  onReturnWelcome,
}: ConverterStudioProps) {
  const [channels, setChannels] = useState<ChannelConfig[]>(() =>
    INITIAL_CHANNELS.map((c) => ({ ...c })),
  );
  const [selectedChannel, setSelectedChannel] = useState<ChannelId>('FL');
  const [activeSweepChannel, setActiveSweepChannel] = useState<ChannelId | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormat>(initialExportFormat);
  const [spatialContainer, setSpatialContainer] = useState<SpatialContainerFormat>('mp3');
  const [orbitPeriodSec, setOrbitPeriodSec] = useState<number>(8);
  const [orbitAngleDeg, setOrbitAngleDeg] = useState<number | null>(null);
  const [upmixProfile, setUpmixProfile] = useState<UpmixProfile>('cinema-pro');
  const [bitrateKbps, setBitrateKbps] = useState<Ac3BitrateKbps>(448);

  const [sourceFile, setSourceFile] = useState<File | Blob | null>(null);
  const [trackMeta, setTrackMeta] = useState<AudioTrackMetadata | null>(null);
  const [isLoadingTrack, setIsLoadingTrack] = useState(false);
  const [previewSupported, setPreviewSupported] = useState(true);
  const [loadingStatusText, setLoadingStatusText] = useState('Initializing audio stream...');
  const [emblemFailed, setEmblemFailed] = useState(false);
  const [energyProfile] = useState<TrackEnergyFrame[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackTimeSec, setPlaybackTimeSec] = useState(0);
  const liveLevelsRef = useRef<ChannelLevels>({ ...ZERO_LEVELS });

  const [phase, setPhase] = useState<ConversionPhase>('idle');
  const [progressPct, setProgressPct] = useState(0);
  const [conversionElapsedMs, setConversionElapsedMs] = useState(0);
  const [estimatedRemainingMs, setEstimatedRemainingMs] = useState<number | null>(null);
  const [conversionLogs, setConversionLogs] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [conversionResult, setConversionResult] = useState<ConversionResult | null>(null);
  const [downloadStatus, setDownloadStatus] = useState<{
    state: DownloadStatusState;
    message: string;
    savedPath?: string;
    nativeContentUri?: string;
    nativeShareUri?: string;
    canShare?: boolean;
    canOpen?: boolean;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const playerRef = useRef<StageAudioPlayer | null>(null);
  const sweepTimerRef = useRef<number | null>(null);
  const toneTimerRef = useRef<number | null>(null);
  const resultUrlRef = useRef<string | null>(null);
  const lastAngleEmitRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeJobIdRef = useRef<string | null>(null);
  const currentPhaseRef = useRef<ConversionPhase>('idle');
  const conversionStartedAtRef = useRef<number>(0);
  const runtimeEnv = getRuntimeEnvironmentLabel();

  useEffect(() => {
    const player = new StageAudioPlayer();
    player.setCallbacks(
      (nextLevels) => {
        liveLevelsRef.current = nextLevels;
      },
      (currentSec, playing) => {
        setPlaybackTimeSec(currentSec);
        setIsPlaying(playing);
        if (!playing) {
          liveLevelsRef.current = { ...ZERO_LEVELS };
          setOrbitAngleDeg(null);
        }
      },
      (deg) => {
        const now = performance.now();
        if (now - lastAngleEmitRef.current > 45) {
          lastAngleEmitRef.current = now;
          setOrbitAngleDeg(deg);
        }
      },
      (loading, text) => {
        setIsLoadingTrack(loading);
        if (text) setLoadingStatusText(text);
      },
    );
    playerRef.current = player;

    return () => {
      abortControllerRef.current?.abort();
      if (sweepTimerRef.current !== null) {
        window.clearTimeout(sweepTimerRef.current);
      }
      if (toneTimerRef.current !== null) {
        window.clearTimeout(toneTimerRef.current);
      }
      cancelChannelVoice();
      player.dispose();
      if (resultUrlRef.current) {
        URL.revokeObjectURL(resultUrlRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setExportFormat(initialExportFormat);
  }, [initialExportFormat]);

  useEffect(() => {
    playerRef.current?.updateMixConfig(channels, upmixProfile, exportFormat, orbitPeriodSec);
  }, [channels, upmixProfile, exportFormat, orbitPeriodSec]);

  const loadSourceIntoStudio = useCallback(
    async (fileOrBlob: File | Blob, name: string, mimeType: string, isDemo = false) => {
      try {
        setErrorMessage(null);
        clearJobSnapshot();
        setPhase('idle');
        currentPhaseRef.current = 'idle';
        setProgressPct(0);
        setConversionLogs([]);
        setIsLoadingTrack(true);
        setLoadingStatusText('Reading audio stream metadata...');

        if (resultUrlRef.current) {
          URL.revokeObjectURL(resultUrlRef.current);
          resultUrlRef.current = null;
        }
        setConversionResult(null);
        setDownloadStatus(null);

        setSourceFile(fileOrBlob);
        setPreviewSupported(true);
        setTrackMeta({
          name,
          sizeBytes: fileOrBlob.size,
          mimeType,
          durationSec: 0,
          sampleRate: 48000,
          sourceChannels: 2,
          isDemo,
        });

        const streamInfo = await playerRef.current?.loadAudioFile(fileOrBlob, name);
        if (streamInfo) {
          setPreviewSupported(streamInfo.previewSupported !== false);
          setTrackMeta({
            name,
            sizeBytes: fileOrBlob.size,
            mimeType,
            durationSec: streamInfo.durationSec,
            sampleRate: streamInfo.sampleRate,
            sourceChannels: streamInfo.sourceChannels,
            isDemo,
          });
          warmupFfmpegEngine();
        }
      } catch (err) {
        if (err instanceof Error && err.message === 'Track load superseded') return;
        console.error('[Surround X][Load Audio Error]', err);
        setIsLoadingTrack(false);
        setErrorMessage(
          err instanceof Error ? err.message : 'Unable to initialize streaming playback for this audio file.',
        );
      } finally {
        setIsLoadingTrack(false);
      }
    },
    [],
  );

  const handleLoadDemoTrack = useCallback(async () => {
    const demoWav = createDemoStereoWavBuffer(8, 48000);
    const demoBlob = new Blob([demoWav as unknown as BlobPart], { type: 'audio/wav' });
    await loadSourceIntoStudio(demoBlob, 'Forest_Theater_Demo_Stereo.wav', 'audio/wav', true);
  }, [loadSourceIntoStudio]);

  useEffect(() => {
    if (demoRequestKey > 0) {
      void handleLoadDemoTrack();
    }
  }, [demoRequestKey, handleLoadDemoTrack]);

  const handleFileObject = useCallback(
    async (file: File) => {
      if (!file) return;
      if (!isSupportedAudioFile(file.name, file.type)) {
        setErrorMessage(
          `Unsupported file format (${file.name}). Please select an MP3, WAV, FLAC, AAC, M4A, OGG, OPUS, or WebM audio file.`,
        );
        return;
      }
      if (file.size === 0) {
        setErrorMessage('The selected file is empty (0 bytes). Please choose a valid audio file.');
        return;
      }
      await loadSourceIntoStudio(file, file.name, file.type || 'audio/mpeg', false);
    },
    [loadSourceIntoStudio],
  );

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void handleFileObject(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleFileObject(file);
    }
  };

  const handleTogglePlayback = async () => {
    if (!playerRef.current) return;
    await playerRef.current.togglePlay();
  };

  const handleUpdateGain = (id: ChannelId, gainDb: number) => {
    const clamped = clampGainDb(gainDb);
    setChannels((prev) => prev.map((ch) => (ch.id === id ? { ...ch, gainDb: clamped } : ch)));
  };

  const handleToggleMute = (id: ChannelId) => {
    setChannels((prev) => prev.map((ch) => (ch.id === id ? { ...ch, muted: !ch.muted } : ch)));
  };

  const handleToggleSolo = (id: ChannelId) => {
    setChannels((prev) => prev.map((ch) => (ch.id === id ? { ...ch, solo: !ch.solo } : ch)));
  };

  const handleResetChannels = () => {
    setChannels(INITIAL_CHANNELS.map((c) => ({ ...c })));
    setUpmixProfile('cinema-pro');
  };

  const handleTriggerCalibrationTone = (id: ChannelId) => {
    if (sweepTimerRef.current !== null) {
      window.clearTimeout(sweepTimerRef.current);
      sweepTimerRef.current = null;
    }
    if (toneTimerRef.current !== null) {
      window.clearTimeout(toneTimerRef.current);
      toneTimerRef.current = null;
    }

    cancelChannelVoice();
    playerRef.current?.unlockAudioContext();
    setActiveSweepChannel(id);
    const clearGlow = () => {
      if (toneTimerRef.current !== null) {
        window.clearTimeout(toneTimerRef.current);
        toneTimerRef.current = null;
      }
      setActiveSweepChannel((curr) => (curr === id ? null : curr));
    };

    const runSpeechFallback = () => {
      const spoke = speakChannelName(id, {
        onEnd: () => {
          toneTimerRef.current = window.setTimeout(clearGlow, 140);
        },
        onFallback: () => {
          void playerRef.current?.playChannelCalibrationTone(id);
          toneTimerRef.current = window.setTimeout(clearGlow, 650);
        },
      });
      toneTimerRef.current = window.setTimeout(clearGlow, spoke ? 2200 : 850);
    };

    if (playerRef.current) {
      void playerRef.current.playChannelCalibrationVoice(id, {
        onEnd: () => {
          toneTimerRef.current = window.setTimeout(clearGlow, 140);
        },
        onFallback: runSpeechFallback,
      });
      toneTimerRef.current = window.setTimeout(clearGlow, 2400);
    } else {
      runSpeechFallback();
    }
  };

  const handleRunSweep = () => {
    if (sweepTimerRef.current !== null) {
      window.clearTimeout(sweepTimerRef.current);
      sweepTimerRef.current = null;
      cancelChannelVoice();
      playerRef.current?.stopCalibrationAudio();
      setActiveSweepChannel(null);
      return;
    }
    if (toneTimerRef.current !== null) {
      window.clearTimeout(toneTimerRef.current);
      toneTimerRef.current = null;
    }

    cancelChannelVoice();
    playerRef.current?.unlockAudioContext();
    const order: ChannelId[] = ['FL', 'C', 'FR', 'SR', 'SL', 'LFE'];
    let idx = 0;

    const scheduleNext = (delayMs: number) => {
      if (sweepTimerRef.current !== null) {
        window.clearTimeout(sweepTimerRef.current);
      }
      sweepTimerRef.current = window.setTimeout(step, delayMs);
    };

    const step = () => {
      if (idx >= order.length) {
        setActiveSweepChannel(null);
        sweepTimerRef.current = null;
        return;
      }
      const chId = order[idx];
      idx += 1;
      setActiveSweepChannel(chId);
      setSelectedChannel(chId);

      let advanced = false;
      const advanceOnce = (delayMs: number) => {
        if (advanced) return;
        advanced = true;
        scheduleNext(delayMs);
      };

      const runSpeechFallback = () => {
        const spoke = speakChannelName(chId, {
          onEnd: () => advanceOnce(280),
          onFallback: () => {
            void playerRef.current?.playChannelCalibrationTone(chId);
            advanceOnce(860);
          },
        });
        scheduleNext(spoke ? 2400 : 900);
      };

      if (playerRef.current) {
        void playerRef.current.playChannelCalibrationVoice(chId, {
          onEnd: () => advanceOnce(280),
          onFallback: runSpeechFallback,
        });
        scheduleNext(2600);
      } else {
        runSpeechFallback();
      }
    };

    step();
  };

  const handleCancelConversion = () => {
    if (!abortControllerRef.current) return;
    setConversionLogs((prev) => [...prev.slice(-4), 'Cancelling conversion and releasing buffers...']);
    abortControllerRef.current.abort();
  };

  const runReliableDownload = useCallback(
    async (targetResult: ConversionResult, isAuto: boolean) => {
      setDownloadStatus((prev) => ({
        state: 'saving',
        message: isAndroidNativeRuntime()
          ? `Saving ${targetResult.outputFilename} to Android Downloads...`
          : isAuto
            ? `Starting download for ${targetResult.outputFilename}...`
            : `Downloading ${targetResult.outputFilename}...`,
        savedPath: prev?.savedPath,
        nativeContentUri: prev?.nativeContentUri,
        nativeShareUri: prev?.nativeShareUri,
        canShare: prev?.canShare,
        canOpen: prev?.canOpen,
      }));

      const outcome = await triggerReliableDownload(targetResult, {
        isAuto,
        spatialContainer,
      });

      setDownloadStatus({
        state: outcome.status,
        message: outcome.message,
        savedPath: outcome.savedPath,
        nativeContentUri: outcome.nativeContentUri,
        nativeShareUri: outcome.nativeShareUri,
        canShare: outcome.canShare,
        canOpen: outcome.canOpen,
      });
    },
    [spatialContainer],
  );

  const handleConvert = async () => {
    if (!sourceFile || !trackMeta) {
      setErrorMessage('Please upload an audio file or load the demo stereo track first.');
      return;
    }

    setErrorMessage(null);
    setDownloadStatus(null);
    setConversionLogs([]);
    setProgressPct(0);
    setConversionElapsedMs(0);
    setEstimatedRemainingMs(null);
    conversionStartedAtRef.current = performance.now();
    if (resultUrlRef.current) {
      URL.revokeObjectURL(resultUrlRef.current);
      resultUrlRef.current = null;
    }
    setConversionResult(null);

    const jobId = `job_${Date.now().toString(36)}`;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    activeJobIdRef.current = jobId;
    currentPhaseRef.current = 'loading-engine';

    const formatLabel =
      exportFormat === '8d-spatial'
        ? `8D Spatial (.${spatialContainer})`
        : exportFormat === '8d-51-ac3'
          ? '5.1 8D Rotating AC3'
          : `5.1 ${exportFormat.toUpperCase()}`;

    backgroundConversionManager.startJob({
      jobId,
      filename: trackMeta.name,
      formatLabel,
      phaseLabel: PHASE_LABELS['loading-engine'],
    });

    try {
      const result = await convertAudioToAc3({
        sourceFile,
        durationSec: trackMeta.durationSec,
        sourceChannels: trackMeta.sourceChannels,
        sourceFilename: trackMeta.name,
        exportFormat,
        spatialContainer,
        orbitPeriodSec,
        bitrateKbps,
        channels,
        upmixProfile,
        signal: controller.signal,
        onPhaseChange: (nextPhase) => {
          currentPhaseRef.current = nextPhase;
          setPhase(nextPhase);
        },
        onProgress: (pct, etaMs) => {
          setProgressPct((prev) => (prev === pct ? prev : pct));
          if (etaMs !== undefined) {
            setEstimatedRemainingMs(etaMs);
          }
          backgroundConversionManager.updateProgress({
            jobId,
            filename: trackMeta.name,
            formatLabel,
            phaseLabel: PHASE_LABELS[currentPhaseRef.current] || 'Processing audio...',
            progressPct: pct,
          });
        },
        onLog: (line) => {
          setConversionLogs((prev) => [...prev.slice(-5), line]);
        },
      });

      setConversionElapsedMs(result.elapsedMs);
      setEstimatedRemainingMs(0);
      resultUrlRef.current = result.url;
      setConversionResult(result);
      backgroundConversionManager.completeJob({
        jobId,
        filename: trackMeta.name,
        outputFilename: result.outputFilename,
        formatLabel: result.codecLabel,
        sizeLabel: formatFileSize(result.sizeBytes),
      });
      void runReliableDownload(result, true);
    } catch (err) {
      const cancelled = controller.signal.aborted || isAbortError(err);
      const msg =
        err instanceof Error
          ? err.message
          : 'Audio conversion failed. Please verify the file and try again.';

      backgroundConversionManager.failJob({
        jobId,
        filename: trackMeta.name,
        errorMessage: msg,
        cancelled,
      });

      if (cancelled) {
        currentPhaseRef.current = 'idle';
        setPhase('idle');
        setProgressPct(0);
        setEstimatedRemainingMs(null);
        setConversionLogs((prev) => [...prev.slice(-4), 'Conversion cancelled cleanly.']);
      } else {
        setEstimatedRemainingMs(null);
        setErrorMessage(msg);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (activeJobIdRef.current === jobId) {
        activeJobIdRef.current = null;
      }
    }
  };

  const handleManualDownload = useCallback(() => {
    if (!conversionResult) {
      setDownloadStatus({
        state: 'error',
        message: 'No converted audio file is available yet. Please convert a track first.',
      });
      return;
    }
    void runReliableDownload(conversionResult, false);
  }, [conversionResult, runReliableDownload]);

  const handleShareFallback = useCallback(async () => {
    if (!conversionResult) return;
    const shareRes = await shareOrSaveOutputFallback(conversionResult, {
      spatialContainer,
      nativeContentUri: downloadStatus?.nativeShareUri || downloadStatus?.nativeContentUri,
      onNativeUriCreated: ({ contentUri, shareUri, savedPath }) => {
        setDownloadStatus((prev) => ({
          state: prev?.state ?? 'saved-native',
          message: prev?.message ?? `Saved ${conversionResult.outputFilename}.`,
          savedPath,
          nativeContentUri: contentUri,
          nativeShareUri: shareUri || contentUri,
          canShare: true,
          canOpen: true,
        }));
      },
    });
    if (shareRes.status !== 'cancelled') {
      setDownloadStatus((prev) => ({
        state: shareRes.ok ? 'shared' : 'error',
        message: shareRes.message,
        savedPath: prev?.savedPath,
        nativeContentUri: prev?.nativeContentUri,
        nativeShareUri: prev?.nativeShareUri,
        canShare: prev?.canShare ?? true,
        canOpen: prev?.canOpen ?? true,
      }));
    }
  }, [conversionResult, downloadStatus?.nativeContentUri, downloadStatus?.nativeShareUri, spatialContainer]);

  const handleOpenNativeFallback = useCallback(async () => {
    if (!conversionResult) return;
    const openRes = await openNativeOutputFile(conversionResult, {
      spatialContainer,
      nativeContentUri: downloadStatus?.nativeContentUri || downloadStatus?.nativeShareUri,
      onNativeUriCreated: ({ contentUri, shareUri, savedPath }) => {
        setDownloadStatus((prev) => ({
          state: prev?.state ?? 'saved-native',
          message: prev?.message ?? `Saved ${conversionResult.outputFilename}.`,
          savedPath,
          nativeContentUri: contentUri,
          nativeShareUri: shareUri || contentUri,
          canShare: true,
          canOpen: true,
        }));
      },
    });
    if (!openRes.ok) {
      setDownloadStatus((prev) => ({
        state: 'error',
        message: openRes.message,
        savedPath: prev?.savedPath,
        nativeContentUri: prev?.nativeContentUri,
        nativeShareUri: prev?.nativeShareUri,
        canShare: true,
        canOpen: prev?.canOpen,
      }));
    }
  }, [conversionResult, downloadStatus?.nativeContentUri, downloadStatus?.nativeShareUri, spatialContainer]);

  useEffect(() => {
    const onWebViewDownload = () => {
      if (conversionResult) {
        void runReliableDownload(conversionResult, false);
      }
    };
    window.addEventListener('surroundx-webview-download', onWebViewDownload);
    return () => window.removeEventListener('surroundx-webview-download', onWebViewDownload);
  }, [conversionResult, runReliableDownload]);

  const isConverting =
    phase === 'loading-engine' ||
    phase === 'preparing-audio' ||
    phase === 'processing-8d' ||
    phase === 'encoding-ac3' ||
    phase === 'encoding-output';

  useEffect(() => {
    if (!isConverting) return;
    const timer = window.setInterval(() => {
      if (conversionStartedAtRef.current > 0) {
        setConversionElapsedMs(Math.max(0, Math.round(performance.now() - conversionStartedAtRef.current)));
      }
    }, 950);
    return () => window.clearInterval(timer);
  }, [isConverting]);

  const progressTelemetry = computeConversionTelemetry(
    progressPct,
    conversionElapsedMs,
    estimatedRemainingMs,
  );

  const activityMode: StageActivityMode = activeSweepChannel
    ? 'sweeping'
    : isConverting
      ? 'converting'
      : isPlaying
        ? 'playing'
        : trackMeta
          ? 'loaded'
          : 'idle';

  return (
    <div className="relative z-10 min-h-[100dvh] w-full max-w-full overflow-x-hidden flex flex-col" data-testid="converter-studio">
      {/* Translucent Frosted Studio Header */}
      <header className="sticky top-0 z-30 w-full border-b border-white/12 bg-[#060d1c]/72 backdrop-blur-md">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-14 lg:h-16 flex items-center justify-between gap-4 sm:gap-8 min-w-0">
          <button
            type="button"
            onClick={onReturnWelcome}
            className="flex items-center gap-2.5 text-left cursor-pointer whitespace-nowrap shrink-0 min-h-[44px] focus-visible:outline-2 focus-visible:outline-sky-300 rounded-lg group"
          >
            <span className="inline-flex items-center justify-center w-8 h-8 rounded-lg hardware-badge overflow-hidden shrink-0 shadow-[0_0_18px_rgba(139,92,246,0.34)] transition-transform duration-200 group-hover:scale-105">
              {!emblemFailed ? (
                <img
                  src="/assets/aistudio/surround_x_emblem.png"
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={() => setEmblemFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="font-display text-sm font-bold text-sky-300">X</span>
              )}
            </span>
            <span className="font-display text-base sm:text-lg font-bold tracking-tight text-white">
              Surround <span className="text-sky-300">X</span>
            </span>
          </button>

          <nav
            aria-label="Studio sections"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-indigo-100/80"
          >
            <a
              href="#source-deck"
              className="hover:text-sky-300 transition-colors duration-150 whitespace-nowrap shrink-0"
            >
              Converter
            </a>
            <a
              href="#stage-monitor"
              className="hover:text-sky-300 transition-colors duration-150 whitespace-nowrap shrink-0"
            >
              3D Stage
            </a>
            <a
              href="#mixer-matrix"
              className="hover:text-sky-300 transition-colors duration-150 whitespace-nowrap shrink-0"
            >
              6ch Mixer
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <LiquidGlassButton
              pill
              variant="clear"
              onClick={() => void handleLoadDemoTrack()}
              disabled={isConverting}
              className="px-4 py-2 min-h-[44px] lg:min-h-[38px] text-xs font-semibold disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-sky-300"
            >
              Load Demo Track
            </LiquidGlassButton>
          </div>
        </div>
      </header>

      {/* Main Responsive Studio Website Workspace */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-5 pb-10 lg:py-7 min-w-0">
        {/* Console Title Row */}
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
          className="mb-5 flex flex-col sm:flex-row sm:items-end justify-between gap-2 min-w-0"
        >
          <div className="min-w-0">
            <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-white">
              {exportFormat === '8d-spatial'
                ? '8D Binaural & 5.1 Mastering Console'
                : exportFormat === '8d-51-ac3'
                  ? '5.1 Rotating 8D Mastering Console'
                  : '5.1 Surround Mastering Console'}
            </h1>
            <p className="text-xs sm:text-sm text-indigo-200/75 mt-0.5">
              Upload stereo or multichannel audio, calibrate every channel, and export 48 kHz surround or 8D audio.
            </p>
          </div>
        </motion.div>

        {/* Unified Single-Page Website Layout: Converter + 3D Stage + 6-Channel Mixer */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start w-full min-w-0">
          {/* Left Mastering Converter Column */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.34, delay: 0.04, ease: [0.16, 1, 0.3, 1] }}
            className="flex lg:col-span-5 flex-col gap-5 w-full min-w-0"
          >
            {/* Section 1: Source Audio Deck */}
            <section
              id="source-deck"
              aria-label="Source Audio Input"
              className="glass-panel scroll-mt-20 rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5 w-full min-w-0"
            >
                <div className="flex items-center justify-between gap-3 min-w-0">
                  <h2 className="font-display text-base sm:text-lg font-semibold text-white">
                    Source Audio
                  </h2>
                  <span className="text-xs font-mono text-indigo-200/75 truncate">
                    MP3 · WAV · FLAC · AAC · OGG
                  </span>
                </div>

                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  className={`rounded-xl border border-dashed p-4 text-center transition-all duration-200 ${
                    isDragging
                      ? 'border-violet-400 bg-violet-500/18 scale-[1.01] shadow-[0_0_26px_rgba(139,92,246,0.28)]'
                      : 'border-indigo-400/28 bg-[#080b1c]/78 hover:border-violet-400/60 hover:bg-[#0e1230]/85'
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    id="audio-file-input"
                    type="file"
                    accept="audio/*,.mp3,.wav,.flac,.aac,.m4a,.ogg,.opus,.webm,.mp4,.mov,.mkv,.m4v"
                    onChange={handleFileInputChange}
                    className="hidden"
                    tabIndex={-1}
                  />

                  <UploadCloud
                    className={`w-6 h-6 text-sky-300 mx-auto mb-2 animate-float-slow transition-transform duration-300 ${
                      isDragging ? 'scale-110 -translate-y-0.5 text-violet-300' : ''
                    }`}
                    aria-hidden="true"
                  />
                  <p className="text-xs sm:text-sm font-medium text-slate-100">
                    Drop an audio file here, or browse local storage
                  </p>
                  <p className="text-xs text-indigo-200/65 mt-1 mb-3.5">
                    Streams locally in browser memory · No 2 GB full-file upload delay
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <LiquidGlassButton
                      pill
                      variant="primary"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-4 py-2.5 min-h-[44px] text-xs font-semibold cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-sky-300"
                    >
                      <FileAudio className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Select Audio File</span>
                    </LiquidGlassButton>

                    <LiquidGlassButton
                      pill
                      variant="clear"
                      onClick={() => void handleLoadDemoTrack()}
                      disabled={isConverting}
                      className="px-4 py-2.5 min-h-[44px] text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-sky-300"
                    >
                      <Play className="w-3.5 h-3.5 text-sky-200 shrink-0" aria-hidden="true" />
                      <span>Use Demo Stereo WAV</span>
                    </LiquidGlassButton>
                  </div>
                </div>

                {/* Loaded Track & Audition Scrub */}
                <AnimatePresence mode="wait">
                  {trackMeta ? (
                    <motion.div
                      key={trackMeta.name}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      className="console-well rounded-xl p-3.5 flex flex-col gap-3"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 min-w-0">
                            {isPlaying && (
                              <span className="inline-flex items-end gap-[2px] h-3 shrink-0" aria-hidden="true">
                                <span className="w-[2.5px] h-full rounded-full bg-sky-400 animate-eq-bar-1" />
                                <span className="w-[2.5px] h-full rounded-full bg-indigo-400 animate-eq-bar-2" />
                                <span className="w-[2.5px] h-full rounded-full bg-purple-400 animate-eq-bar-3" />
                              </span>
                            )}
                            <p className="text-sm font-semibold text-white truncate" title={trackMeta.name}>
                              {trackMeta.name}
                            </p>
                          </div>
                          <p className="text-xs font-mono tabular-nums text-slate-400 mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span>{formatFileSize(trackMeta.sizeBytes)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{trackMeta.sampleRate.toLocaleString()} Hz</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {trackMeta.sourceChannels === 1
                                ? 'Mono'
                                : trackMeta.sourceChannels === 2
                                  ? 'Stereo (2.0)'
                                  : `${trackMeta.sourceChannels} Channels`}
                            </span>
                          </p>
                        </div>

                        <LiquidGlassButton
                          pill
                          variant={isPlaying ? 'tint-emerald' : 'clear'}
                          onClick={() => void handleTogglePlayback()}
                          disabled={isLoadingTrack || !previewSupported}
                          aria-label={
                            !previewSupported
                              ? 'Browser audition unavailable for this container'
                              : isPlaying
                                ? 'Pause stage audition'
                                : 'Play stage audition'
                          }
                          className="px-4 py-2 min-h-[44px] lg:min-h-[38px] text-xs font-semibold cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300"
                        >
                          {isLoadingTrack ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 text-cyan-200 animate-spin" aria-hidden="true" />
                              <span>Loading...</span>
                            </>
                          ) : isPlaying ? (
                            <>
                              <Pause className="w-3.5 h-3.5 text-emerald-200" aria-hidden="true" />
                              <span>Pause</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5 text-cyan-200" aria-hidden="true" />
                              <span>Audition</span>
                            </>
                          )}
                        </LiquidGlassButton>
                      </div>

                      {isLoadingTrack && (
                        <div
                          className="flex items-center gap-2 text-xs text-cyan-300"
                          data-testid="track-metadata-loading"
                        >
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                          <span>{loadingStatusText}</span>
                        </div>
                      )}

                      <div className="flex items-center gap-3 min-w-0">
                        <span className="font-mono text-xs tabular-nums text-cyan-300 w-10 shrink-0">
                          {formatDuration(playbackTimeSec)}
                        </span>
                        <div className="flex-1 min-w-0 flex items-center">
                          <label htmlFor="playback-scrub" className="sr-only">
                            Playback timeline position
                          </label>
                          <input
                            id="playback-scrub"
                            type="range"
                            min={0}
                            max={Math.max(1, trackMeta.durationSec)}
                            step={0.1}
                            value={Math.min(trackMeta.durationSec || 0, playbackTimeSec)}
                            disabled={trackMeta.durationSec <= 0}
                            onChange={(e) => {
                              const sec = Number(e.target.value);
                              setPlaybackTimeSec(sec);
                              void playerRef.current?.seek(sec);
                            }}
                            className="studio-scrub w-full min-w-0"
                          />
                        </div>
                        <span className="font-mono text-xs tabular-nums text-slate-400 w-10 text-right shrink-0">
                          {formatDuration(trackMeta.durationSec)}
                        </span>
                      </div>
                    </motion.div>
                  ) : (
                    <p className="text-xs text-slate-400">
                      No track loaded yet. Select an audio file or load the demo stereo track to audition and encode.
                    </p>
                  )}
                </AnimatePresence>
              </section>

              {/* Section 2: Encoding Format & Output Settings */}
              <section
                id="encoding-rack"
                aria-label="Spatial Encoding and Format Settings"
                className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col gap-4 w-full min-w-0"
              >
                <div>
                  <h2 className="font-display text-base sm:text-lg font-semibold text-white">
                    {exportFormat === '8d-spatial'
                      ? '8D Spatial Audio Processor'
                      : exportFormat === '8d-51-ac3'
                        ? 'True 5.1 Rotating 8D AC3'
                        : `5.1 ${exportFormat.toUpperCase()} Encoding Profile`}
                  </h2>
                  <p className="text-xs font-mono text-violet-300 mt-1">
                    {exportFormat === '8d-spatial'
                      ? `Mode: 360° Binaural (.${spatialContainer}) · ${orbitPeriodSec}s orbit · 48 kHz`
                      : exportFormat === '8d-51-ac3'
                        ? `Codec: ac3 · ${bitrateKbps} kbps · ${orbitPeriodSec}s orbit · 48 kHz · 5.1 (6ch)`
                        : exportFormat === 'ac3'
                          ? `Codec: ac3 · ${bitrateKbps} kbps · 48 kHz · 5.1 (6ch)`
                          : exportFormat === 'dts'
                            ? 'Codec: dca · 768 kbps · 48 kHz · 5.1 (6ch)'
                            : 'Codec: flac · Lossless · 48 kHz · 5.1 (6ch)'}
                  </p>
                </div>

                {/* Output Format Segmented Tabs */}
                <div>
                  <span className="block text-xs font-medium text-slate-300 mb-2">
                    Export &amp; Processing Format
                  </span>
                  <div
                    className="console-segment-track grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 rounded-xl"
                    role="group"
                    aria-label="Output audio format"
                  >
                    {FORMAT_OPTIONS.map((opt) => {
                      const selected = exportFormat === opt.value;
                      const is8dOpt = opt.value === '8d-spatial' || opt.value === '8d-51-ac3';
                      const isFeatured = Boolean(opt.featured);
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setExportFormat(opt.value)}
                          disabled={isConverting}
                          aria-pressed={selected}
                          data-testid={`format-btn-${opt.value}`}
                          className={`${
                            isFeatured
                              ? 'col-span-2 sm:col-span-4 py-2.5 px-3 flex items-center justify-between gap-2 text-left'
                              : 'py-2 px-2 text-center'
                          } min-h-[44px] rounded-lg transition-colors duration-150 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                            selected
                              ? is8dOpt
                                ? 'console-tab-active-violet'
                                : 'console-tab-active-cyan'
                              : isFeatured
                                ? 'border border-cyan-300/30 bg-gradient-to-r from-violet-500/12 via-cyan-500/10 to-emerald-500/10 text-slate-100 hover:border-cyan-200/60 hover:bg-white/[0.06]'
                                : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                          }`}
                        >
                          {isFeatured ? (
                            <>
                              <span className="min-w-0">
                                <span className="block font-mono text-xs font-bold leading-tight text-white">
                                  {opt.label}
                                </span>
                                <span className="block font-mono text-[10px] text-cyan-200/90 mt-0.5 leading-tight">
                                  {opt.sub}
                                </span>
                              </span>
                              <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-300 shrink-0">
                                New
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="block font-mono text-xs font-semibold leading-tight whitespace-nowrap">
                                {opt.label}
                              </span>
                              <span className="block font-mono text-[10px] text-slate-400 mt-0.5 leading-tight whitespace-nowrap">
                                {opt.sub}
                              </span>
                            </>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Format-Specific Parameters */}
                <AnimatePresence mode="wait">
                  {exportFormat === '8d-51-ac3' ? (
                    <motion.div
                      key="mode-8d-51-ac3"
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.16 }}
                      className="flex flex-col gap-3.5"
                      data-testid="spatial-8d-51-controls"
                    >
                      <p className="text-[11px] leading-relaxed text-cyan-100/90 rounded-lg bg-[#081523]/80 border border-cyan-300/25 px-3 py-2">
                        True 6-channel AC3 rotating clockwise across <span className="font-mono text-cyan-200">C → FR → SR → SL → FL</span> with steady <span className="font-mono text-emerald-300">LFE</span> bass for DVD players &amp; home theaters.
                      </p>

                      <div>
                        <span className="block text-xs font-medium text-slate-300 mb-2">
                          Target AC3 Bitrate
                        </span>
                        <div className="console-segment-track grid grid-cols-3 gap-1.5 p-1 rounded-xl">
                          {BITRATE_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setBitrateKbps(opt.value)}
                              disabled={isConverting}
                              aria-pressed={bitrateKbps === opt.value}
                              className={`py-2 px-2 min-h-[44px] lg:min-h-[38px] rounded-lg text-xs font-mono font-medium transition-colors duration-150 cursor-pointer min-w-0 truncate disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                                bitrateKbps === opt.value
                                  ? 'console-tab-active-cyan'
                                  : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <span className="block text-xs font-medium text-slate-300 mb-2">
                          360° Speaker Orbit Speed
                        </span>
                        <div className="console-segment-track grid grid-cols-3 gap-1.5 p-1 rounded-xl">
                          {ORBIT_SPEED_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setOrbitPeriodSec(opt.value)}
                              disabled={isConverting}
                              aria-pressed={orbitPeriodSec === opt.value}
                              className={`py-2 px-1.5 min-h-[44px] lg:min-h-[38px] rounded-lg text-[11px] font-mono font-medium transition-colors duration-150 cursor-pointer min-w-0 truncate disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                                orbitPeriodSec === opt.value
                                  ? 'console-tab-active-violet'
                                  : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <Spatial8DRadar
                        mode="speaker-51"
                        active={isPlaying || isConverting}
                        isConverting={isConverting}
                        orbitPeriodSec={orbitPeriodSec}
                        liveAngleDeg={null}
                      />
                    </motion.div>
                  ) : exportFormat === '8d-spatial' ? (
                    <motion.div
                      key="mode-8d-spatial"
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.16 }}
                      className="flex flex-col gap-3.5"
                      data-testid="spatial-8d-controls"
                    >
                      <div>
                        <span className="block text-xs font-medium text-slate-300 mb-2">
                          8D Audio Container
                        </span>
                        <div className="console-segment-track grid grid-cols-2 gap-1.5 p-1 rounded-xl">
                          {SPATIAL_CONTAINER_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setSpatialContainer(opt.value)}
                              disabled={isConverting}
                              aria-pressed={spatialContainer === opt.value}
                              data-testid={`container-btn-${opt.value}`}
                              className={`py-2 px-3 min-h-[44px] lg:min-h-[38px] rounded-lg text-xs font-mono font-medium transition-colors duration-150 cursor-pointer whitespace-nowrap disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                                spatialContainer === opt.value
                                  ? 'console-tab-active-cyan'
                                  : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <span className="block text-xs font-medium text-slate-300 mb-2">
                          360° Rotation Speed
                        </span>
                        <div className="console-segment-track grid grid-cols-3 gap-1.5 p-1 rounded-xl">
                          {ORBIT_SPEED_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setOrbitPeriodSec(opt.value)}
                              disabled={isConverting}
                              aria-pressed={orbitPeriodSec === opt.value}
                              className={`py-2 px-1.5 min-h-[44px] lg:min-h-[38px] rounded-lg text-[11px] font-mono font-medium transition-colors duration-150 cursor-pointer min-w-0 truncate disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                                orbitPeriodSec === opt.value
                                  ? 'console-tab-active-violet'
                                  : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <Spatial8DRadar
                        active={isPlaying || isConverting}
                        isConverting={isConverting}
                        orbitPeriodSec={orbitPeriodSec}
                        liveAngleDeg={isPlaying ? orbitAngleDeg : null}
                      />
                    </motion.div>
                  ) : (
                    <motion.div
                      key="mode-51-surround"
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.16 }}
                      className="flex flex-col gap-3.5"
                    >
                      {exportFormat === 'ac3' && (
                        <div>
                          <span className="block text-xs font-medium text-slate-300 mb-2">
                            Target AC3 Bitrate
                          </span>
                          <div className="console-segment-track grid grid-cols-3 gap-1.5 p-1 rounded-xl">
                            {BITRATE_OPTIONS.map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => setBitrateKbps(opt.value)}
                                disabled={isConverting}
                                aria-pressed={bitrateKbps === opt.value}
                                className={`py-2 px-2 min-h-[44px] lg:min-h-[38px] rounded-lg text-xs font-mono font-medium transition-colors duration-150 cursor-pointer min-w-0 truncate disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                                  bitrateKbps === opt.value
                                    ? 'console-tab-active-cyan'
                                    : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      <div>
                        <span className="block text-xs font-medium text-slate-300 mb-2">
                          Spatial Upmix Matrix
                        </span>
                        <div className="console-segment-track grid grid-cols-3 gap-1.5 p-1 rounded-xl">
                          {UPMIX_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setUpmixProfile(opt.value)}
                              disabled={isConverting}
                              aria-pressed={upmixProfile === opt.value}
                              className={`py-2 px-1.5 min-h-[44px] lg:min-h-[38px] rounded-lg text-[11px] sm:text-xs font-medium transition-colors duration-150 cursor-pointer min-w-0 truncate disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                                upmixProfile === opt.value
                                  ? 'console-tab-active-emerald'
                                  : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Primary Convert CTA */}
                <LiquidGlassButton
                  pill
                  variant="primary"
                  onClick={() => void handleConvert()}
                  disabled={!sourceFile || isLoadingTrack || isConverting}
                  data-testid="convert-primary-btn"
                  className="w-full py-3.5 px-5 min-h-[48px] font-semibold text-sm disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-cyan-300"
                >
                  {isConverting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        {exportFormat === '8d-spatial'
                          ? `Rendering 8D Spatial (.${spatialContainer})...`
                          : exportFormat === '8d-51-ac3'
                            ? 'Rendering 5.1 8D Rotating AC3...'
                            : `Converting to 5.1 ${exportFormat.toUpperCase()}...`}
                      </span>
                    </>
                  ) : (
                    <span>
                      {exportFormat === '8d-spatial'
                        ? `Convert to 8D Spatial (.${spatialContainer})`
                        : exportFormat === '8d-51-ac3'
                          ? 'Convert to 5.1 8D AC3'
                          : `Convert to 5.1 ${exportFormat.toUpperCase()}`}
                    </span>
                  )}
                </LiquidGlassButton>

                {/* Live Progress Telemetry & Log */}
                {(isConverting || phase === 'completed') && (
                  <div className="console-well rounded-xl p-3.5 flex flex-col gap-2.5">
                    {isConverting && (exportFormat === '8d-spatial' || exportFormat === '8d-51-ac3') && (
                      <Spatial8DRadar
                        mode={exportFormat === '8d-51-ac3' ? 'speaker-51' : 'binaural'}
                        compact
                        active
                        isConverting
                        orbitPeriodSec={orbitPeriodSec}
                      />
                    )}
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 text-xs">
                      <span className="text-slate-100 font-medium leading-snug">
                        {PHASE_LABELS[phase]}
                      </span>
                      <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                        <span
                          className="font-mono tabular-nums text-[11px] text-slate-400"
                          data-testid="conversion-telemetry"
                        >
                          {progressTelemetry.elapsedLabel} · {progressTelemetry.etaLabel}
                        </span>
                        <span className="font-mono tabular-nums text-cyan-300 font-semibold">
                          {progressPct}%
                        </span>
                        {isConverting && (
                          <LiquidGlassButton
                            pill
                            variant="tint-rose"
                            onClick={handleCancelConversion}
                            aria-label="Cancel audio conversion"
                            data-testid="cancel-conversion-btn"
                            className="px-3 py-1 min-h-[32px] text-[11px] font-medium cursor-pointer"
                          >
                            Cancel
                          </LiquidGlassButton>
                        )}
                      </div>
                    </div>

                    <div className="relative h-2 w-full rounded-full bg-[#050510] border border-indigo-400/20 overflow-hidden">
                      <div
                        className="relative h-full w-full origin-left rounded-full bg-gradient-to-r from-sky-400 via-indigo-400 to-purple-500 transition-transform duration-200 ease-out overflow-hidden"
                        style={{ transform: `scaleX(${Math.max(0, Math.min(1, progressPct / 100)).toFixed(4)})` }}
                      >
                        {isConverting && (
                          <div className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent animate-progress-shine" />
                        )}
                      </div>
                    </div>

                    {isConverting && (
                      <p className="text-[11px] text-slate-400 leading-snug">
                        {runtimeEnv === 'windows-desktop'
                          ? 'Background tray execution active — safe to minimize while converting.'
                          : runtimeEnv === 'android-native'
                            ? 'Background service active — progress and completion alerts appear in your notification bar.'
                            : 'Off-thread streaming active — progress updates locally without blocking playback.'}
                      </p>
                    )}

                    {conversionLogs.length > 0 && (
                      <ul
                        aria-label="Conversion status log"
                        className="mt-0.5 space-y-1 text-[11px] font-mono text-slate-300 leading-snug"
                        data-testid="conversion-status-log"
                      >
                        {conversionLogs.map((entry, idx) => (
                          <li key={`${idx}-${entry}`} className="break-words">
                            <span className="text-violet-400 mr-1.5">›</span>
                            {entry}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {/* Error Alert */}
                {errorMessage && (
                  <div
                    role="alert"
                    className="animate-error-shake rounded-xl bg-rose-950/60 border border-rose-400/45 p-3.5 flex items-start gap-3 text-rose-100"
                  >
                    <AlertCircle className="w-5 h-5 text-rose-300 shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold text-rose-200">Conversion Failed</p>
                      <p className="text-xs text-rose-100/90 mt-1 leading-relaxed">{errorMessage}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setErrorMessage(null)}
                      aria-label="Dismiss conversion error"
                      className="text-rose-200 hover:text-white p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded cursor-pointer"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                )}

                {/* Download Ready Card */}
                {conversionResult && (
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.985 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                    className="rounded-xl bg-[#0b0d24]/92 border border-indigo-400/50 shadow-[0_0_26px_-8px_rgba(139,92,246,0.48)] p-4 flex flex-col gap-3"
                    data-testid="conversion-result"
                  >
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="w-5 h-5 text-sky-300 shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-white truncate">
                          {conversionResult.outputFilename}
                        </p>
                        <p className="text-xs font-mono tabular-nums text-indigo-200/90 mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span>{formatFileSize(conversionResult.sizeBytes)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{conversionResult.codecLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span>48,000 Hz</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {conversionResult.format === '8d-spatial'
                              ? '360° 8D Binaural'
                              : conversionResult.format === '8d-51-ac3'
                                ? '5.1 8D Rotating Orbit'
                                : '5.1 Discrete'}
                          </span>
                        </p>
                      </div>
                    </div>

                    {conversionResult.channelRms && (
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5" aria-label="Encoded 5.1 channel RMS activity">
                        {(['FL', 'FR', 'C', 'LFE', 'SL', 'SR'] as ChannelId[]).map((chId) => {
                          const val = conversionResult.channelRms?.[chId] ?? 0;
                          const pct = Math.min(100, Math.round(val * 260));
                          const barColor =
                            chId === 'LFE'
                              ? 'bg-indigo-400'
                              : chId === 'C'
                                ? 'bg-amber-400'
                                : chId === 'SL' || chId === 'SR'
                                  ? 'bg-purple-400'
                                  : 'bg-sky-400';
                          return (
                              <div
                                key={chId}
                                className="rounded-lg bg-[#050614]/90 border border-indigo-400/20 px-2 py-1.5 text-center"
                              >
                                <span className="block font-mono text-[10px] font-semibold text-slate-200">
                                  {chId}
                                </span>
                                <div className="h-1 w-full rounded-full bg-[#090c24] mt-1 overflow-hidden">
                                <div
                                  style={{ transform: `scaleX(${Math.max(0.06, pct / 100).toFixed(3)})` }}
                                  className={`h-full w-full rounded-full origin-left ${barColor}`}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {downloadStatus && (
                      <div
                        role={
                          downloadStatus.state === 'error' || downloadStatus.state === 'blocked'
                            ? 'alert'
                            : 'status'
                        }
                        aria-live="polite"
                        data-testid="download-status-banner"
                        className={`rounded-lg px-3 py-2 text-xs leading-relaxed border flex items-start gap-2 ${
                          downloadStatus.state === 'error'
                            ? 'bg-rose-950/60 border-rose-400/50 text-rose-100'
                            : downloadStatus.state === 'blocked'
                              ? 'bg-amber-950/55 border-amber-400/50 text-amber-100'
                              : downloadStatus.state === 'saving'
                                ? 'bg-sky-950/50 border-sky-400/45 text-sky-100'
                                : 'bg-indigo-950/50 border-indigo-400/45 text-indigo-100'
                        }`}
                      >
                        {downloadStatus.state === 'saving' ? (
                          <Loader2 className="w-4 h-4 animate-spin shrink-0 mt-0.5 text-sky-300" aria-hidden="true" />
                        ) : downloadStatus.state === 'error' || downloadStatus.state === 'blocked' ? (
                          <AlertCircle
                            className={`w-4 h-4 shrink-0 mt-0.5 ${
                              downloadStatus.state === 'error' ? 'text-rose-300' : 'text-amber-300'
                            }`}
                            aria-hidden="true"
                          />
                        ) : (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-violet-300" aria-hidden="true" />
                        )}
                        <span className="min-w-0 flex-1 break-words">{downloadStatus.message}</span>
                      </div>
                    )}

                    <div className="flex flex-col gap-2">
                      <LiquidGlassButton
                        pill
                        variant="primary"
                        onClick={handleManualDownload}
                        disabled={downloadStatus?.state === 'saving'}
                        data-testid="download-file-btn"
                        className="w-full py-2.5 px-4 min-h-[44px] font-semibold text-xs cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300"
                      >
                        <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>Download File</span>
                        <span className="font-mono text-[11px] opacity-85">
                          (
                          {conversionResult.format === '8d-spatial'
                            ? '8D'
                            : conversionResult.format === '8d-51-ac3'
                              ? '5.1 8D AC3'
                              : `5.1 ${conversionResult.format.toUpperCase()}`}
                          )
                        </span>
                      </LiquidGlassButton>

                      {(() => {
                        const caps = detectDownloadCapabilities();
                        const showFallbacks =
                          caps.isAndroidNative ||
                          caps.isMobileBrowser ||
                          caps.isWebView ||
                          caps.hasSaveFilePicker ||
                          downloadStatus?.canShare ||
                          downloadStatus?.state === 'blocked' ||
                          downloadStatus?.state === 'error';
                        if (!showFallbacks) return null;
                        return (
                          <div className="grid grid-cols-2 gap-2" data-testid="download-fallback-actions">
                            <LiquidGlassButton
                              pill
                              variant="clear"
                              onClick={() => void handleShareFallback()}
                              data-testid="share-file-btn"
                              className="py-2 px-3 min-h-[44px] lg:min-h-[38px] text-xs font-medium cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-300"
                            >
                              <Share2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>Share / Save</span>
                            </LiquidGlassButton>

                            {caps.isAndroidNative ? (
                              <LiquidGlassButton
                                pill
                                variant="clear"
                                onClick={() => void handleOpenNativeFallback()}
                                data-testid="open-file-btn"
                                className="py-2 px-3 min-h-[44px] lg:min-h-[38px] text-xs font-medium cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-300"
                              >
                                <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                <span>Open File</span>
                              </LiquidGlassButton>
                            ) : (
                              <LiquidGlassLink
                                pill
                                variant="clear"
                                href={conversionResult.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                data-testid="open-file-link"
                                className="py-2 px-3 min-h-[44px] lg:min-h-[38px] text-xs font-medium focus-visible:outline-2 focus-visible:outline-cyan-300"
                              >
                                <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                <span>Open File</span>
                              </LiquidGlassLink>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </motion.div>
                )}
              </section>
          </motion.div>

          {/* Right 3D Acoustic Stage & 6-Channel Mixer Column */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.36, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
            className="lg:col-span-7 w-full min-w-0"
          >
            <AcousticStageMonitor
              channels={channels}
              liveLevelsRef={liveLevelsRef}
              energyProfile={energyProfile}
              activityMode={activityMode}
              spatialMode={exportFormat}
              selectedChannel={selectedChannel}
              activeSweepChannel={activeSweepChannel}
              mobileSection="all"
              onSelectChannel={setSelectedChannel}
              onUpdateGain={handleUpdateGain}
              onToggleMute={handleToggleMute}
              onToggleSolo={handleToggleSolo}
              onTriggerCalibrationTone={handleTriggerCalibrationTone}
              onRunSweep={handleRunSweep}
              onResetChannels={handleResetChannels}
            />
          </motion.div>
        </div>

        {/* Credits & Author Footer */}
        <CreativeThinkingCard />
      </main>
    </div>
  );
}
