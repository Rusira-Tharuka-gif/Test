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
  Sparkles,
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

interface ConverterStudioProps {
  demoRequestKey?: number;
  onReturnWelcome: () => void;
}

const FORMAT_OPTIONS: { value: ExportFormat; label: string; sub: string }[] = [
  { value: 'ac3', label: 'AC3', sub: '5.1 Dolby' },
  { value: 'dts', label: 'DTS', sub: '5.1 768k' },
  { value: 'flac', label: 'FLAC', sub: '5.1 Lossless' },
  { value: '8d-spatial', label: '8D Spatial', sub: '.mp3 / .wav' },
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
  onReturnWelcome,
}: ConverterStudioProps) {
  const [channels, setChannels] = useState<ChannelConfig[]>(() =>
    INITIAL_CHANNELS.map((c) => ({ ...c })),
  );
  const [selectedChannel, setSelectedChannel] = useState<ChannelId>('FL');
  const [activeSweepChannel, setActiveSweepChannel] = useState<ChannelId | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('ac3');
  const [spatialContainer, setSpatialContainer] = useState<SpatialContainerFormat>('mp3');
  const [orbitPeriodSec, setOrbitPeriodSec] = useState<number>(8);
  const [orbitAngleDeg, setOrbitAngleDeg] = useState<number | null>(null);
  const [upmixProfile, setUpmixProfile] = useState<UpmixProfile>('cinema-pro');
  const [bitrateKbps, setBitrateKbps] = useState<Ac3BitrateKbps>(448);

  const [sourceFile, setSourceFile] = useState<File | Blob | null>(null);
  const [trackMeta, setTrackMeta] = useState<AudioTrackMetadata | null>(null);
  const [isLoadingTrack, setIsLoadingTrack] = useState(false);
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

  // Initialize Web Audio Stage Player once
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
      player.dispose();
      if (resultUrlRef.current) {
        URL.revokeObjectURL(resultUrlRef.current);
      }
    };
  }, []);

  // Sync stage mix configuration & 8D binaural mode to live player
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
    void playerRef.current?.playChannelCalibrationTone(id);
    if (sweepTimerRef.current === null) {
      if (toneTimerRef.current !== null) {
        window.clearTimeout(toneTimerRef.current);
      }
      setActiveSweepChannel(id);
      toneTimerRef.current = window.setTimeout(() => {
        setActiveSweepChannel(null);
        toneTimerRef.current = null;
      }, 380);
    }
  };

  const handleRunSweep = () => {
    if (sweepTimerRef.current !== null) {
      window.clearTimeout(sweepTimerRef.current);
      sweepTimerRef.current = null;
      setActiveSweepChannel(null);
      return;
    }

    const order: ChannelId[] = ['FL', 'C', 'FR', 'SR', 'SL', 'LFE'];
    let idx = 0;

    const step = () => {
      if (idx >= order.length) {
        setActiveSweepChannel(null);
        sweepTimerRef.current = null;
        return;
      }
      const chId = order[idx];
      setActiveSweepChannel(chId);
      setSelectedChannel(chId);
      void playerRef.current?.playChannelCalibrationTone(chId);
      idx += 1;
      sweepTimerRef.current = window.setTimeout(step, 460);
    };

    step();
  };

  const handleCancelConversion = () => {
    if (!abortControllerRef.current) return;
    setConversionLogs((prev) => [...prev.slice(-4), 'Cancelling conversion and releasing buffers...']);
    abortControllerRef.current.abort();
  };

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
      {/* Three-Zone Top Bar */}
      <motion.header
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="w-full border-b border-cyan-400/20 bg-[#07090E]/96"
      >
        <div className="max-w-[1380px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3 sm:gap-8 min-w-0">
          <motion.button
            type="button"
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.96 }}
            onClick={onReturnWelcome}
            className="flex items-center gap-2.5 text-left cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-cyan-300 rounded-lg"
          >
            <span className="inline-flex items-center justify-center w-8 h-8 rounded-lg hardware-badge overflow-hidden shrink-0">
              {!emblemFailed ? (
                <img
                  src="/assets/aistudio/surround_x_emblem.png"
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={() => setEmblemFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="font-display text-sm font-bold text-[#00F0FF]">X</span>
              )}
            </span>
            <span className="font-display text-lg font-semibold tracking-tight text-white">
              Surround X
            </span>
          </motion.button>

          <nav
            aria-label="Studio sections"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-300"
          >
            <a
              href="#source-deck"
              className="relative py-1 hover:text-cyan-200 transition-colors duration-150 whitespace-nowrap shrink-0 after:absolute after:bottom-0 after:left-0 after:h-[1.5px] after:w-full after:bg-cyan-400 after:origin-left after:scale-x-0 after:transition-transform after:duration-200 hover:after:scale-x-100"
            >
              Source Audio
            </a>
            <a
              href="#encoding-rack"
              className="relative py-1 hover:text-cyan-200 transition-colors duration-150 whitespace-nowrap shrink-0 after:absolute after:bottom-0 after:left-0 after:h-[1.5px] after:w-full after:bg-cyan-400 after:origin-left after:scale-x-0 after:transition-transform after:duration-200 hover:after:scale-x-100"
            >
              AC3 Encoding
            </a>
            <a
              href="#stage-monitor"
              className="relative py-1 hover:text-cyan-200 transition-colors duration-150 whitespace-nowrap shrink-0 after:absolute after:bottom-0 after:left-0 after:h-[1.5px] after:w-full after:bg-cyan-400 after:origin-left after:scale-x-0 after:transition-transform after:duration-200 hover:after:scale-x-100"
            >
              Stage Monitor
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <motion.button
              type="button"
              whileHover={{ y: -1.5 }}
              whileTap={{ scale: 0.96 }}
              onClick={() => void handleLoadDemoTrack()}
              disabled={isConverting}
              className="hardware-btn px-3.5 sm:px-4 py-2 rounded-lg text-xs font-semibold text-cyan-100 hover:text-white disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-cyan-300"
            >
              Load Demo Track
            </motion.button>
          </div>
        </div>
      </motion.header>

      {/* Main Studio Workspace */}
      <main className="flex-1 w-full max-w-[1380px] mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-5 min-w-0">
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, delay: 0.02, ease: [0.16, 1, 0.3, 1] }}
          className="mb-4 flex flex-col sm:flex-row sm:items-end justify-between gap-2 min-w-0"
        >
          <div className="min-w-0">
            <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-white flex items-center gap-2">
              <span>5.1 AC3 Mastering Console</span>
              <span className="w-2 h-2 rounded-full bg-[#00F0FF] animate-badge-breathe shrink-0" aria-hidden="true" />
            </h1>
            <p className="text-xs sm:text-sm text-slate-300/85 mt-0.5">
              Upload stereo or multichannel audio, calibrate the 6-channel stage, and encode to 48 kHz Dolby Digital AC3.
            </p>
          </div>
        </motion.div>

        <div className="studio-workspace-grid grid grid-cols-1 lg:grid-cols-12 gap-5 items-start w-full min-w-0">
          {/* Left Column: Source Input, Audition & AC3 Encoding */}
          <div className="studio-column lg:col-span-5 flex flex-col gap-4 w-full min-w-0">
            {/* Source Audio Dropzone Card */}
            <motion.section
              id="source-deck"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24, delay: 0.04, ease: [0.16, 1, 0.3, 1] }}
              aria-label="Source Audio Input"
              className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5 w-full min-w-0 overflow-hidden"
            >
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 min-w-0">
                <h2 className="font-display text-lg font-semibold text-white">Source Audio</h2>
                <span className="text-[11px] sm:text-xs font-mono text-slate-300/80">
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
                className={`group rounded-xl border border-dashed p-4 text-center transition-[transform,border-color,background-color] duration-180 ease-out ${
                  isDragging
                    ? 'border-[#00F0FF] bg-cyan-500/15 scale-[1.01] shadow-[0_0_24px_-6px_rgba(0,240,255,0.35)]'
                    : 'border-cyan-400/25 bg-[#07090E]/65 hover:border-cyan-300/50 shadow-[inset_0_2px_8px_rgba(0,0,0,0.65)]'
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
                  className={`w-6 h-6 text-cyan-300 mx-auto mb-1.5 transition-transform duration-300 ${
                    isDragging ? 'scale-125 -translate-y-1 text-[#00F0FF]' : 'animate-float-gentle group-hover:scale-110'
                  }`}
                  aria-hidden="true"
                />

                <p className="text-xs sm:text-sm font-medium text-slate-100 mb-0.5">
                  Drop an audio file here, or browse local storage
                </p>
                <p className="text-[11px] text-slate-400 mb-3">
                  Instant streaming playback · Memory-safe 15 MB–250 MB+ WASM conversion
                </p>

                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <motion.button
                    type="button"
                    whileHover={{ y: -1 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={() => fileInputRef.current?.click()}
                    className="hardware-cta-primary inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[40px] rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-cyan-300"
                  >
                    <FileAudio className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Select Audio File</span>
                  </motion.button>

                  <motion.button
                    type="button"
                    whileHover={{ y: -1 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={() => void handleLoadDemoTrack()}
                    disabled={isConverting}
                    className="hardware-btn inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 min-h-[40px] rounded-lg text-xs font-medium text-cyan-100 hover:text-white disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-cyan-300"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#00F0FF]" aria-hidden="true" />
                    <span>Use Demo Stereo WAV</span>
                  </motion.button>
                </div>
              </div>

              {/* Loaded Track Details & Live Stage Audition */}
              <AnimatePresence mode="wait">
                {trackMeta ? (
                  <motion.div
                    key={trackMeta.name}
                    initial={{ opacity: 0, y: 8, scale: 0.985 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -5 }}
                    transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                    className={`glass-subpanel rounded-xl p-4 flex flex-col gap-3 ${
                      isPlaying ? 'border-cyan-400/50 shadow-[0_0_22px_-10px_rgba(0,240,255,0.35)]' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          {isPlaying && (
                            <span className="inline-flex items-end gap-[2px] h-3 shrink-0" aria-hidden="true">
                              <span className="w-[2.5px] h-full rounded-full bg-[#00F0FF] animate-eq-bar-1" />
                              <span className="w-[2.5px] h-full rounded-full bg-emerald-300 animate-eq-bar-2" />
                              <span className="w-[2.5px] h-full rounded-full bg-cyan-300 animate-eq-bar-3" />
                            </span>
                          )}
                          <p
                            className="text-sm font-semibold text-white truncate"
                            title={trackMeta.name}
                          >
                            {trackMeta.name}
                          </p>
                        </div>
                      <p className="text-[11px] sm:text-xs font-mono text-slate-300/85 mt-1 tabular-nums flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span className="whitespace-nowrap">{formatFileSize(trackMeta.sizeBytes)}</span>
                        <span className="text-cyan-400/50" aria-hidden="true">·</span>
                        <span className="whitespace-nowrap">{trackMeta.sampleRate.toLocaleString()} Hz</span>
                        <span className="text-cyan-400/50" aria-hidden="true">·</span>
                        <span className="whitespace-nowrap">
                          {trackMeta.sourceChannels === 1
                            ? 'Mono'
                            : trackMeta.sourceChannels === 2
                              ? 'Stereo (2.0)'
                              : `${trackMeta.sourceChannels} Channels`}
                        </span>
                      </p>
                    </div>

                    <motion.button
                      type="button"
                      whileHover={{ y: -1.5 }}
                      whileTap={{ scale: 0.95 }}
                      onClick={() => void handleTogglePlayback()}
                      disabled={isLoadingTrack}
                      aria-label={isPlaying ? 'Pause stage audition' : 'Play stage audition'}
                      className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[38px] rounded-lg text-xs font-semibold transition-colors duration-160 cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                        isPlaying
                          ? 'hardware-pill-active-cyan text-white'
                          : 'hardware-btn text-cyan-100 hover:text-white'
                      }`}
                    >
                      <AnimatePresence mode="wait">
                        {isLoadingTrack ? (
                          <motion.span
                            key="btn-load"
                            initial={{ opacity: 0, scale: 0.85 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.85 }}
                            transition={{ duration: 0.14 }}
                            className="inline-flex items-center gap-1.5"
                          >
                            <Loader2 className="w-3.5 h-3.5 text-[#00F0FF] animate-spin" aria-hidden="true" />
                            <span>Loading...</span>
                          </motion.span>
                        ) : isPlaying ? (
                          <motion.span
                            key="btn-pause"
                            initial={{ opacity: 0, scale: 0.85 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.85 }}
                            transition={{ duration: 0.14 }}
                            className="inline-flex items-center gap-1.5"
                          >
                            <Pause className="w-3.5 h-3.5 text-[#00F0FF]" aria-hidden="true" />
                            <span>Pause</span>
                          </motion.span>
                        ) : (
                          <motion.span
                            key="btn-play"
                            initial={{ opacity: 0, scale: 0.85 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.85 }}
                            transition={{ duration: 0.14 }}
                            className="inline-flex items-center gap-1.5"
                          >
                            <Play className="w-3.5 h-3.5 text-[#00F0FF]" aria-hidden="true" />
                            <span>Audition</span>
                          </motion.span>
                        )}
                      </AnimatePresence>
                    </motion.button>
                  </div>

                  <AnimatePresence>
                    {isLoadingTrack && (
                      <motion.div
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        transition={{ duration: 0.18 }}
                        className="flex items-center gap-2 rounded-lg bg-[#07090E]/85 border border-cyan-400/25 px-3 py-2 text-xs text-cyan-200"
                        data-testid="track-metadata-loading"
                      >
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-[#00F0FF]" aria-hidden="true" />
                        <span>{loadingStatusText}</span>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Interactive Playback Progress Scrubber */}
                  <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                    <span className="font-mono text-[11px] tabular-nums text-cyan-200 w-9 shrink-0">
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
                    <span className="font-mono text-[11px] tabular-nums text-slate-400 w-9 text-right shrink-0">
                      {formatDuration(trackMeta.durationSec)}
                    </span>
                  </div>
                </motion.div>
              ) : (
                <motion.p
                  key="no-track-empty"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.18 }}
                  className="text-xs text-slate-300/75 px-1"
                >
                  No track loaded yet. Select an audio file or load the built-in stereo demo track to preview the Acoustic Stage Monitor and encode to 5.1 AC3.
                </motion.p>
              )}
              </AnimatePresence>
            </motion.section>

            {/* Encoding & Export Rack */}
            <motion.section
              id="encoding-rack"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
              aria-label="Spatial Encoding and Format Settings"
              className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5 w-full min-w-0 overflow-hidden"
            >
              <div>
                <h2 className="font-display text-lg font-semibold text-white">
                  {exportFormat === '8d-spatial'
                    ? '8D Spatial Audio Processor'
                    : `5.1 ${exportFormat.toUpperCase()} Encoding Profile`}
                </h2>
                <AnimatePresence mode="wait">
                  <motion.p
                    key={`${exportFormat}-${spatialContainer}-${orbitPeriodSec}-${bitrateKbps}`}
                    initial={{ opacity: 0, y: 3 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -3 }}
                    transition={{ duration: 0.15 }}
                    className="text-xs font-mono text-emerald-200/85 mt-1"
                  >
                    {exportFormat === '8d-spatial'
                      ? `Mode: 360° Binaural (.${spatialContainer}) · ${orbitPeriodSec}s orbit · 48 kHz`
                      : exportFormat === 'ac3'
                        ? `Codec: ac3 · ${bitrateKbps} kbps · 48 kHz · 5.1 (6ch)`
                        : exportFormat === 'dts'
                          ? 'Codec: dca · 768 kbps · 48 kHz · 5.1 (6ch)'
                          : 'Codec: flac · Lossless · 48 kHz · 5.1 (6ch)'}
                  </motion.p>
                </AnimatePresence>
              </div>

              {/* Export / Processing Format Selector (AC3, DTS, FLAC, 8D Spatial) */}
              <div>
                <span className="block text-xs font-medium text-slate-200 mb-2">
                  Export &amp; Processing Format
                </span>
                <div
                  className="hardware-pill-track grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 rounded-xl"
                  role="group"
                  aria-label="Output audio format"
                >
                  {FORMAT_OPTIONS.map((opt) => {
                    const selected = exportFormat === opt.value;
                    const is8dOpt = opt.value === '8d-spatial';
                    return (
                      <motion.button
                        key={opt.value}
                        type="button"
                        whileHover={isConverting ? undefined : { y: -1 }}
                        whileTap={isConverting ? undefined : { scale: 0.96 }}
                        onClick={() => setExportFormat(opt.value)}
                        disabled={isConverting}
                        aria-pressed={selected}
                        data-testid={`format-btn-${opt.value}`}
                        className={`py-2 px-1.5 rounded-lg text-center transition-colors duration-160 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                          selected
                            ? is8dOpt
                              ? 'hardware-pill-active-violet text-white'
                              : 'hardware-pill-active-cyan text-white'
                            : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                        }`}
                      >
                        <span className="block font-mono text-xs font-semibold leading-tight">
                          {opt.label}
                        </span>
                        <span className="block font-mono text-[10px] text-slate-300/80 mt-0.5 leading-tight">
                          {opt.sub}
                        </span>
                      </motion.button>
                    );
                  })}
                </div>
              </div>

              <AnimatePresence mode="wait">
                {exportFormat === '8d-spatial' ? (
                  <motion.div
                    key="mode-8d-spatial"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    className="flex flex-col gap-3.5"
                    data-testid="spatial-8d-controls"
                  >
                    {/* 8D Output Container (.mp3 / .wav) */}
                    <div>
                      <span className="block text-xs font-medium text-slate-200 mb-2">
                        8D Audio Container
                      </span>
                      <div className="hardware-pill-track grid grid-cols-2 gap-1.5 p-1 rounded-xl">
                        {SPATIAL_CONTAINER_OPTIONS.map((opt) => (
                          <motion.button
                            key={opt.value}
                            type="button"
                            whileHover={isConverting ? undefined : { y: -1 }}
                            whileTap={isConverting ? undefined : { scale: 0.96 }}
                            onClick={() => setSpatialContainer(opt.value)}
                            disabled={isConverting}
                            aria-pressed={spatialContainer === opt.value}
                            data-testid={`container-btn-${opt.value}`}
                            className={`py-2 px-2 rounded-lg text-xs font-mono font-medium transition-colors duration-160 cursor-pointer whitespace-nowrap disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                              spatialContainer === opt.value
                                ? 'hardware-pill-active-cyan text-white'
                                : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                            }`}
                          >
                            {opt.label}
                          </motion.button>
                        ))}
                      </div>
                    </div>

                    {/* 360-Degree Orbit Speed */}
                    <div>
                      <span className="block text-xs font-medium text-slate-200 mb-2">
                        360° Rotation Speed
                      </span>
                      <div className="hardware-pill-track grid grid-cols-3 gap-1.5 p-1 rounded-xl">
                        {ORBIT_SPEED_OPTIONS.map((opt) => (
                          <motion.button
                            key={opt.value}
                            type="button"
                            whileHover={isConverting ? undefined : { y: -1 }}
                            whileTap={isConverting ? undefined : { scale: 0.96 }}
                            onClick={() => setOrbitPeriodSec(opt.value)}
                            disabled={isConverting}
                            aria-pressed={orbitPeriodSec === opt.value}
                            className={`py-2 px-1.5 rounded-lg text-[10px] sm:text-[11px] font-mono font-medium transition-colors duration-160 cursor-pointer min-w-0 truncate disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                              orbitPeriodSec === opt.value
                                ? 'hardware-pill-active-violet text-white'
                                : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                            }`}
                          >
                            {opt.label}
                          </motion.button>
                        ))}
                      </div>
                    </div>

                    {/* Spinning 8D Binaural Radar Indicator */}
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
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    className="flex flex-col gap-3.5"
                  >
                    {/* AC3 Bitrate selector */}
                    {exportFormat === 'ac3' && (
                      <div>
                        <span className="block text-xs font-medium text-slate-200 mb-2">
                          Target AC3 Bitrate
                        </span>
                        <div className="hardware-pill-track grid grid-cols-3 gap-1.5 p-1 rounded-xl">
                          {BITRATE_OPTIONS.map((opt) => (
                            <motion.button
                              key={opt.value}
                              type="button"
                              whileHover={isConverting ? undefined : { y: -1 }}
                              whileTap={isConverting ? undefined : { scale: 0.96 }}
                              onClick={() => setBitrateKbps(opt.value)}
                              disabled={isConverting}
                              aria-pressed={bitrateKbps === opt.value}
                              className={`py-2 px-1.5 sm:px-2 rounded-lg text-[11px] sm:text-xs font-mono font-medium transition-colors duration-160 cursor-pointer min-w-0 truncate disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                                bitrateKbps === opt.value
                                  ? 'hardware-pill-active-cyan text-white'
                                  : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                              }`}
                            >
                              {opt.label}
                            </motion.button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Spatial Upmix Profile */}
                    <div>
                      <span className="block text-xs font-medium text-slate-200 mb-2">
                        Spatial Upmix Matrix
                      </span>
                      <div className="hardware-pill-track grid grid-cols-3 gap-1.5 p-1 rounded-xl">
                        {UPMIX_OPTIONS.map((opt) => (
                          <motion.button
                            key={opt.value}
                            type="button"
                            whileHover={isConverting ? undefined : { y: -1 }}
                            whileTap={isConverting ? undefined : { scale: 0.96 }}
                            onClick={() => setUpmixProfile(opt.value)}
                            disabled={isConverting}
                            aria-pressed={upmixProfile === opt.value}
                            className={`py-2 px-1.5 sm:px-2 rounded-lg text-[10px] sm:text-xs font-medium transition-colors duration-160 cursor-pointer min-w-0 truncate disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                              upmixProfile === opt.value
                                ? 'hardware-pill-active-emerald text-white'
                                : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.04]'
                            }`}
                          >
                            {opt.label}
                          </motion.button>
                        ))}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Primary Convert CTA */}
              <motion.button
                type="button"
                whileHover={!sourceFile || isLoadingTrack || isConverting ? undefined : { y: -1.5 }}
                whileTap={!sourceFile || isLoadingTrack || isConverting ? undefined : { scale: 0.98 }}
                onClick={() => void handleConvert()}
                disabled={!sourceFile || isLoadingTrack || isConverting}
                data-testid="convert-primary-btn"
                className="hardware-cta-primary relative w-full py-3.5 px-5 rounded-xl font-semibold text-sm disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-300"
              >
                {sourceFile && !isLoadingTrack && !isConverting && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/35 to-transparent animate-cta-sheen"
                  />
                )}
                {isConverting ? (
                  <>
                    <Loader2 className="relative z-10 w-4 h-4 animate-spin" aria-hidden="true" />
                    <span className="relative z-10">
                      {exportFormat === '8d-spatial'
                        ? `Rendering 8D Spatial (.${spatialContainer})...`
                        : `Converting to 5.1 ${exportFormat.toUpperCase()}...`}
                    </span>
                  </>
                ) : (
                  <span className="relative z-10">
                    {exportFormat === '8d-spatial'
                      ? `Convert to 8D Spatial (.${spatialContainer})`
                      : `Convert to 5.1 ${exportFormat.toUpperCase()}`}
                  </span>
                )}
              </motion.button>

              {/* Progress Bar, Cancel Control, Active 8D Spinning Radar & User-Facing Status Log */}
              <AnimatePresence>
                {(isConverting || phase === 'completed') && (
                  <motion.div
                    key="conversion-progress-panel"
                    initial={{ opacity: 0, y: 8, scale: 0.985 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -5 }}
                    transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                    className="glass-subpanel rounded-xl p-3.5 flex flex-col gap-2.5"
                  >
                    {isConverting && exportFormat === '8d-spatial' && (
                      <Spatial8DRadar
                        compact
                        active
                        isConverting
                        orbitPeriodSec={orbitPeriodSec}
                      />
                    )}
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2 text-xs">
                      <span className="text-cyan-100 font-medium leading-snug inline-flex items-center gap-1.5">
                        {isConverting && (
                          <span className="w-1.5 h-1.5 rounded-full bg-[#00F0FF] animate-badge-breathe shrink-0" aria-hidden="true" />
                        )}
                        <span>{PHASE_LABELS[phase]}</span>
                      </span>
                      <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                        <span
                          className="font-mono tabular-nums text-[11px] text-slate-300"
                          data-testid="conversion-telemetry"
                        >
                          {progressTelemetry.elapsedLabel} · {progressTelemetry.etaLabel}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono tabular-nums text-cyan-300 font-semibold">
                            {progressPct}%
                          </span>
                          {isConverting && (
                            <motion.button
                              type="button"
                              whileTap={{ scale: 0.94 }}
                              onClick={handleCancelConversion}
                              aria-label="Cancel audio conversion"
                              data-testid="cancel-conversion-btn"
                              className="hardware-btn px-2.5 py-1 rounded-md text-[11px] font-medium text-rose-200 hover:text-white hover:border-rose-400/50 cursor-pointer"
                            >
                              Cancel
                            </motion.button>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="relative h-2 w-full rounded-full bg-slate-900 overflow-hidden">
                      <div
                        className="relative h-full w-full origin-left rounded-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-transform duration-200 ease-out overflow-hidden"
                        style={{ transform: `scaleX(${Math.max(0, Math.min(1, progressPct / 100)).toFixed(4)})` }}
                      >
                        {isConverting && (
                          <div className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent animate-progress-shine" />
                        )}
                      </div>
                    </div>
                    {isConverting && (
                      <p className="text-[11px] text-cyan-200/75 leading-snug">
                        {runtimeEnv === 'windows-desktop'
                          ? 'Background tray execution active — safe to minimize or close to tray while converting.'
                          : runtimeEnv === 'android-native'
                            ? 'Background service active — silent progress and completion alerts appear in the top system notification bar.'
                            : 'Off-thread streaming active — silent progress and completion alerts use your system notification bar.'}
                      </p>
                    )}
                    {conversionLogs.length > 0 && (
                      <ul
                        aria-label="Conversion status log"
                        className="mt-0.5 space-y-1 text-[11px] font-mono text-slate-300/90 leading-snug"
                        data-testid="conversion-status-log"
                      >
                        {conversionLogs.map((entry, idx) => (
                          <motion.li
                            key={`${idx}-${entry}`}
                            initial={{ opacity: 0, x: -6 }}
                            animate={{ opacity: 1, x: 0 }}
                            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                            className="break-words"
                          >
                            <span className="text-emerald-400/90 mr-1.5">›</span>
                            {entry}
                          </motion.li>
                        ))}
                      </ul>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>

              {/* User-Friendly Error State */}
              <AnimatePresence>
                {errorMessage && (
                  <motion.div
                    key={errorMessage}
                    initial={{ opacity: 0, y: 6, scale: 0.985 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -4, scale: 0.985 }}
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    role="alert"
                    className="animate-error-shake rounded-xl bg-rose-950/75 border border-rose-400/45 p-4 flex items-start gap-3 text-rose-100"
                  >
                    <AlertCircle className="w-5 h-5 text-rose-300 shrink-0 mt-0.5" aria-hidden="true" />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold text-rose-200">Conversion Failed</p>
                      <p className="text-xs text-rose-100/90 mt-1 leading-relaxed">{errorMessage}</p>
                    </div>
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.88 }}
                      onClick={() => setErrorMessage(null)}
                      aria-label="Dismiss conversion error"
                      className="text-rose-200 hover:text-white p-1 rounded cursor-pointer transition-colors"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </motion.button>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Download Ready Result & Channel Verification */}
              <AnimatePresence>
                {conversionResult && (
                  <motion.div
                    key={conversionResult.outputFilename}
                    initial={{ opacity: 0, y: 10, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -6, scale: 0.98 }}
                    transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                    className="rounded-xl bg-[#09151C]/96 border border-emerald-400/45 shadow-[0_0_24px_-8px_rgba(52,211,153,0.3)] p-4 flex flex-col gap-3"
                    data-testid="conversion-result"
                  >
                    <div className="flex items-start gap-2.5">
                      <motion.div
                        initial={{ scale: 0.5, rotate: -25 }}
                        animate={{ scale: 1, rotate: 0 }}
                        transition={{ type: 'spring', stiffness: 480, damping: 20 }}
                      >
                        <CheckCircle2
                          className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                      </motion.div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-white truncate">
                          {conversionResult.outputFilename}
                        </p>
                        <p className="text-[11px] sm:text-xs font-mono text-emerald-200/85 mt-1 tabular-nums flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="whitespace-nowrap">{formatFileSize(conversionResult.sizeBytes)}</span>
                          <span className="text-cyan-400/50" aria-hidden="true">·</span>
                          <span className="whitespace-nowrap">{conversionResult.codecLabel}</span>
                          <span className="text-cyan-400/50" aria-hidden="true">·</span>
                          <span className="whitespace-nowrap">48,000 Hz</span>
                          <span className="text-cyan-400/50" aria-hidden="true">·</span>
                          <span className="whitespace-nowrap">
                            {conversionResult.format === '8d-spatial'
                              ? '360° 8D Binaural'
                              : '5.1 Discrete'}
                          </span>
                        </p>
                      </div>
                    </div>

                    {conversionResult.channelRms && (
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 pt-1" aria-label="Encoded 5.1 channel RMS activity">
                        {(['FL', 'FR', 'C', 'LFE', 'SL', 'SR'] as ChannelId[]).map((chId, chIdx) => {
                          const val = conversionResult.channelRms?.[chId] ?? 0;
                          const pct = Math.min(100, Math.round(val * 260));
                          const barColor =
                            chId === 'LFE'
                              ? 'bg-emerald-400'
                              : chId === 'C'
                                ? 'bg-amber-400'
                                : chId === 'SL' || chId === 'SR'
                                  ? 'bg-violet-400'
                                  : 'bg-[#00F0FF]';
                          return (
                            <motion.div
                              key={chId}
                              initial={{ opacity: 0, y: 5 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.18, delay: 0.04 + chIdx * 0.025 }}
                              className="rounded-lg bg-[#07090E]/90 border border-slate-700/60 px-1.5 py-1.5 text-center shadow-inner"
                            >
                              <span className="block font-mono text-[10px] font-semibold text-slate-200">
                                {chId}
                              </span>
                              <div className="h-1 w-full rounded-full bg-slate-900 mt-1 overflow-hidden">
                                <motion.div
                                  initial={{ scaleX: 0 }}
                                  animate={{ scaleX: Math.max(0.06, pct / 100) }}
                                  transition={{ duration: 0.32, delay: 0.08 + chIdx * 0.025, ease: [0.16, 1, 0.3, 1] }}
                                  className={`h-full w-full rounded-full origin-left ${barColor}`}
                                />
                              </div>
                            </motion.div>
                          );
                        })}
                      </div>
                    )}

                    <AnimatePresence>
                      {downloadStatus && (
                        <motion.div
                          key={`${downloadStatus.state}-${downloadStatus.message}`}
                          initial={{ opacity: 0, y: 4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.22 }}
                          role={
                            downloadStatus.state === 'error' || downloadStatus.state === 'blocked'
                              ? 'alert'
                              : 'status'
                          }
                          aria-live="polite"
                          data-testid="download-status-banner"
                          className={`rounded-lg px-3 py-2 text-[11px] leading-relaxed border flex items-start gap-2 ${
                            downloadStatus.state === 'error'
                              ? 'bg-rose-950/60 border-rose-400/50 text-rose-100'
                              : downloadStatus.state === 'blocked'
                                ? 'bg-amber-950/55 border-amber-400/50 text-amber-100'
                                : downloadStatus.state === 'saving'
                                  ? 'bg-cyan-950/50 border-cyan-400/40 text-cyan-100'
                                  : 'bg-emerald-950/45 border-emerald-400/40 text-emerald-100'
                          }`}
                        >
                          {downloadStatus.state === 'saving' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 mt-0.5 text-cyan-300" aria-hidden="true" />
                          ) : downloadStatus.state === 'error' || downloadStatus.state === 'blocked' ? (
                            <AlertCircle
                              className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                                downloadStatus.state === 'error' ? 'text-rose-300' : 'text-amber-300'
                              }`}
                              aria-hidden="true"
                            />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-300" aria-hidden="true" />
                          )}
                          <span className="min-w-0 flex-1 break-words">{downloadStatus.message}</span>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    <div className="flex flex-col gap-2">
                      <motion.button
                        type="button"
                        whileHover={{ y: -1 }}
                        whileTap={{ scale: 0.98 }}
                        onClick={handleManualDownload}
                        disabled={downloadStatus?.state === 'saving'}
                        data-testid="download-file-btn"
                        className="hardware-cta-primary w-full py-2.5 px-4 min-h-[40px] rounded-lg font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-cyan-300"
                      >
                        <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>Download File</span>
                        <span className="font-mono text-[10px] opacity-85">
                          ({conversionResult.format === '8d-spatial' ? '8D' : `5.1 ${conversionResult.format.toUpperCase()}`})
                        </span>
                      </motion.button>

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
                          <div
                            className="grid grid-cols-2 gap-2"
                            data-testid="download-fallback-actions"
                          >
                            <motion.button
                              type="button"
                              whileTap={{ scale: 0.96 }}
                              onClick={() => void handleShareFallback()}
                              data-testid="share-file-btn"
                              className="hardware-btn py-2 px-3 min-h-[38px] rounded-lg text-[11px] font-medium text-cyan-100 hover:text-white flex items-center justify-center gap-1.5 cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-300"
                            >
                              <Share2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>Share / Save</span>
                            </motion.button>

                            {caps.isAndroidNative ? (
                              <motion.button
                                type="button"
                                whileTap={{ scale: 0.96 }}
                                onClick={() => void handleOpenNativeFallback()}
                                data-testid="open-file-btn"
                                className="hardware-btn py-2 px-3 min-h-[38px] rounded-lg text-[11px] font-medium text-cyan-100 hover:text-white flex items-center justify-center gap-1.5 cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-300"
                              >
                                <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                <span>Open File</span>
                              </motion.button>
                            ) : (
                              <a
                                href={conversionResult.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                data-testid="open-file-link"
                                className="hardware-btn py-2 px-3 min-h-[38px] rounded-lg text-[11px] font-medium text-cyan-100 hover:text-white flex items-center justify-center gap-1.5 focus-visible:outline-2 focus-visible:outline-cyan-300"
                              >
                                <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                <span>Open File</span>
                              </a>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.section>
          </div>

          {/* Right Column: Interactive 6-Channel Acoustic Stage Monitor */}
          <div className="studio-column lg:col-span-7 w-full min-w-0">
            <AcousticStageMonitor
              channels={channels}
              liveLevelsRef={liveLevelsRef}
              energyProfile={energyProfile}
              activityMode={activityMode}
              spatialMode={exportFormat}
              selectedChannel={selectedChannel}
              activeSweepChannel={activeSweepChannel}
              onSelectChannel={setSelectedChannel}
              onUpdateGain={handleUpdateGain}
              onToggleMute={handleToggleMute}
              onToggleSolo={handleToggleSolo}
              onTriggerCalibrationTone={handleTriggerCalibrationTone}
              onRunSweep={handleRunSweep}
              onResetChannels={handleResetChannels}
            />
          </div>
        </div>

        {/* Creative Thinking & Appreciation Card */}
        <CreativeThinkingCard />
      </main>
    </div>
  );
}
