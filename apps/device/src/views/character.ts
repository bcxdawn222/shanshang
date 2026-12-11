import { button, h } from '../dom.js';
import { beginCharacter, beginTest, characterAction, getCachedCharacterAds, hasCatalogCache, loadCatalog, orderRequest, testAction } from '../consumerApi.ts';
import { tryonStream } from './tryonCamera.ts';
import { createCameraWarmup } from './cameraWarmup.ts';
import { createXmaxSession, waitForXmaxCleanup } from './xmaxSession.ts';
import type { Entry } from './consumerCatalog.ts';
import { DEFAULT_CHARACTER_SECONDS, isCharacterSeconds, type SessionView, type TestAccessView } from '../../../../packages/shared/src/consumer.ts';
import { runtimeFailure } from '../devicePerformance.ts';
import { createCharacterRecording } from './characterRecording.ts';
import { createCharacterAdFloat } from './characterAdFloat.ts';
import { reportDiagnostic, reportPlaybackIssue } from '../diagnosticQueue.ts';
import { observePlayback } from './diagnostics.ts';
import { resetIdle } from '../idle.js';
import { isDegraded } from '../../../../packages/shared/src/antiDevtool.ts';

let active = false;
type FailureStage = 'camera' | 'session' | 'sdk' | 'recording' | 'session_ready'
  | 'heartbeat' | 'page_visibility' | 'prepare_timeout' | 'session_state';
