import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const server = process.argv[2];
if (!server || !path.isAbsolute(server)) throw new Error('需要绝对服务端目录');
const exec = promisify(execFile), directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sl-codec-check-'));
try {
  const input = path.join(directory, 'test.webm'), output = path.join(directory, 'output.mp4');
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x240:rate=12',
    '-t', '20.5', '-an', '-c:v', 'libvpx', '-b:v', '150k', input], { timeout: 30000 });
  const { convertRecording } = await import(pathToFileURL(path.join(server, 'src/consumer/recordings.ts')).href);
  await fs.writeFile(output, await convertRecording(await fs.readFile(input)));
  const info = JSON.parse((await exec('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', output])).stdout);
  assert.equal(info.streams[0].codec_name, 'h264');
  assert.equal(info.streams[0].pix_fmt, 'yuv420p');
  assert.equal(Number(info.format.duration), 20);
  console.log('PASS 服务器实际视频处理：合成测试图20.5秒WebM转换20秒H264/yuv420p MP4；无摄像头、无上游生成、无生产数据写入');
} finally { await fs.rm(directory, { recursive: true, force: true }); }
