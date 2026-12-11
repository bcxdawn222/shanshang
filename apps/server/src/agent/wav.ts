import { createHash } from 'node:crypto';
import { HttpError } from '../lib/http.js';

export const MAX_AUDIO_BYTES = 512 * 1024;

/** Validate the complete RIFF structure before using its PCM or duration. */
export function parseWav(buf: Buffer): { pcm: Buffer; audioMs: number; inputSha256: string } {
  const bad = () => new HttpError(400, 'AGENT_BAD_AUDIO', '音频格式不正确');
  if (buf.length < 44 || buf.length > MAX_AUDIO_BYTES ||
      buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE' ||
      buf.readUInt32LE(4) !== buf.length - 8) throw bad();
  let offset = 12, chunks = 0;
  let hasFormat = false;
  let pcm: Buffer | undefined;
  while (offset < buf.length) {
    if (++chunks > 8 || offset + 8 > buf.length) throw bad();
    const id = buf.toString('latin1', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4), start = offset + 8;
    const end = start + size, next = end + (size & 1);
    if (end > buf.length || next > buf.length) throw bad();
    if (id === 'fmt ') {
      if (hasFormat || pcm || size < 16 || buf.readUInt16LE(start) !== 1 ||
          buf.readUInt16LE(start + 2) !== 1 || buf.readUInt32LE(start + 4) !== 16000 ||
          buf.readUInt32LE(start + 8) !== 32000 || buf.readUInt16LE(start + 12) !== 2 ||
          buf.readUInt16LE(start + 14) !== 16) throw bad();
      hasFormat = true;
    } else if (id === 'data') {
      if (!hasFormat || pcm || !size || size % 2) throw bad();
      pcm = buf.subarray(start, end);
    }
    offset = next;
  }
  if (!pcm || pcm.length < 9600) throw bad();
  if (pcm.length > 480000) throw new HttpError(400, 'AGENT_AUDIO_TOO_LONG', '录音不能超过15秒');
  return { pcm, audioMs: Math.round(pcm.length / 32), inputSha256: createHash('sha256').update(buf).digest('hex') };
}

/** Wrap already validated PCM for providers accepting WAV rather than raw PCM. */
export function encodeWav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(pcm.length + 36, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