export const isCharacterActive = () => active;
export function characterEntry(orderNo: string, testContentId?: number, requestedSeconds = DEFAULT_CHARACTER_SECONDS, inviteCode?: string): Entry {
  const free = testContentId !== undefined;
  return { fullscreen: true, render(root, nav) {
    const body = h('div', { class: 'character-view' });
    root.append(body);
    const stage = h('div', { class: 'character-stage' });
    const prepared = createCameraWarmup(stage, false).take();
    const original = prepared.local;
    original.className = 'character-camera';
    const output = h('div', { class: 'character-output' });
    const status = h('p', { class: 'consumer-status', role: 'status' }, '正在连接摄像头…');
    const progress = h('progress', { class: 'character-recording-progress', max: requestedSeconds, value: 0,
      'aria-label': '录制进度', hidden: true });
    stage.append(original, output);
    const camera = prepared.camera;
    const playback = observePlayback({
      scene: 'character', local: camera.video, output,
      resultVisible: () => output.classList.contains('is-ready') && !output.hidden,
    }, reportPlaybackIssue);
    let disposed = false, ending = false, ready = false, session: SessionView | TestAccessView | null = null, offset = 0;
    let seconds = requestedSeconds, heartbeatInFlight = false, lastServerNow = 0, deliveryBusy = false;
    let connection: { disconnect(): Promise<void> } | null = null;
    let recording: ReturnType<typeof createCharacterRecording> | undefined;
    active = true;
    function leave(go: () => void) {
      if (ending) {
        if (recording?.hasUnsavedVideo && !window.confirm('视频尚未上传完成，离开会丢失本次录像。确定离开？')) return;
        go();
        return;
      }
      if (recording?.hasUnsavedVideo) {
        const prompt = !free && ready
          ? `正在录制${seconds}秒角色视频，提前结束不会自动退款且离开将无法生成完整录像。确定离开？`
          : `正在录制${seconds}秒角色视频，离开将无法生成完整录像。确定离开？`;
        if (!window.confirm(prompt)) return;
      } else if (!free && ready) {
        if (!window.confirm('提前结束不会自动退款，确定结束？')) return;
      }
      void finish('user_stop');
      go();
    }
    const end = button('取消连接', () => leave(() => nav.back()));
    body.append(stage, h('div', { class: 'character-hud' }, status, progress,
      h('div', { class: 'character-controls' },
        button('‹ 返回', () => leave(() => nav.back()), 'btn btn-ghost'), end,
        button('返回首页', () => leave(() => nav.home()), 'btn btn-ghost'))));
    const adFloat = createCharacterAdFloat(body, getCachedCharacterAds());
    if (!hasCatalogCache()) {
      void loadCatalog().then(catalog => {
        if (!disposed) adFloat.update(catalog.characterAds);
      }).catch(() => {});
    }
    function accept(value: SessionView | TestAccessView) {
      if (!isCharacterSeconds(value.durationSeconds)) throw new Error('角色会话未返回有效时长');
      if (session && session.id === value.id) {
        const rank = (s: string) => (s === 'ended' || s === 'failed' ? 2 : s === 'active' ? 1 : 0);
        const prevRank = rank(session.state);
        const nextRank = rank(value.state);
        if (nextRank < prevRank) return;
        if (nextRank === prevRank && value.serverNow < lastServerNow) return;
      }
      lastServerNow = value.serverNow;
      session = value; offset = value.serverNow - Date.now();
      seconds = value.durationSeconds; progress.max = seconds;
    }
    const action = free ? testAction : characterAction;
    async function disconnect() {
      const current = connection;
      connection = null;
      if (current) await current.disconnect();
      output.hidden = true;
    }
    function showFailure(error: unknown, stage: FailureStage) {
      if (disposed) return;
      void reportDiagnostic(error, 'error', stage, 'CHARACTER_INTERRUPTED');
      status.textContent = `角色生成未完成：${error instanceof Error ? error.message : '未收到有效画面，请返回重新选择'}${free ? '' : '；请在原订单核验退款'}`;
      runtimeFailure(stage === 'camera' ? 'camera' : 'session');
    }
    async function finish(reason: 'completed' | 'user_stop' | 'system_error', failure?: unknown,
      stage: FailureStage = 'session') {
      if (ending) return;
      ending = true;
      playback.dispose();
      progress.hidden = true;
      end.disabled = true;
      if (reason === 'system_error') showFailure(failure, stage);
      let recorded = false;
      try {
        if (ready && recording) {
          if (reason === 'completed') {
            try { await recording.stop(); recorded = true; }
            catch (error) {
              reason = 'system_error';
              showFailure(error, 'recording');
              recording.dispose();
            }
          }
          else recording.dispose();
        }
        await disconnect().catch(error => console.error('[character] 连接断开失败，继续通知服务端结案', error));
        prepared.release();
        if (session) {
          const endSession = async () => {
            if (!session) return;
            accept(await action(session.id, 'end', { reason }));
            if (!free && (session.state === 'ended' || session.state === 'failed') && typeof Event === 'function') {
              window.dispatchEvent(new Event('shanshang:consumer-order-finished'));
            }
          };
          try {
            await endSession();
          } catch (endError) {
            if (!disposed && recorded && reason === 'completed') {
              status.textContent = `连接已停止，订单状态需核验：${endError instanceof Error ? endError.message : '网络异常'}`;
              adFloat.setHidden(true);
              await recording?.show();
              return;
            }
            throw endError;
          }
        }
        if (!disposed && reason !== 'system_error') {
          if (reason === 'completed') {
            if (session?.state === 'ended') {
              status.textContent = '录像完成';
              adFloat.setHidden(true);
              await recording?.show();
            } else {
              recording?.dispose();
              status.textContent = free
                ? '角色生成未完成，请返回重新选择'
                : '角色生成未完成，请在原订单核验退款';
            }
          } else {
            status.textContent = '已结束体验';
          }
        }
      } catch (e) {
        if (!disposed) status.textContent = `连接已停止，订单状态需核验：${e instanceof Error ? e.message : '网络异常'}`;
      } finally {
        await disconnect().catch(error => console.error('[character] 连接释放失败', error));
        prepared.release();
        if (!disposed) {
          active = deliveryBusy;
          if (!active) resetIdle();
          end.disabled = false;
          end.textContent = '返回角色列表';
        }
      }
    }
    async function firstFrame() {
      if (disposed || ending || ready || !session) return;
      ready = true;
      try {
        output.classList.add('is-ready');
        playback.phase('recording_prepare');
        status.textContent = '正在准备录像…';
        await recording?.start();
        if (disposed || ending) return;
        accept(await action(session.id, 'ready'));
        if (disposed || ending) return;
        if (session.state !== 'active') { await finish('system_error', undefined, 'session_ready'); return; }
        playback.phase('result');
        progress.hidden = false;
        end.textContent = '放弃录制';
        status.textContent = `正在录制 · 剩余${seconds}秒`;
      } catch (error) { await finish('system_error', error, 'session_ready'); }
    }
    async function connect() {
      try {
        if (isDegraded()) throw new Error('连接失败，请稍后重试');
        recording = createCharacterRecording(body, {
          id: () => {
            if (!session) throw new Error('角色会话不存在');
            return session.id;
          },
          free,
          seconds: () => seconds,
          onActivity: () => resetIdle(),
          onDeliveryState: busy => {
            deliveryBusy = busy;
            if (!disposed) {
              active = !ending || deliveryBusy;
              if (!active) resetIdle();
            }
          },
        }, error => { if (!ending && !disposed) void finish('system_error', error, 'recording'); });
        await waitForXmaxCleanup();
        if (disposed || ending) return;
        const local = await camera.acquire(await prepared.format);
        if (disposed || ending) return;
        playback.phase('credential');
        const result = testContentId !== undefined
          ? await beginTest('character', testContentId, orderNo, requestedSeconds, inviteCode).then(r => ({ session: r.access, connection: r.connection }))
          : await beginCharacter(orderNo, inviteCode);
        accept(result.session);
        if (disposed || ending) {
          await action(result.session.id, 'end', { reason: 'system_error' });
          return;
        }
        if (!result.connection) {
          const message = free ? '此体验已使用，请返回重新选择' : '此订单已建立过体验，正在结束原会话并核验退款';
          await finish('system_error', new Error(message));
          return;
        }
        const key = result.connection;
        status.textContent = '正在生成角色…';
        playback.phase('sdk_prepare');
        const connected = await createXmaxSession({
          apiKey: key.temporaryApiKey, model: key.model, input: local, preview: camera.video,
          format: tryonStream(null), container: output, faceRestoration: false,
          scene: 'character',
          onResultTrack: track => recording?.setSource(track),
          onReady: () => void firstFrame(),
          onLost: error => { if (!ending && !disposed) void finish('system_error', error, 'sdk'); },
        });
        if (disposed || ending) await connected.disconnect();
        else {
          connection = connected;
          playback.phase('generation');
          await connected.start({ prompt: key.prompt, refImageUrl: key.referenceImageUrl });
        }
      } catch (e) {
        if (disposed) return;
        void reportDiagnostic(e, 'connect_failed');
        const cameraFailed = e instanceof Error && 'code' in e
          && typeof e.code === 'string' && e.code.startsWith('CAMERA_');
        if (!session && !free) {
          await orderRequest(`device/consumer-orders/${orderNo}/finish`, { reason: 'system_error' })
            .catch(error => console.error('[character] 订单核验失败', error));
        }
        await finish('system_error', e, cameraFailed ? 'camera' : 'session');
      }
    }
    const heartbeat = window.setInterval(async () => {
      if (ending || disposed || !session || heartbeatInFlight) return;
      heartbeatInFlight = true;
      try {
        accept(await action(session.id, 'heartbeat'));
        if (!ending && !disposed && session && ['ended', 'failed'].includes(session.state))
          await finish(session.state === 'ended' ? 'completed' : 'system_error', undefined, 'session_state');
      } catch (error) {
        if (!ending && !disposed) await finish('system_error', error, 'heartbeat');
      } finally {
        heartbeatInFlight = false;
      }
    }, 5000);
    const countdown = window.setInterval(() => {
      if (!session || ending || disposed) return;
      const deadline = session.deadlineAt ?? session.prepareDeadlineAt;
      const left = Math.max(0, Math.ceil((deadline - Date.now() - offset) / 1000));
      if (session.state === 'active') {
        progress.value = Math.min(seconds, Math.max(0, seconds - (deadline - Date.now() - offset) / 1000));
        status.textContent = `正在录制 · 剩余 ${left} 秒`;
      }
      if (left === 0) void finish(session.state === 'active' ? 'completed' : 'system_error', undefined, 'prepare_timeout');
    }, 200);
    const visibility = () => { if (document.hidden) void finish('system_error',
      new Error('页面已切到后台，本次录制已停止'), 'page_visibility'); };
    const onPageHide = () => { void finish('system_error', new Error('页面已离开，本次录制已停止'), 'page_visibility'); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', onPageHide);
    void connect();
    return () => {
      disposed = true;
      playback.dispose();
      clearInterval(heartbeat); clearInterval(countdown);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', onPageHide);
      void finish('system_error');
      adFloat.dispose();
      recording?.dispose();
      prepared.release();
      active = false;
    };
  } };
}
