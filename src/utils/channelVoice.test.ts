import assert from 'node:assert/strict';
import test from 'node:test';
import {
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

test('speakChannelName and cancelChannelVoice degrade safely without browser speechSynthesis', () => {
  assert.equal(speakChannelName('C'), false);
  assert.doesNotThrow(() => cancelChannelVoice());
});
