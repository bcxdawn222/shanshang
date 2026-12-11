import { Building2, Handshake, MapPin, Phone, createElement, type IconNode } from 'lucide';
import { mediaUrl } from '../api.js';
import { getDeviceConfig } from '../config.js';
import { h } from '../dom.js';
import { L, isEn } from '../i18n.ts';
import { pageShell } from './layout.js';
import type { Navigation } from './consumerCatalog.ts';
import defaultContactQr from '../assets/contact-qr.png';
import './contactUs.css';

const DEFAULT_INTRO_ZH = '我司主营包括AI接待终端、展厅讲解设备、服务设备、工程现场辅助记录设备、智能巡检与异常提醒设备，以及具有语音识别、图像识别能力的专业交互设备。我们会根据客户场所、使用对象、网络条件、安全要求和售后条件，确定合适的终端和能力组合。';
const DEFAULT_INTRO_EN = 'We specialize in AI reception terminals, showroom guide kiosks, service equipment, engineering field-assistance recording devices, smart inspection & anomaly alert systems, and professional voice/vision interactive terminals. We tailor hardware and capability combinations to your venue, users, network, security, and after-sales requirements.';

const DEFAULT_AGENCY_ZH = '诚邀全国各地渠道伙伴、系统集成商与商业空间运营方合作，提供场景定制方案、软硬件交付部署及长期售后技术支持。';
const DEFAULT_AGENCY_EN = 'We welcome regional distributors, system integrators, and commercial venue partners worldwide with tailored scenario solutions, turnkey deployment, and dedicated after-sales engineering support.';

function formatPhone(raw: string): string {
  const clean = raw.trim();
  if (!clean) return '';
  if (!isEn()) return clean;
  if (/^1\d{10}$/.test(clean)) {
    return `+86 ${clean.slice(0, 3)} ${clean.slice(3, 7)} ${clean.slice(7)}`;
  }
  return clean;
}

function makeIcon(node: IconNode) {
  const svg = createElement(node);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  return svg;
}

