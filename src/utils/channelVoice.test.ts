import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  CHANNEL_VOICE_AUDIO_URLS,
  CHANNEL_VOICE_LABELS,
  cancelChannelVoice,
  getChannelVoiceLabel,
  speakChannelName,
} from './channelVoice';

test('CHANNEL_VOICE_LABELS maps every 5.1 channel to its spoken English announcement', () => {
  assert.equal(getChannelVoiceLabel('FL'), 'Front Left');
  assert.equal(getChannelVoiceLabel('C'), 'Center Channel');
  assert.equal(getChannelVoiceLabel('FR'), 'Front Right');
  assert.equal(getChannelVoiceLabel('LFE'), 'Subwoofer');
  assert.equal(getChannelVoiceLabel('SL'), 'Surround Left');
  assert.equal(getChannelVoiceLabel('SR'), 'Surround Right');
  assert.equal(Object.keys(CHANNEL_VOICE_LABELS).length, 6);
});

test('CHANNEL_VOICE_AUDIO_URLS points to valid bundled spoken voice clips for all 6 channels', () => {
  const channels = ['FL', 'C', 'FR', 'LFE', 'SL', 'SR'] as const;
  for (const ch of channels) {
    const url = CHANNEL_VOICE_AUDIO_URLS[ch];
    assert.ok(url.startsWith('/assets/voice/'));
    const diskPath = path.join(process.cwd(), 'public', url.replace(/^\/+/, ''));
    assert.ok(fs.existsSync(diskPath), `Missing voice clip: ${diskPath}`);
    assert.ok(fs.statSync(diskPath).size > 4000, `Voice clip too small: ${diskPath}`);
  }
});

test('speakChannelName and cancelChannelVoice degrade safely and invoke onFallback without browser speechSynthesis', () => {
  let fallbackCalls = 0;
  assert.equal(
    speakChannelName('C', {
      onFallback: () => {
        fallbackCalls += 1;
      },
    }),
    false,
  );
  assert.equal(fallbackCalls, 1);
  assert.doesNotThrow(() => cancelChannelVoice());
});
