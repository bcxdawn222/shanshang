import path from 'node:path';

export const sizes = [
  { width: 1080, height: 1920 }, { width: 1440, height: 900 }, { width: 768, height: 1024 },
  { width: 390, height: 844 }, { width: 320, height: 740 },
];
export const sdk = `
export class XmaxConfiguration { constructor(value){Object.assign(this,value)} }
export class RealtimeConfiguration { constructor(value){Object.assign(this,value)} }
export class RealtimeContext { constructor(value){Object.assign(this,value)} }
export class RealtimeVideoFormat { constructor(value){Object.assign(this,value)} }
export const XmaxEnvironment={china:'china'};
export const XmaxLoggerOption={none:0};
export const RealtimeConnectionState={generating:'Generating'};
export const RealtimeVideoEncoderPreference={maintainFramerate:'maintainFramerate'};
export const RealtimeQualityLevel={l1:1};
export const VideoContentMode={fill:'fill',fit:'fit'};
export class XmaxRealtimeVideoView {
  constructor(options){
    this.options=options;this.element=document.createElement('div');
    this.element.style.cssText='position:relative;overflow:hidden;background:black';
    this.renderStatisticsHandler=undefined;
    window.sdkAudit.diagnosticView=this;
  }
  attach(container){container.append(this.element)}
  set track(value){this.value=value;value.mount(this.element)}
  detach(){this.element.remove()}
}
export class XmaxClient {
 constructor(configuration){this.configuration=configuration}
 createStorageService(){return {uploadImage:async options=>{
   const bytes=[...new Uint8Array(await options.data.arrayBuffer())];
   (window.sdkAudit.uploads??=[]).push(bytes);
   return {url:'https://example.invalid/upload-'+window.sdkAudit.uploads.length+'.jpg'};
 }}}
 createRealtimeManager(configuration){
  const a=window.sdkAudit,resources=[];let listener,local,view,remoteTrack,closed=false,task=0,frameSource;
  let timingListener,networkListener,uplinkListener,downlinkListener,resultListener;
  a.diagnosticEvents ??= { timing: [], network: [], uplink: [], downlink: [], render: [] };
  const diagnosticSamples = {
    timing: { cameraMs: 12, firstFrameMs: 34, totalMs: 46 },
    network: { uplink: 'Good', downlink: 'Excellent' },
    uplink: { width: 480, height: 640, bitrateKbps: 6000, captureFrameRate: 24, encodeFrameRate: 24, sendFrameRate: 24, packetLossPercent: 0 },
    downlink: { userID: 'isolated-user', width: 480, height: 640, bitrateKbps: 5000, decodeFrameRate: 24, renderFrameRate: 24, packetLossPercent: 0, endToEndDelayMs: 80 },
  };
  a.emitDiagnostics = values => {
    if ('timing' in values) timingListener?.(values.timing);
    if ('network' in values) networkListener?.(values.network);
    if ('uplink' in values) uplinkListener?.(values.uplink);
    if ('downlink' in values) downlinkListener?.(values.downlink);
    if ('render' in values) a.diagnosticView?.renderStatisticsHandler?.(values.render);
  };
  a.models??=[];a.models.push(configuration);a.beauty??=[];
  async function media(container,remote){
    const c=document.createElement('canvas'); c.width=a.landscape?640:480; c.height=a.landscape?360:640;
    const ctx=c.getContext('2d'); const w=c.width,h=c.height;
    let drawn=0;
    const draw=()=>{ctx.fillStyle=remote?(drawn++%2?'#ffffff':'#fefefe'):'#777777';ctx.fillRect(0,0,w,h);
      for(const [color,x,y] of [['#ff0000',0,0],['#00ff00',w-80,0],['#0000ff',0,h-80],['#ffff00',w-80,h-80]]){
        ctx.fillStyle=color;ctx.fillRect(x,y,80,80);
      }
      ctx.fillStyle='#111111';ctx.font='32px sans-serif';ctx.fillText(remote?'RESULT':'CAMERA',90,h/2);
    };draw();
    const stream=c.captureStream(24),v=document.createElement('video');
    v.style.cssText='position:absolute;inset:0;width:100%;height:100%';
    v.autoplay=true;v.muted=true;v.playsInline=true;v.srcObject=stream;container.append(v);
    if(remote)resultListener?.({bindingID:'test-result',userID:'test-only',videoTrack:stream.getVideoTracks()[0]});
    await v.play();
    const timer=setInterval(()=>{if(!remote || !a.freezeResult)draw()},40);
    if(remote) a.pushResultFrame=draw;
    resources.push({v,stream,timer}); return v;
  }
  const frame=async()=>{
    if(closed)return;
    if(!view)return;
    if(a.mode!=='empty-output'&&!view.querySelector('video')) await media(view,true);
    listener?.({connectionState:'Generating',taskID:'task-'+task});
    timingListener?.(diagnosticSamples.timing);
    networkListener?.(diagnosticSamples.network);
    uplinkListener?.(diagnosticSamples.uplink);
    downlinkListener?.(diagnosticSamples.downlink);
    const renderSample = { source: 'video', frameRate: 24, originalFrameRate: 24 };
    a.diagnosticEvents.render.push(renderSample);
    a.diagnosticView?.renderStatisticsHandler?.(renderSample);
  };
  return {
    setRemoteMediaTracksListener:value=>{resultListener=value;a.resultListener=Boolean(value)},
    setStateListener:async value=>{listener=value;a.lost=(details={})=>listener?.({
      connectionState:'Ready',reason:{kind:'failure',error:Object.assign(new Error('network disconnected'),details)}})},
    setTimingListener: async value => {
      timingListener = value;
      a.diagnosticListeners ??= {};
      a.diagnosticListeners.timing = Boolean(value);
      if (value) a.lateTiming = value;
      if (value) { a.diagnosticEvents.timing.push(diagnosticSamples.timing); value(diagnosticSamples.timing); }
    },
    setNetworkQualityListener: async value => {
      networkListener = value;
      a.diagnosticListeners ??= {};
      a.diagnosticListeners.network = Boolean(value);
      if (value) { a.diagnosticEvents.network.push(diagnosticSamples.network); value(diagnosticSamples.network); }
    },
    setUplinkVideoStatisticsListener: async value => {
      uplinkListener = value;
      a.diagnosticListeners ??= {};
      a.diagnosticListeners.uplink = Boolean(value);
      if (value) { a.diagnosticEvents.uplink.push(diagnosticSamples.uplink); value(diagnosticSamples.uplink); }
    },
    setDownlinkVideoStatisticsListener: async value => {
      downlinkListener = value;
      a.diagnosticListeners ??= {};
      a.diagnosticListeners.downlink = Boolean(value);
      if (value) { a.diagnosticEvents.downlink.push(diagnosticSamples.downlink); value(diagnosticSamples.downlink); }
    },
    setRemoteVideoBeauty:async value=>{a.beauty.push(value)},
    setRemoteAudioVolume:async value=>{a.volume=value},
    setUplinkQualityLevel:async value=>{(a.quality??=[]).push({direction:'up',level:value})},
    setDownlinkQualityLevel:async value=>{(a.quality??=[]).push({direction:'down',level:value})},
    createExternalVideoStream:async options=>{
      frameSource=options.source;
      if(frameSource){
        const c=document.createElement('canvas'),f=frameSource.videoFormat;
        c.width=f.width;c.height=f.height;
        const context=c.getContext('2d');
        local=c.captureStream(f.fps).getVideoTracks()[0];
        await frameSource.start({videoFormat:f,get isRequestingFrames(){return !closed},
          pushVideo(frame){context.drawImage(frame,0,0,c.width,c.height)},
          reportError(error){a.lost({code:'CAMERA_FRAME_FAILED',message:error.message})}});
      }else local=options.videoTrack;
      a.inputs.push(new MediaStream([local]));
      a.stream=frameSource?.videoFormat??options.videoFormat;
      if(a.mode==='prepare-pending')await new Promise(resolve=>{a.resolvePreparation=resolve});
      if(a.mode==='prepare-failure'&&a.inputs.length===1)throw new Error('local preparation failed');
      return {videoTrack:local};
    },
    startGeneration:async options=>{
      if(closed)throw new Error('closed');
      a.options.push(options);task++;
      if(task>1){
        a.sets.push(options.context.referencePath);
        if(options.restart)listener?.({connectionState:'Starting',taskID:'task-'+task});
        if(a.pauseSet)await new Promise(resolve=>{a.resolveSet=resolve});
        if(a.failSet)throw new Error('condition update failed');
      }else{
        a.connections++;a.frames.push(frame);
        if(a.mode==='pending')await new Promise(resolve=>{a.resolve=resolve});
      }
      if(closed)throw new Error('closed');
      remoteTrack??={mount:container=>{
        view=container;
        if(a.mode==='early')queueMicrotask(()=>void frame());
      }};
      if(options.restart)queueMicrotask(()=>void frame());
      return {videoTrack:remoteTrack};
    },
    close:async()=>{
      if(closed)return;
      closed=true;a.disconnects++;
      a.explicitDiagnosticCleanup = !timingListener && !networkListener && !uplinkListener && !downlinkListener
        && !a.diagnosticView?.renderStatisticsHandler;
      timingListener = undefined;
      networkListener = undefined;
      uplinkListener = undefined;
      downlinkListener = undefined;
      a.diagnosticListeners = { timing: false, network: false, uplink: false, downlink: false };
      if (a.diagnosticView) a.diagnosticView.renderStatisticsHandler = undefined;
      a.diagnosticListenersCleared = !timingListener && !networkListener && !uplinkListener && !downlinkListener
        && !a.diagnosticView?.renderStatisticsHandler;
      if(a.pauseClose)await new Promise(resolve=>{a.resolveClose=resolve});
      await frameSource?.stop();
      local?.stop();
      for(const r of resources){clearInterval(r.timer);r.stream.getTracks().forEach(t=>t.stop());r.v.srcObject=null}
    },
  };
 }
}
export const t={XmaxConfiguration,RealtimeConfiguration,RealtimeContext,RealtimeVideoFormat,
XmaxEnvironment,XmaxLoggerOption,RealtimeConnectionState,RealtimeVideoEncoderPreference,
RealtimeQualityLevel,VideoContentMode,XmaxRealtimeVideoView,XmaxClient};`;

