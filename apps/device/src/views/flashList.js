import { ChevronLeft, Trash2, X, createElement } from 'lucide';
import { mediaUrl } from '../api.js';
import { button, h } from '../dom.js';
import { L } from '../i18n.ts';
import './flashList.css';

let sequence = 0;
const POSITION_KEY = 'shanshang.flash-list-position.v1';

function readPosition() {
  try {
    const value = localStorage.getItem(POSITION_KEY);
    const position = value?.trim() ? Number(value) : NaN;
    return Number.isFinite(position) && position >= 0 && position <= 1 ? position : 0.5;
  } catch {
    return 0.5;
  }
}

export function createFlashList({ wardrobe, availableItems, onChange, onStart }) {
  const bodyId = `flash-list-${++sequence}`;
  let expanded = false;
  let position = readPosition();
  let drag = null;
  let suppressClick = false;
  const count = h('span', { class: 'flash-list-count', 'aria-live': 'polite' });
  const toggle = button([h('span', { class: 'flash-list-name' }, L('闪裳列表', 'Try-On List')), count,
    createElement(ChevronLeft, { 'aria-hidden': 'true' })], () => setExpanded(!expanded),
  'btn flash-list-toggle');
  toggle.setAttribute('aria-controls', bodyId);
  toggle.style.touchAction = 'none';
  const clear = button(createElement(Trash2, { 'aria-hidden': 'true' }), () => {
    wardrobe.clear();
    onChange();
  }, 'btn flash-list-clear');
  clear.setAttribute('aria-label', L('清空闪裳列表', 'Clear Try-On List'));
  clear.title = L('清空闪裳列表', 'Clear Try-On List');
  const start = button(L('开始试穿', 'Start Try-On'), () => onStart(selected()[0]), 'btn flash-list-start');
  const images = h('div', { class: 'flash-list-items', role: 'group', 'aria-label': L('已选服饰', 'Selected Garments') });
  const body = h('div', { class: 'flash-list-body', id: bodyId }, start, images);
  const panel = h('aside', { class: 'flash-list', 'aria-label': L('闪裳列表', 'Try-On List') },
    h('div', { class: 'flash-list-head' }, toggle, clear), body);
  const selected = () => availableItems.filter(item => wardrobe.has(item.id));

  // 保存可移动范围内的比例，展开和屏幕尺寸变化时仍保持在屏内。
  function setPosition(value) {
    position = Math.max(0, Math.min(1, value));
    panel.style.setProperty('--flash-list-position', String(position));
  }
  toggle.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, start: position, moved: false };
    toggle.setPointerCapture(event.pointerId);
  }, true);
  toggle.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 6) drag.moved = true;
    if (!drag.moved) return;
    event.preventDefault();
    const travel = Math.max(1, innerHeight - 16 - panel.offsetHeight);
    setPosition(drag.start + (event.clientY - drag.y) / travel);
  });
  toggle.addEventListener('pointerup', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const moved = drag.moved;
    drag = null;
    if (toggle.hasPointerCapture(event.pointerId)) toggle.releasePointerCapture(event.pointerId);
    if (!moved) return;
    suppressClick = true;
    event.preventDefault();
    event.stopImmediatePropagation();
    try {
      localStorage.setItem(POSITION_KEY, String(position));
    } catch (error) {
      console.warn('[flash-list] 无法保存列表位置', error);
    }
  }, true);
  const cancelDrag = () => {
    if (!drag) return;
    setPosition(drag.start);
    drag = null;
    suppressClick = true;
  };
  toggle.addEventListener('pointercancel', cancelDrag);
  toggle.addEventListener('lostpointercapture', cancelDrag);
  toggle.addEventListener('click', event => {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  toggle.addEventListener('keydown', () => { suppressClick = false; }, true);

  function setExpanded(value) {
    expanded = value;
    panel.classList.toggle('is-expanded', value);
    toggle.setAttribute('aria-expanded', String(value));
    toggle.title = value
      ? L('拖动调整位置，点击收起闪裳列表', 'Drag to move, tap to collapse list')
      : L('拖动调整位置，点击展开闪裳列表', 'Drag to move, tap to expand list');
    clear.hidden = !value;
    body.hidden = !value;
  }
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !expanded) return;
    event.stopPropagation();
    setExpanded(false);
    toggle.focus();
  });
  function refresh() {
    const items = selected();
    count.textContent = L(`${items.length} 件`, `${items.length}`);
    start.disabled = clear.disabled = items.length === 0;
    images.replaceChildren(...items.map((item, index) => {
      const preview = button(h('img', { src: mediaUrl(item.imagePath), alt: '', loading: 'lazy',
        draggable: 'false' }), () => onStart(item), 'btn flash-list-preview');
      preview.setAttribute('aria-label', L(`试穿第 ${index + 1} 件服饰`, `Try on item ${index + 1}`));
      const remove = button(createElement(X, { 'aria-hidden': 'true' }), () => {
        wardrobe.remove(item.id);
        onChange();
      }, 'btn flash-list-remove');
      remove.setAttribute('aria-label', L(`移出第 ${index + 1} 件服饰`, `Remove item ${index + 1}`));
      remove.title = L('移出闪裳列表', 'Remove from list');
      return h('div', { class: 'flash-list-item' }, preview, remove);
    }));
    if (!items.length) images.append(h('p', { class: 'flash-list-empty' }, L('尚未选择服饰', 'No items selected')));
  }
  setPosition(position);
  setExpanded(false);
  refresh();
  return { panel, refresh };
}
