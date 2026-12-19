import type { ChannelId } from './audioTypes';

export const CHANNEL_VOICE_LABELS: Record<ChannelId, string> = {
  FL: 'Front Left',
  C: 'Center Channel',
  FR: 'Front Right',
  LFE: 'Subwoofer',
  SL: 'Surround Left',
  SR: 'Surround Right',
};

let activeSpeechToken = 0;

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
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore browser speech cancel failures
  }
}

export interface SpeakChannelOptions {
  onEnd?: () => void;
  rate?: number;
  pitch?: number;
}

/**
 * Announces the tapped 5.1 channel in English via the browser's built-in Web Speech API
 * (zero network latency, works offline across Web, Android, and Windows).
 */
export function speakChannelName(
  channelId: ChannelId,
  options: SpeakChannelOptions = {},
): boolean {
  const token = ++activeSpeechToken;
  const finish = () => {
    if (token === activeSpeechToken) {
      options.onEnd?.();
    }
  };

  if (
    typeof window === 'undefined' ||
    !('speechSynthesis' in window) ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    return false;
  }

  try {
    const synth = window.speechSynthesis;
    synth.cancel();

    const utterance = new SpeechSynthesisUtterance(CHANNEL_VOICE_LABELS[channelId]);
    utterance.lang = 'en-US';
    utterance.rate = options.rate ?? 0.96;
    utterance.pitch = options.pitch ?? 1.0;
    utterance.volume = 1.0;

    const voice = pickEnglishVoice(synth);
    if (voice) {
      utterance.voice = voice;
    }

    utterance.onend = finish;
    utterance.onerror = finish;

    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
