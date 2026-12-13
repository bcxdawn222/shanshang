import { button, h } from '../dom.js';
import { glassNavbar } from '../glass.js';
import { L } from '../i18n.ts';

/** 二级页通用骨架：返回 / 返回首页 + 标题，内容区由调用方填充 */
export function pageShell(root, nav, { title, subtitle } = {}) {
  const body = h('div', { class: 'page-body' });
  const tTitle = typeof title === 'function' ? title() : title;
  const tSub = typeof subtitle === 'function' ? subtitle() : subtitle;
  root.append(
    h(
      'div',
      { class: 'page' },
      glassNavbar({
        title: h('div', { class: 'page-title' }, h('h2', {}, tTitle || ''), tSub ? h('p', {}, tSub) : null),
        left: button(L('‹ 返回', '‹ Back'), () => nav.back(), 'btn btn-ghost'),
        right: button(L('返回首页', 'Home'), () => nav.home(), 'btn btn-ghost'),
      }),
      body,
    ),
  );
  return body;
}

export function loading(body, text = L('正在加载…', 'Loading…')) {
  body.replaceChildren(h('p', { class: 'page-msg' }, text));
}

export function failure(body, message, retry) {
  body.replaceChildren(
    h('p', { class: 'page-msg error' }, message),
    retry ? button(L('重新加载', 'Reload'), retry, 'btn btn-primary') : null,
  );
}

/** 大按钮选项列表：[{ label, sub, onTap }] */
export function optionList(items) {
  return h(
    'div',
    { class: 'options' },
    items.map(({ label, sub, onTap }) =>
      button([h('span', { class: 'opt-label' }, label), sub ? h('span', { class: 'opt-sub' }, sub) : null], onTap, 'btn option'),
    ),
  );
}
