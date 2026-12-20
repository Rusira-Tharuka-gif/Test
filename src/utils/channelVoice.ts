import type { ChannelId } from './audioTypes';

export const CHANNEL_VOICE_LABELS: Record<ChannelId, string> = {
  FL: 'Front Left',
  C: 'Center Channel',
  FR: 'Front Right',
  LFE: 'Subwoofer',
  SL: 'Surround Left',
  SR: 'Surround Right',
};

export const CHANNEL_VOICE_AUDIO_URLS: Record<ChannelId, string> = {
  FL: '/assets/voice/FL.mp3',
  C: '/assets/voice/C.mp3',
  FR: '/assets/voice/FR.mp3',
  LFE: '/assets/voice/LFE.mp3',
  SL: '/assets/voice/SL.mp3',
  SR: '/assets/voice/SR.mp3',
};

let activeSpeechToken = 0;
let fallbackTimerId: number | null = null;
let speakStartTimerId: number | null = null;

function clearVoiceTimers(): void {
  if (typeof window === 'undefined') return;
  if (fallbackTimerId !== null) {
    window.clearTimeout(fallbackTimerId);
    fallbackTimerId = null;
  }
  if (speakStartTimerId !== null) {
    window.clearTimeout(speakStartTimerId);
    speakStartTimerId = null;
  }
}

function pickEnglishVoice(synth: SpeechSynthesis): SpeechSynthesisVoice | null {
  const voices = synth.getVoices();
  if (!voices || voices.length === 0) return null;

  const preferred =
    voices.find((v) => v.lang.toLowerCase() === 'en-us' && /natural|google|samantha|aria|jenny|mark|david/i.test(v.name)) ||
    voices.find((v) => v.lang.toLowerCase() === 'en-us') ||
    voices.find((v) => v.lang.toLowerCase().startsWith('en-gb')) ||
    voices.find((v) => v.lang.toLowerCase().startsWith('en'));

  return preferred ?? null;
}

export function getChannelVoiceLabel(channelId: ChannelId): string {
  return CHANNEL_VOICE_LABELS[channelId];
}

export function cancelChannelVoice(): void {
  activeSpeechToken += 1;
  clearVoiceTimers();
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const synth = window.speechSynthesis;
    if (synth.speaking || synth.pending) {
      synth.cancel();
    }
  } catch {
    // Ignore browser speech cancel failures
  }
}

export interface SpeakChannelOptions {
  onEnd?: () => void;
  onFallback?: () => void;
  fallbackTimeoutMs?: number;
  rate?: number;
  pitch?: number;
}

/**
 * Announces the tapped 5.1 channel in English via the browser's built-in Web Speech API
 * (zero network latency, works offline across Web, Android, and Windows).
 * Automatically invokes `onFallback` when speech synthesis is unavailable, errors,
 * or fails to begin speaking within `fallbackTimeoutMs`.
 */
export function speakChannelName(
  channelId: ChannelId,
  options: SpeakChannelOptions = {},
): boolean {
  const token = ++activeSpeechToken;
  clearVoiceTimers();

  let ended = false;
  let started = false;
  let fellBack = false;

  const triggerFallback = () => {
    if (token !== activeSpeechToken || fellBack || started) return;
    fellBack = true;
    if (fallbackTimerId !== null && typeof window !== 'undefined') {
      window.clearTimeout(fallbackTimerId);
      fallbackTimerId = null;
    }
    options.onFallback?.();
  };

  const finish = () => {
    if (token !== activeSpeechToken || ended) return;
    ended = true;
    clearVoiceTimers();
    options.onEnd?.();
  };

  if (
    typeof window === 'undefined' ||
    !('speechSynthesis' in window) ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    triggerFallback();
    return false;
  }

  try {
    const synth = window.speechSynthesis;
    const needsCancel = synth.speaking || synth.pending;

    if (synth.paused) {
      try {
        synth.resume();
      } catch {
        // Ignore resume errors on restricted browsers
      }
    }

    const timeoutMs = options.fallbackTimeoutMs ?? 1100;
    fallbackTimerId = window.setTimeout(() => {
      if (!started) {
        triggerFallback();
      }
    }, timeoutMs);

    const startSpeaking = () => {
      if (token !== activeSpeechToken || ended) return;
      try {
        if (synth.paused) {
          synth.resume();
        }
        const utterance = new SpeechSynthesisUtterance(CHANNEL_VOICE_LABELS[channelId]);
        utterance.lang = 'en-US';
        utterance.rate = options.rate ?? 0.96;
        utterance.pitch = options.pitch ?? 1.0;
        utterance.volume = 1.0;

        const voice = pickEnglishVoice(synth);
        if (voice) {
          utterance.voice = voice;
        }

        utterance.onstart = () => {
          if (token !== activeSpeechToken) return;
          started = true;
          if (fallbackTimerId !== null) {
            window.clearTimeout(fallbackTimerId);
            fallbackTimerId = null;
          }
        };
        utterance.onend = finish;
        utterance.onerror = () => {
          if (!started) {
            triggerFallback();
          } else {
            finish();
          }
        };

        synth.speak(utterance);
      } catch {
        triggerFallback();
      }
    };

    if (needsCancel) {
      synth.cancel();
      speakStartTimerId = window.setTimeout(() => {
        speakStartTimerId = null;
        startSpeaking();
      }, 35);
    } else {
      startSpeaking();
    }

    return true;
  } catch {
    triggerFallback();
    return false;
  }
}
