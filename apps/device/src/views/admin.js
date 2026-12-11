import { h } from '../dom.js';
import { pageShell } from './layout.js';

export const deviceAdminEntry = {
  render(root, nav) {
    document.body.classList.add('mode-device-admin');
    const body = pageShell(root, nav, { title: '后台管理' });
    body.classList.add('device-admin-body');
    const frame = h('iframe', {
      class: 'device-admin-frame',
      src: new URL('/sl/admin/#/merchant/login', location.origin).href,
      title: '闪裳后台',
    });
    body.append(frame);
    return () => {
      frame.remove();
      document.body.classList.remove('mode-device-admin');
    };
  },
};
