(() => {
  const cfg = __KIOSK_ANDROID_CONFIG__;
  if (window.__shanshangBridgeInstalled) return;
  window.__shanshangBridgeInstalled = true;

  const pending = new Map();
  let seq = 0;

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function matchPreferredVideoDevice(videos, rawHint) {
    const hint = typeof rawHint === 'string' ? rawHint.trim() : '';
    if (!hint || !Array.isArray(videos) || videos.length === 0) return null;

    if (hint.startsWith('id:') || /^\d+$/.test(hint)) {
      const parts = hint.startsWith('id:') ? hint.split(':') : ['id', hint, ''];
      const targetId = (parts[1] || '').trim();
      const targetFacing = (parts[2] || '').trim().toLowerCase();
      if (targetId) {
        const camera2IdPattern = new RegExp(`(?:^|\\b)camera2\\s+${escapeRegExp(targetId)}(?:\\b|,|$)`, 'i');
        const exactMatch = videos.find(d => {
          const label = (d.label || '').trim();
          return d.deviceId === targetId || label === targetId || camera2IdPattern.test(label);
        });
        if (exactMatch) return exactMatch;
      }
      if (targetFacing === 'external') {
        return videos.find(d => /(?:\busb\b|facing\s+external|\bexternal\b)/i.test(d.label || '')) || null;
      }
      if (targetFacing === 'front' || targetFacing === 'back') {
        const facingPattern = new RegExp(`(?:facing\\s+${targetFacing}|\\b${targetFacing}\\b)`, 'i');
        return videos.find(d => facingPattern.test(d.label || '')) || null;
      }
      return null;
    }

    if (hint.toLowerCase() === 'usb' || hint.toLowerCase() === 'keyword:usb') {
      return videos.find(d => /(?:\busb\b|facing\s+external|\bexternal\b)/i.test(d.label || '')) || null;
    }

    const keyword = hint.startsWith('keyword:') ? hint.slice('keyword:'.length).trim() : hint;
    if (!keyword) return null;
    const lowered = keyword.toLowerCase();
    return videos.find(d => (d.label || '').toLowerCase().includes(lowered)) || null;
  }

  function handleNativeReply(raw) {
    let envelope;
    try {
      envelope = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (parseErr) {
      console.error('[MagicMirrorKiosk] Failed to parse native bridge envelope:', parseErr);
      return;
    }
    if (!envelope || typeof envelope.callId !== 'string') return;
    const entry = pending.get(envelope.callId);
    if (!entry) return;
    pending.delete(envelope.callId);
    clearTimeout(entry.timer);
    const ok = envelope.ok === true;
    const payloadText = typeof envelope.payload === 'string' ? envelope.payload : '';
    let parsed = null;
    if (payloadText) {
      try {
        parsed = JSON.parse(payloadText);
      } catch (parseErr) {
        console.error('[MagicMirrorKiosk] Failed to parse native bridge payload:', parseErr);
        entry.reject(new Error(ok ? '客户端返回数据格式异常' : String(payloadText)));
        return;
      }
    }
    if (ok) entry.resolve(parsed);
    else entry.reject(new Error((parsed && parsed.message) || '客户端操作失败'));
  }

  const nativePort = window._ShanshangNativePort;
  if (nativePort && typeof nativePort.addEventListener === 'function') {
    nativePort.addEventListener('message', (event) => {
      handleNativeReply(event && event.data);
    });
  } else if (nativePort) {
    nativePort.onmessage = (event) => {
      handleNativeReply(event && event.data);
    };
  }

  function callNative(method, args) {
    return new Promise((resolve, reject) => {
      const port = window._ShanshangNativePort;
      if (!port || typeof port.postMessage !== 'function') {
        reject(new Error('广告机客户端安全桥接未就绪'));
        return;
      }
      const id = `c_${++seq}_${Date.now()}`;
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error('客户端响应超时，请重试'));
      }, 30000);
      pending.set(id, { resolve, reject, timer });
      try {
        port.postMessage(JSON.stringify({
          callId: id,
          method,
          argsJson: JSON.stringify(args || {}),
        }));
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error('客户端调用失败'));
      }
    });
  }

  const bridge = {
    getShanshangIdentity(previous) { return callNative('getShanshangIdentity', { previous: previous || null }); },
    getCameraStatus() { return callNative('getCameraStatus', {}); },
    setCameraEnabled(enabled) { return callNative('setCameraEnabled', { enabled: enabled === true }); },
    getNetworkStatus() { return callNative('getNetworkStatus', {}); },
    listWifiNetworks() { return callNative('listWifiNetworks', {}); },
    connectWifi(network) { return callNative('connectWifi', network || {}); },
    getCellularStatus() { return callNative('getCellularStatus', {}); },
    connectCellular(options) { return callNative('connectCellular', options && typeof options === 'object' ? options : {}); },
    openNetworkSettings() { return callNative('openNetworkSettings', {}); },
    retryNetwork() { return callNative('retryNetwork', {}); },
    setUpdateInstallIdle(isIdle) { return callNative('setUpdateInstallIdle', { isIdle: isIdle === true }); },
    getTryonSdkSettings() { return callNative('getTryonSdkSettings', {}); },
    getShellAppVersion() { return callNative('getShellAppVersion', {}); },
  };
  if (cfg && cfg.allowRestart === true) {
    bridge.restartWindowsComputer = () => callNative('restartWindowsComputer', {});
  }

  Object.defineProperty(window, 'MagicMirrorKiosk', {
    value: Object.freeze(bridge),
    writable: false,
    configurable: false,
    enumerable: true,
  });

  // Optional preferred camera hint configured in the native maintenance panel (e.g. external USB camera).
  const hint = cfg && typeof cfg.preferredCameraHint === 'string' ? cfg.preferredCameraHint.trim() : '';
  if (hint && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
    const rawGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (!constraints || !constraints.video || (typeof constraints.video === 'object' && constraints.video.deviceId)) {
        return rawGetUserMedia(constraints);
      }
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        const videos = list.filter(d => d.kind === 'videoinput');
        const matched = matchPreferredVideoDevice(videos, hint);
        if (matched && matched.deviceId) {
          const baseVideo = typeof constraints.video === 'object' ? { ...constraints.video } : {};
          delete baseVideo.facingMode;
          baseVideo.deviceId = { exact: matched.deviceId };
          return await rawGetUserMedia({ ...constraints, video: baseVideo });
        }
      } catch (err) {
        // Authorized fallback (design.md §2.1 DEC-5): log lookup failure and fall through to original constraints.
        console.warn('[MagicMirrorKiosk] Preferred camera lookup failed, falling back to default constraints:', err);
      }
      return rawGetUserMedia(constraints);
    };
  }
})();
