import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { HttpError } from '../lib/http.js';
import { detectVideo } from '../lib/images.js';
import { DEFAULT_CHARACTER_SECONDS, isCharacterSeconds, isRecord } from '../../../../packages/shared/src/consumer.ts';
import type { Context } from './types.ts';

const exec = promisify(execFile);
const MAX_CONCURRENT_CONVERSIONS = 2;
const MAX_QUEUED_CONVERSIONS = 6;
let activeConversions = 0;
const conversionWaiters: Array<() => void> = [];

export async function withConversionSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeConversions >= MAX_CONCURRENT_CONVERSIONS) {
    if (conversionWaiters.length >= MAX_QUEUED_CONVERSIONS) {
      throw new HttpError(503, 'RECORDING_BUSY', '当前视频处理较忙，请稍后重试上传');
    }
    await new Promise<void>(resolve => { conversionWaiters.push(resolve); });
  } else {
    activeConversions += 1;
  }
  try {
    return await task();
  } finally {
    const next = conversionWaiters.shift();
    if (next) next();
    else activeConversions -= 1;
  }
}

export interface Recording {
  id: number; device_id: number; session_id: number | null; test_access_id: number | null;
  token: string; storage_key: string; source_storage_key: string | null;
  byte_size: number; created_at: number; expires_at: number; purged_at: number | null;
  duration_seconds: number;
}
export type RecordingContext = Pick<Context, 'db' | 'storage' | 'now' | 'config'>;
export async function recordingView(ctx: RecordingContext, row: Recording, origin?: string) {
  if (ctx.now() >= row.expires_at || row.purged_at !== null)
    throw new HttpError(410, 'RECORDING_EXPIRED', '视频领取已过期');
  const base = ctx.config.publicBaseUrl || origin || '';
  const url = `${base}/api/consumer/recordings/${row.token}`;
  return { url, qrSvg: await QRCode.toString(url, { type: 'svg' }), expiresAt: row.expires_at, durationSeconds: row.duration_seconds };
}