export async function openFixture(browser, root, base, viewport, options = {}) {
  const context = await browser.newContext({ viewport, hasTouch: Boolean(options.touch) });
  await context.addInitScript(({ mode, landscape, identity, theme, nativeCamera, headMode, diagnostics, hardware, streamSettings }) => {
    localStorage.setItem('shanshang.device', JSON.stringify({ code: identity, token: 'isolated-display-test' }));
    if (diagnostics) sessionStorage.setItem('shanshang.tryon-diagnostics', '1');
    window.sdkAudit = { mode, landscape, connections: 0, disconnects: 0, sets: [], frames: [], options: [], resources: [], inputs: [] };
    window.headAudit = { mode: headMode, messages: [], terminated: 0, scale: 1 };
    const NativeWorker = window.Worker;
    window.Worker = class extends EventTarget {
      constructor(url, opts) {
        super();
        if (headMode === 'real') {
          const worker = new NativeWorker(url, opts);
          worker.addEventListener('message', event => window.headAudit.messages.push(event.data));
          const terminate = worker.terminate.bind(worker);
          worker.terminate = () => { window.headAudit.terminated++; terminate(); };
          return worker;
        }
      }
      postMessage(data) {
        if (data.type === 'frame') {
          const canvas = new OffscreenCanvas(data.image.width, data.image.height), ctx = canvas.getContext('2d');
          ctx.drawImage(data.image, 0, 0);
          ctx.fillStyle = '#808080'; ctx.fillRect(0, 0, canvas.width, canvas.height * .4);
          const input = canvas.transferToImageBitmap();
          ctx.drawImage(data.image, 0, 0);
          if (data.remote) ctx.drawImage(data.remote, 0, canvas.height * .45, canvas.width, canvas.height * .55,
            0, canvas.height * .45, canvas.width, canvas.height * .55);
          const output = data.remote ? canvas.transferToImageBitmap() : null;
          data.image.close(); data.remote?.close();
          const response = { type: 'heads', boxes: window.headAudit.mode === 'missing' ? [] : [{x:.4,y:.12,width:.2,height:.16}],
            generation:data.generation,timestamp:data.timestamp,input,output,elapsed:1,coverage:output?.width ? .4 : 0,
            timings:{face:0,local:0,remote:0,composite:1} };
          window.headAudit.messages.push(response);
          queueMicrotask(() => this.onmessage?.({ data: response }));
          return;
        }
        const response = data.type === 'init' ? (window.headAudit.mode === 'error'
          ? { type: 'error', message: '隔离测试：检测资源加载失败' } : { type: 'ready' })
          : { type: 'heads', boxes: window.headAudit.mode === 'missing' ? [] : [{ x: .4, y: .12, width: .2, height: .16 }] };
        data.image?.close();
        window.headAudit.messages.push(response);
        queueMicrotask(() => this.onmessage?.({ data: response }));
      }
      terminate() { window.headAudit.terminated++; }
    };
    window.cameraAudit = { streams: [], requests: [], failure: mode };
    if (streamSettings) window.MagicMirrorKiosk = { getTryonSdkSettings: async () => streamSettings };
    window.hardwareChanges = 0; window.cameraControls = [];
    if (mode === 'browser-camera') return;
    if (nativeCamera) {
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async constraints => {
        window.cameraAudit.requests.push(constraints);
        const stream = await capture(constraints);
        window.cameraAudit.streams.push(stream);
        return stream;
      };
      return;
    }
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: async constraints => {
        window.cameraAudit.requests.push(constraints);
        if (hardware === 'ptz-denied' && (constraints.video?.zoom === true
          || constraints.video?.advanced?.some(value => value.zoom !== undefined))) {
          throw new DOMException('PTZ permission denied', 'NotAllowedError');
        }
        if (mode === 'denied') throw new DOMException('Permission denied', 'NotAllowedError');
        if (window.cameraAudit.failure === 'capture-unavailable'
          || (mode === 'capture-timeout' && window.cameraAudit.requests.length === 1)) {
          throw new DOMException('Timeout starting video source', 'NotReadableError');
        }
        const c = document.createElement('canvas'); c.width = landscape ? 640 : 480; c.height = landscape ? 360 : 640;
        const ctx = c.getContext('2d'); ctx.fillStyle = '#777777'; ctx.fillRect(0, 0, c.width, c.height);
        const image = new Image();
        if (headMode === 'real') {
          image.src = new URL(`${location.pathname.startsWith('/mc/') ? '/mc/' : '/'}test-head.jpg`, location.origin).href;
          await image.decode();
          c.width = 720; c.height = 1280;
        }
        const draw = () => {
          ctx.fillStyle = '#777777'; ctx.fillRect(0, 0, c.width, c.height);
          if (headMode === 'real' && window.headAudit.mode !== 'missing') {
            const edge = c.width * window.headAudit.scale;
            ctx.drawImage(image, (c.width - edge) / 2, 40, edge, edge);
          }
          else {
            ctx.fillStyle = '#ffffff'; ctx.fillRect(c.width / 2 - 30, c.height / 2 - 30, 60, 60);
          }
        };
        draw(); setInterval(draw, 40);
        const stream = c.captureStream(24);
        if (hardware) {
          const track = stream.getVideoTracks()[0], settings = track.getSettings.bind(track);
          let hardwareState = { focusMode: hardware === 'tuned' ? 'continuous' : 'manual',
            zoom: hardware === 'tuned' ? 1 : 2, focusDistance: 5 };
          track.getSettings = () => ({ ...settings(), ...hardwareState });
          track.getCapabilities = () => ({ focusMode: ['manual', 'continuous'],
            zoom: hardware === 'ptz-denied' || (hardware === 'ptz' && constraints.video?.zoom !== true)
              ? {} : { min: 1, max: 4, step: 1 },
            ...(hardware === 'manual' ? { focusDistance: { min: 0, max: 10, step: 1 } } : {}) });
          track.applyConstraints = async value => {
            window.hardwareChanges++; window.cameraControls.push(value);
            if (hardware === 'pending') await new Promise(resolve => { window.releaseHardware = resolve; });
            if (hardware === 'reject') throw new DOMException('Device rejected settings', 'OverconstrainedError');
            if (hardware !== 'ignore') hardwareState = { ...hardwareState, ...value.advanced?.[0] };
          };
        }
        window.cameraAudit.streams.push(stream);
        if (mode === 'camera-pending') await new Promise(resolve => { window.resolveCamera = resolve; });
        return stream;
      },
    } });
    window.testTheme = theme;
  }, { mode: options.mode || 'manual', landscape: Boolean(options.landscape),
    identity: options.identity || 'DISPLAY1', theme: options.theme || 'black',
    nativeCamera: Boolean(options.nativeCamera), headMode: options.headMode || 'mock',
    diagnostics: Boolean(options.diagnostics), hardware: options.hardware, streamSettings: options.streamSettings });
  const page = await context.newPage();
  await page.clock.install();
  const audit = { unexpected: [], upload: null, errors: [], heartbeats: [], failures: [], keys: 0, segments: 0, sdkLoads: 0, rtcLoads: [], config: options.maximum || 1 };
  audit.holdGarments = Boolean(options.delayGarments); audit.releaseGarments = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => audit.errors.push(error.message));
  const garments = options.garments || Array.from({ length: 18 }, (_, i) => ({
    id: i + 1, merchantId: 2, gender: 'male', category: '外套', setType: 'single',
    title: `服装 ${i + 1} ${'超长商品名称'.repeat(4)}`, imagePath: 'media/test.jpg',
    xmaxUrl: `https://example.invalid/garment-${i + 1}.jpg`, shopLocation: '二楼东区201号店铺',
    discountText: '到店优惠', brandName: '测试品牌',
  }));
  if (options.firstGarment) Object.assign(garments[0], options.firstGarment);
  audit.mediaReads = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(base).origin) { audit.unexpected.push(url.href); await route.abort(); return; }
    if (/\/assets\/xmax-sdk-[^/]+\.js$|\/@xmaxai_web-sdk\.js$/.test(url.pathname)) {
      audit.sdkLoads++;
      await route.fulfill({ contentType: 'text/javascript', body: sdk }); return;
    }
    if (/\/(?:agora-rtc-sdk-ng|trtc-sdk-v5)\.js$|\/assets\/(?:AgoraRTC_N-production|trtc)-[^/]+\.js$/.test(url.pathname)) {
      audit.rtcLoads.push(/agora|Agora/.test(url.pathname) ? 'agora' : 'trtc');
      return route.fulfill({ contentType: 'text/javascript', body: 'export default {};' });
    }
    const endpoint = url.pathname.split('/api/')[1];
    if (options.media && endpoint && Object.hasOwn(options.media, endpoint)) {
      if (route.request().resourceType() === 'fetch') audit.mediaReads.push(endpoint);
      const image = options.media[endpoint];
      return route.fulfill(image ? { contentType: endpoint.endsWith('.png') ? 'image/png' : 'image/jpeg', body: image } : { status: 404, body: '' });
    }
    if (!endpoint) {
      if (url.pathname.endsWith('/test-head.jpg')) {
        await route.fulfill({ path: path.join(root, 'apps/device/src/assets/home-photos/male.jpg') }); return;
      }
      if (url.pathname.startsWith('/sl/admin/')) {
        if (options.liveAdmin) await route.continue();
        else await route.fulfill({ contentType: 'text/html',
          body: '<!doctype html><html lang="zh-CN"><body><h1>商家登录</h1></body></html>' });
        return;
      }
      if (process.env.DEVICE_UI_DIST) {
        const dist = path.resolve(root, `apps/device/${process.env.UI_DIST_FOLDER || 'dist'}`);
        const asset = path.resolve(dist, url.pathname.replace(/^\/(?:mc\/)?/, '') || 'index.html');
        if (asset !== path.join(dist, 'index.html') && !asset.startsWith(`${dist}${path.sep}`)) {
          audit.unexpected.push(url.pathname); await route.abort(); return;
        }
        await route.fulfill({ path: asset });
      } else await route.continue();
      return;
    }
    let data;
    switch (endpoint) {
      case 'auth/me':
        await route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED', message: '未登录' } } }); return;
      case 'settings/public': data = { platformName: '闪裳Live', logoUrl: '', loginBgUrl: '' }; break;
      case 'device/status': data = { code: options.identity || 'DISPLAY1', status: 'bound', merchantId: 2, background: options.theme || 'black' }; break;
      case 'device/config': data = { platformName: '闪裳Live', background: options.theme || 'black', idleMinutes: 60, tryonMaxMinutes: audit.config }; break;
      case 'device/playlist': data = { items: [], version: 'test' }; break;
      case 'device/fun/config': data = {}; break;
      case 'device/garments':
        if (audit.holdGarments) await new Promise(resolve => { audit.releaseGarments.push(resolve); });
        data = { items: garments }; break;
      case 'device/consumer-catalog': data = { online: [], characters: [], paymentAvailable: false,
        onlineEnabled: false, characterEnabled: false, accessMode: { online: 'disabled', character: 'disabled' } }; break;
      case 'device/xmax-key': audit.keys++; data = { temporaryApiKey: 'isolated-test-key' }; break;
      case 'media/test.jpg':
        await route.fulfill({ path: path.join(root, 'apps/device/src/assets/home-photos/male.jpg') }); return;
      case 'device/snapshots':
        audit.reservations = (audit.reservations ?? 0) + 1;
        data = { id: 101, code: '123456', qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="black"/></svg>' }; break;
      case 'device/snapshots/101/image':
        audit.upload = route.request().postDataBuffer(); data = { ok: true }; break;
      case 'device/tryon/segments':
        audit.segments++; data = { ok: true }; break;
      case 'device/events':
        data = { ok: true }; break;
      case 'device/tryon/error':
        audit.failures.push(route.request().postDataJSON());
        data = { ok: true }; break;
      case 'device/heartbeat':
        audit.heartbeats.push(route.request().postDataJSON());
        data = { ok: true }; break;
      case 'debug-bypass/status':
        data = { bypassed: false }; break;
      case 'sec/b':
        await route.fulfill({ status: 204, body: '' }); return;
      case 'device/maintenance/verify': {
        const body = route.request().postDataJSON();
        if (body?.pin === (options.maintenancePin || '886629')) {
          data = { ok: true, validUntil: Date.now() + 600_000 };
        } else {
          await route.fulfill({ status: 403, json: { error: { code: 'INVALID_PIN', message: '维护 PIN 码不正确' } } });
          return;
        }
        break;
      }
      default: audit.unexpected.push(endpoint); await route.abort(); return;
    }
    await route.fulfill({ json: data });
  });
  await page.goto(new URL('?home=demo', base).href);
  if (options.home) {
    await page.locator('.demo-cover').first().waitFor();
    return { page, context, audit };
  }
  await page.getByRole('button', { name: '流行男装', exact: true }).click();
  await page.locator('.garment-card').first().waitFor();
  await page.clock.runFor(100);
  await page.locator('.garment-img').evaluateAll(images => Promise.all(images
    .filter(image => image.getBoundingClientRect().top < innerHeight).map(image => image.decode())));
  // 既有SDK生命周期场景准备三件已选服饰；只通过真实选择按钮，不创建生成。
  for (let i = 0; i < 3; i++) await page.locator('.garment-add').nth(i).click();
  return { page, context, audit };
}

export async function openDeviceSettings(page, { touch = false, pin = '886629' } = {}) {
  const trigger = page.locator('[data-maintenance-trigger="true"]');
  for (let i = 0; i < 5; i += 1) {
    if (touch) await trigger.tap();
    else await trigger.click();
  }
  const pinDialog = page.getByRole('dialog', { name: '设备维护验证', exact: true });
  const settingsDialog = page.getByRole('dialog', { name: '设备设置', exact: true });
  if (await pinDialog.isVisible().catch(() => false)) {
    await pinDialog.getByLabel('维护 PIN 码', { exact: true }).fill(pin);
    const submit = pinDialog.getByRole('button', { name: '确认进入', exact: true });
    if (touch) await submit.tap();
    else await submit.click();
  }
  await settingsDialog.waitFor();
  return settingsDialog;
}
