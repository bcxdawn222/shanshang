/**
 * 广告机触摸屏上 click 不可靠（Chromium 会把点击当手势吞掉，尤其整屏有视频层时）。
 * 统一用“按下和抬起是同一个 pointerId”的 pointer 事件，等价于 click；
 * 手指滑动导致浏览器接管滚动时会收到 pointercancel，不会误触发。
 */
let consumedPointerClickUntil = 0;
let consumedPointerTarget = null;
// 页面或弹窗可能在 pointerup 时移除；补发 click 的目标也可能变成下方按钮。
document.addEventListener('click', event => {
  const duplicate = event.timeStamp <= consumedPointerClickUntil
    && (event.isTrusted || event.composedPath().includes(consumedPointerTarget));
  consumedPointerClickUntil = 0;
  consumedPointerTarget = null;
  if (duplicate) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);
document.addEventListener('pointerdown', () => { consumedPointerClickUntil = 0; }, true);
document.addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') consumedPointerClickUntil = 0;
}, true);

export function bindTap(element, handler) {
  if (!element) return;
  let activePointerId = null;
  const invoke = event => {
    if (!element.isConnected || element.disabled) return;
    try {
      handler(event);
    } catch (error) {
      console.error('[tap]', error);
    }
  };
  element.style.touchAction = 'manipulation';
  element.addEventListener('pointerdown', (event) => {
    activePointerId = event.pointerId;
  });
  element.addEventListener('pointerup', (event) => {
    if (activePointerId !== event.pointerId) return;
    activePointerId = null;
    consumedPointerClickUntil = event.timeStamp + 1000;
    consumedPointerTarget = element;
    try {
      invoke(event);
    } finally {
      // 如果回调里弹出了同步 confirm/alert 超过 1 秒，返回后补发的 click 仍需去重。
      if (consumedPointerTarget === element) {
        consumedPointerClickUntil = Math.max(consumedPointerClickUntil, performance.now() + 1000);
      }
    }
  });
  // 保留触屏 pointer 操作，同时接收键盘和只派发 click 的设备输入。
  element.addEventListener('click', invoke);
  element.addEventListener('pointercancel', () => {
    activePointerId = null;
  });
  element.addEventListener('pointerleave', () => {
    activePointerId = null;
  });
}