/** 浏览器流式WebM常不写容器时长，按真实视频包时间确认，不能补帧拉长短片。 */
export async function convertRecording(
  buffer: Buffer,
  seconds = DEFAULT_CHARACTER_SECONDS,
  log?: { warn?: (obj: Record<string, unknown>, msg: string) => void },
  options?: { slotted?: boolean },
): Promise<Buffer> {
  if (!isCharacterSeconds(seconds)) throw new Error('角色录像时长无效');
  const video = detectVideo(buffer);
  if (!video) throw new HttpError(422, 'INVALID_RECORDING', '视频文件头无效，请重新录制');
  const demuxer = video.ext === 'webm' ? 'matroska' : 'mov';
  const run = async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sl-recording-'));
    const input = path.join(directory, 'input'), output = path.join(directory, 'output.mp4');
    try {
      await fs.writeFile(input, buffer);
      let raw: string;
      try {
        raw = (await exec(process.env.FFPROBE_BIN || 'ffprobe', ['-v', 'error', '-protocol_whitelist', 'file',
          '-f', demuxer,
          '-select_streams', 'v:0', '-show_streams', '-show_format', '-show_packets',
          '-show_entries', 'format=format_name:stream=codec_type,width,height:packet=pts_time,duration_time',
          '-of', 'json', input], { timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024 })).stdout;
      } catch (error) {
        const info = isRecord(error) ? { code: error.code, killed: error.killed, signal: error.signal } : {};
        log?.warn?.(info, 'ffprobe failed for character recording');
        if (isRecord(error) && error.code === 'ENOENT')
          throw new HttpError(503, 'RECORDING_UNAVAILABLE', '视频处理服务尚未就绪，请联系工作人员');
        throw new HttpError(422, 'INVALID_RECORDING', '视频无法读取，请重试上传');
      }
      const info: unknown = JSON.parse(raw);
      if (!isRecord(info) || !Array.isArray(info.streams) || !Array.isArray(info.packets) || !isRecord(info.format))
        throw new HttpError(422, 'INVALID_RECORDING', '视频缺少有效画面');
      const stream: unknown = info.streams[0];
      if (!isRecord(stream) || stream.codec_type !== 'video' || typeof stream.width !== 'number' ||
          typeof stream.height !== 'number' || stream.width < 16 || stream.height < 16 ||
          stream.width * stream.height > 4_194_304 || stream.width > 3840 || stream.height > 3840 ||
          typeof info.format.format_name !== 'string' || !/(webm|matroska|mov|mp4)/.test(info.format.format_name))
        throw new HttpError(422, 'INVALID_RECORDING', '视频格式或尺寸不支持');
      let first = Infinity, last = -Infinity;
      for (const packet of info.packets) {
        if (!isRecord(packet) || typeof packet.pts_time !== 'string') continue;
        const pts = Number(packet.pts_time), duration = Number(packet.duration_time ?? 0);
        if (!Number.isFinite(pts) || !Number.isFinite(duration)) continue;
        first = Math.min(first, pts); last = Math.max(last, pts + duration);
      }
      if (!Number.isFinite(last - first) || last - first < seconds || last - first > seconds + 10 ||
          info.packets.length > (seconds + 10) * 60)
        throw new HttpError(422, 'RECORDING_DURATION', `未收到完整${seconds}秒录像，不能生成领取码`);
      try {
        await exec(process.env.FFMPEG_BIN || 'ffmpeg', ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file',
          '-f', demuxer,
          '-i', input, '-map', '0:v:0', '-an', '-t', String(seconds), '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=24',
          '-c:v', 'libx264', '-threads', '2', '-preset', 'fast', '-crf', '23',
          '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output], { timeout: 90000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
      } catch (error) {
        const info = isRecord(error) ? { code: error.code, killed: error.killed, signal: error.signal } : {};
        log?.warn?.(info, 'ffmpeg failed for character recording');
        if (isRecord(error) && error.code === 'ENOENT')
          throw new HttpError(503, 'RECORDING_UNAVAILABLE', '视频处理服务尚未就绪，请联系工作人员');
        throw new HttpError(422, 'RECORDING_CONVERT_FAILED', '视频处理失败，请重试上传');
      }
      return await fs.readFile(output);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  };
  return options?.slotted ? run() : withConversionSlot(run);
}
export async function saveRecording(ctx: RecordingContext, deviceId: number,
  parent: { sessionId: number | null; testId: number | null }, bytes: Buffer, original: Buffer, seconds: number) {
  const key = await ctx.storage.put('recordings', bytes, 'mp4');
  let sourceKey: string | null = null;
  try {
    if (ctx.config.consumer.testDeviceIds?.includes(deviceId))
      sourceKey = await ctx.storage.put('recording-sources', original, 'bin');
    const id = ctx.db.prepare(`INSERT INTO character_recording
      (device_id,session_id,test_access_id,token,storage_key,source_storage_key,byte_size,created_at,expires_at,duration_seconds) VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run(deviceId, parent.sessionId, parent.testId, randomBytes(32).toString('hex'),
        key, sourceKey, bytes.length, ctx.now(), ctx.now() + 86400000, seconds).lastInsertRowid;
    return ctx.db.prepare<Recording>('SELECT * FROM character_recording WHERE id=?').get(id)!;
  } catch (error) {
    await ctx.storage.remove(key);
    if (sourceKey) await ctx.storage.remove(sourceKey);
    throw error;
  }
}
export async function purgeExpiredRecordings(ctx: Pick<Context, 'db' | 'storage' | 'now'>) {
  const t = ctx.now();
  const select = ctx.db.prepare<Recording>(
    'SELECT * FROM character_recording WHERE expires_at<=? AND purged_at IS NULL AND id>? ORDER BY id LIMIT 200',
  );
  const mark = ctx.db.prepare('UPDATE character_recording SET purged_at=? WHERE id=? AND purged_at IS NULL');
  let purged = 0;
  let lastId = 0;
  for (;;) {
    const rows = select.all(t, lastId);
    if (!rows.length) break;
    const doneIds: number[] = [];
    for (const row of rows) {
      lastId = row.id;
      try {
        await ctx.storage.remove(row.storage_key);
        if (row.source_storage_key) await ctx.storage.remove(row.source_storage_key);
      } catch {
        continue;
      }
      doneIds.push(row.id);
    }
    if (doneIds.length) {
      purged += ctx.db.transaction(() => {
        let count = 0;
        for (const id of doneIds) count += mark.run(t, id).changes;
        return count;
      })();
    }
  }
  return { purged };
}