export function openContactUs(nav: Navigation) {
  nav.push({
    render(root, navigation) {
      const body = pageShell(root, navigation, {
        title: () => L('联系我们', 'Contact Us'),
        subtitle: () => L('公司简介 · 场景定制 · 诚招代理', 'Company Profile · Custom Solutions · Partner With Us'),
      });

      const container = h('div', { class: 'contact-page' });
      body.append(container);

      function paint() {
        const cfg = getDeviceConfig();
        const contact = cfg.contact ?? {
          companyName: '', phone: '', address: '', companyIntro: '', agencyText: '', wechatQrUrl: '',
        };
        const en = isEn();
        const titleName = contact.companyName || cfg.platformName || '闪裳Live';

        const introZh = contact.companyIntro || DEFAULT_INTRO_ZH;
        const introText = en
          ? (!contact.companyIntro || contact.companyIntro === DEFAULT_INTRO_ZH ? DEFAULT_INTRO_EN : contact.companyIntro)
          : introZh;

        const agencyZh = contact.agencyText || DEFAULT_AGENCY_ZH;
        const agencyCopy = en
          ? (!contact.agencyText || contact.agencyText === DEFAULT_AGENCY_ZH ? DEFAULT_AGENCY_EN : contact.agencyText)
          : agencyZh;

        const qrSrc = contact.wechatQrUrl ? mediaUrl(contact.wechatQrUrl) : defaultContactQr;
        const qrImg = h('img', {
          class: 'contact-qr-img',
          src: qrSrc,
          alt: L('商务对接微信二维码', 'Business WeChat QR Code'),
          draggable: 'false',
        });
        if (contact.wechatQrUrl) {
          qrImg.addEventListener('error', () => {
            if (qrImg.src !== defaultContactQr) qrImg.src = defaultContactQr;
          }, { once: true });
        }

        const formattedPhone = formatPhone(contact.phone);
        const directRows = [
          h('div', { class: 'contact-direct-item' },
            makeIcon(Phone),
            h('div', { class: 'contact-direct-meta' },
              h('span', { class: 'contact-direct-label' }, L('联系电话', 'Phone')),
              formattedPhone
                ? h('span', { class: 'contact-direct-val' }, formattedPhone)
                : h('span', { class: 'contact-direct-val is-hint' }, L('请扫描左侧微信二维码获取专属顾问联系方式', 'Scan the WeChat QR code to connect with an advisor')),
            ),
          ),
        ];
        if (contact.address) {
          directRows.push(
            h('div', { class: 'contact-direct-item' },
              makeIcon(MapPin),
              h('div', { class: 'contact-direct-meta' },
                h('span', { class: 'contact-direct-label' }, L('公司地址', 'Address')),
                h('span', { class: 'contact-direct-val is-hint' }, contact.address),
              ),
            ),
          );
        }

        const capabilities = [
          L('AI 接待终端', 'AI Reception Terminals'),
          L('展厅讲解设备', 'Showroom Guide Kiosks'),
          L('智能服务设备', 'Smart Service Equipment'),
          L('工程现场辅助记录', 'Field Assist Recording'),
          L('智能巡检与异常提醒', 'Smart Inspection & Alerts'),
          L('语音与图像专业交互', 'Voice & Vision Interaction'),
        ];

        const pillars = [
          {
            title: L('合作模式灵活', 'Flexible Partnerships'),
            desc: L('支持区域代理、项目集成与商业空间联合投放。', 'Regional distribution, SI project integration, and venue co-deployment.'),
          },
          {
            title: L('场景按需定制', 'Tailored Solutions'),
            desc: L('依据场所、网络、安全与业务需求匹配软硬件组合。', 'Hardware and AI capability bundles matched to venue, network, and security.'),
          },
          {
            title: L('全程交付售后', 'Turnkey Delivery & Support'),
            desc: L('提供现场调试培训与长期技术运维保障。', 'Complete deployment guidance, training, and ongoing technical support.'),
          },
        ];

        container.replaceChildren(
          h('section', { class: 'contact-card contact-hero' },
            h('div', { class: 'contact-qr-box' },
              qrImg,
              h('p', { class: 'contact-qr-caption' }, L('微信扫码 · 商务合作与代理咨询', 'Scan via WeChat · Business & Partnership')),
            ),
            h('div', { class: 'contact-hero-info' },
              h('h2', { class: 'contact-company-name' }, titleName),
              h('p', { class: 'contact-tagline' }, L('专业 AI 智能交互终端与定制化场景解决方案提供商', 'Professional AI Interactive Terminals & Tailored Deployment Solutions')),
              h('div', { class: 'contact-direct-list' }, ...directRows),
            ),
          ),
          h('section', { class: 'contact-card' },
            h('div', { class: 'contact-section-head' }, makeIcon(Building2), h('h3', {}, L('公司简介', 'Company Profile'))),
            h('p', { class: 'contact-body-text' }, introText),
            h('div', { class: 'contact-cap-tags' }, ...capabilities.map(tag => h('span', { class: 'contact-cap-tag' }, tag))),
          ),
          h('section', { class: 'contact-card contact-agency-card' },
            h('div', { class: 'contact-section-head' }, makeIcon(Handshake), h('h3', {}, L('诚招代理', 'Partner With Us'))),
            h('p', { class: 'contact-body-text' }, agencyCopy),
            h('div', { class: 'contact-pillars' }, ...pillars.map(p =>
              h('div', { class: 'contact-pillar' }, h('h4', {}, p.title), h('p', {}, p.desc)),
            )),
          ),
        );
      }

      paint();
      window.addEventListener('shanshang:data-sync', paint);
      return () => {
        window.removeEventListener('shanshang:data-sync', paint);
      };
    },
  });
}
