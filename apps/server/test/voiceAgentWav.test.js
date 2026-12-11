import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { encodeWav, parseWav } from '../src/agent/wav.ts';

test('WAV：15秒与0.3秒边界可用，PCM与SHA256精确', () => {
  for (const samples of [4800, 240000]) {
    const pcm = Buffer.alloc(samples * 2, 1), wav = encodeWav(pcm), parsed = parseWav(wav);
    assert.deepEqual(parsed.pcm, pcm);
    assert.equal(parsed.audioMs, samples / 16);
    assert.equal(parsed.inputSha256, createHash('sha256').update(wav).digest('hex'));
  }
});

test('WAV：支持LIST奇数填充，最多八个块', () => {
  const wav = encodeWav(Buffer.alloc(9600)), extra = Buffer.from([76, 73, 83, 84, 1, 0, 0, 0, 65, 0]);
  for (const n of [1, 6]) {
    const decorated = Buffer.concat([wav.subarray(0, 36), ...Array(n).fill(extra), wav.subarray(36)]);
    decorated.writeUInt32LE(decorated.length - 8, 4);
    assert.equal(parseWav(decorated).audioMs, 300);
  }
  const excess = Buffer.concat([wav.subarray(0, 36), ...Array(7).fill(extra), wav.subarray(36)]);
  excess.writeUInt32LE(excess.length - 8, 4);
  assert.throws(() => parseWav(excess), { code: 'AGENT_BAD_AUDIO' });
});

test('WAV：15.1秒、短音频、错误格式、长度与块结构被精确拒绝', () => {
  assert.throws(() => parseWav(encodeWav(Buffer.alloc(483200))), { code: 'AGENT_AUDIO_TOO_LONG' });
  assert.throws(() => parseWav(encodeWav(Buffer.alloc(9598))), { code: 'AGENT_BAD_AUDIO' });
  for (const mutate of [
    wav => wav.write('RIFX', 0), wav => wav.write('NONE', 8), wav => wav.writeUInt32LE(1, 4),
    wav => wav.writeUInt16LE(3, 20), wav => wav.writeUInt16LE(2, 22),
    wav => wav.writeUInt32LE(8000, 24), wav => wav.writeUInt32LE(1000, 28),
    wav => wav.writeUInt16LE(4, 32), wav => wav.writeUInt16LE(24, 34),
    wav => wav.write('LIST', 12), wav => wav.writeUInt32LE(999999, 40),
    wav => wav.writeUInt32LE(0, 40), wav => wav.writeUInt32LE(9599, 40),
    ...[0, 8, 12, 36].map(offset => wav => { wav[offset] |= 0x80; }),
  ]) {
    const wav = encodeWav(Buffer.alloc(9600)); mutate(wav);
    assert.throws(() => parseWav(wav), { code: 'AGENT_BAD_AUDIO' });
  }
  assert.throws(() => parseWav(Buffer.alloc(43)), { code: 'AGENT_BAD_AUDIO' });
  assert.throws(() => parseWav(Buffer.alloc(524289)), { code: 'AGENT_BAD_AUDIO' });
});
