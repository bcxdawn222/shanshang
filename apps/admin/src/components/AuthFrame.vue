<template>
  <!-- 登录 / 注册页外框；背景图由总后台配置（ACC-04），未配置时用星空背景 -->
  <div class="auth" :class="{ 'auth--stars': !store.settings.loginBgUrl }" :style="bgStyle">
    <!-- 星空画布是卡片的兄弟节点：卡片的 backdrop-filter 不能套在 fixed 画布外面 -->
    <StarfieldBg v-if="!store.settings.loginBgUrl" />
    <!-- 背景图任意深浅都要可读，所以用 strong（更不透明、模糊更强）；星空下固定用深色玻璃 -->
    <GlassCard strong :variant="store.settings.loginBgUrl ? undefined : 'dark'" class="card">
      <!-- 头部：品牌在左、标题在右（参考站布局） -->
      <div class="head">
        <Brand />
        <h1>{{ title }}</h1>
      </div>
      <slot />
    </GlassCard>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { mediaUrl } from '../api.js';
import { store } from '../store.js';
import Brand from './Brand.vue';
import StarfieldBg from './StarfieldBg.vue';
import { GlassCard } from './glass/index.js';

defineProps({ title: { type: String, required: true } });

const bgStyle = computed(() =>
  // 上传的图片是 media/site/xxx 相对路径，经 mediaUrl 转成 /api/media/...；http(s) 和 / 开头的原样
  store.settings.loginBgUrl ? { backgroundImage: `url("${encodeURI(mediaUrl(store.settings.loginBgUrl))}")` } : null,
);
</script>

<style scoped>
.auth {
  min-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--glass-page-color);
  background-size: cover;
  background-position: center;
  padding: 24px;
  box-sizing: border-box;
}
.auth--stars {
  background-color: #05070d;
}
/* 居中毛玻璃卡片：玻璃面 / 阴影由 GlassCard 负责，这里只定尺寸和圆角 */
.card {
  --glass-card-padding: 32px 32px 24px;
  --glass-card-radius: 20px;
  position: relative; /* 盖在 fixed 星空画布上面 */
  width: 100%;
  max-width: 440px;
}
/* 输入框按参考站：高 42px、圆角 8px（Element Plus 默认 32px 偏扁） */
.card :deep(.el-input) {
  --el-input-height: 42px;
  --el-input-border-radius: 8px;
}
/* 标签加粗，与输入框间距收紧 */
.card :deep(.el-form-item__label) {
  font-weight: 600;
  font-size: 13px;
  line-height: 20px;
  margin-bottom: 8px;
}
.card :deep(.el-form-item) {
  margin-bottom: 16px;
}
/* 主按钮：更高更圆，和输入框拉开层级 */
.card :deep(.el-button--primary) {
  height: 46px;
  margin-top: 8px;
  border-radius: 10px;
  font-size: 15px;
  font-weight: 600;
}
/* 头部：品牌在左、标题在右 */
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 24px;
}
h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  white-space: nowrap;
}

/*
 * 星空下的深色玻璃。登录页没有 html.dark（总后台始终浅色），
 * 所以把卡片内 Element Plus 用到的变量在这里局部换成深色，保证表单可读。
 * 对比度按“最坏背景”算：亮星云 / 星团模糊后从卡片背后透上来的那块颜色。
 * - 底色偏冷蓝（中性灰在紫红星云上发脏）；不透明度见下方变量
 * - saturate 115%：180% 会把星云的洋红 / 青推成荧光，玻璃发彩、字发虚
 * - 顶部内高光 + 底部暗线做出玻璃厚度；叠 3% 噪点，消除大半径模糊在暗底上的色带（Fluent Acrylic 的做法）
 */
.auth--stars .card {
  /*
   * 参考站的高通透玻璃：白色渐变 24% → 11%、模糊只有 3px、saturate 150%，星星基本清晰可见。
   * 底色几乎全透明，玻璃感由渐变层给；文字靠 text-shadow 托住（见下方 label / h1 规则）。
   */
  --glass-c-bg-strong: rgba(16, 18, 32, 0.08);
  --glass-c-blur-strong: 3px;
  --glass-c-saturate: 150%;
  --glass-c-border: rgba(255, 255, 255, 0.22);
  color-scheme: dark; /* 自动填充、滚动条、密码眼睛等跟着用深色 */
  border: 1px solid var(--glass-c-border);
  background-image:
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.03'/%3E%3C/svg%3E"),
    linear-gradient(135deg, rgba(255, 255, 255, 0.24), rgba(255, 255, 255, 0.11));
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.14),
    inset 0 -1px 0 rgba(0, 0, 0, 0.25),
    0 24px 64px rgba(0, 0, 0, 0.55),
    0 2px 8px rgba(0, 0, 0, 0.4);

  /* 按钮底用 #0071e3（白字 ~4.8:1；#0a84ff 只有 ~3.7:1）；链接 / 输入框聚焦另用浅蓝 #6cb4ff */
  /* 星空深色底上为保证对比度 4.5:1 用的主色浅色派生，不是第二强调色 */
  --auth-link: #6cb4ff;
  --el-color-primary: #0071e3;
  --el-color-primary-rgb: 0, 113, 227;
  --el-color-primary-light-3: #0077ed;
  --el-color-primary-light-5: #3d8fe0;
  --el-color-primary-light-7: #1a3d66;
  --el-color-primary-light-8: #142f4f;
  --el-color-primary-light-9: #0f2239;
  --el-color-primary-dark-2: #005bb8;
  --el-color-danger: #ff8a8a;
  --el-color-danger-light-9: rgba(255, 138, 138, 0.12);
  --el-color-error: #ff8a8a;
  --el-color-error-light-9: rgba(255, 138, 138, 0.12);

  --el-text-color-primary: #f5f5f7;
  --el-text-color-regular: #e5e5ea;
  --el-text-color-secondary: #c7c7cc;
  /* 输入框底更亮（白 16%），占位符同步提亮，否则对比度不到 4.5:1 */
  --el-text-color-placeholder: #c7c7cc;
  /* 输入框边框白 50%：暗处约 3.8:1（22% 只有 1.89，不够 1.4.11 的 3:1） */
  --el-border-color: rgba(255, 255, 255, 0.5);
  --el-border-color-hover: rgba(255, 255, 255, 0.36);
  --el-border-color-light: rgba(255, 255, 255, 0.16);
  /* 参考站输入框：深色 16% 底 + 浅色 16% 描边，比卡片略暗，形成内凹感 */
  --el-fill-color-blank: rgba(3, 10, 24, 0.16);
  --el-fill-color-light: rgba(255, 255, 255, 0.08);
  --el-disabled-bg-color: rgba(255, 255, 255, 0.04);
}
/* 模糊只有 3px，亮星会直接从字背后透出来：标题 / 标签 / 链接加一层暗投影保证可读 */
.auth--stars .card h1,
.auth--stars .card :deep(.brand),
.auth--stars .card :deep(.el-form-item__label),
.auth--stars .card :deep(.hint),
.auth--stars .card :deep(.links),
.auth--stars .card :deep(a) {
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.65);
}
/* 玻璃上不放主色链接（Fluent 的建议）：用浅蓝 + 下划线 */
.auth--stars .card :deep(a) {
  color: var(--auth-link);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.auth--stars .card :deep(.el-input__wrapper.is-focus) {
  box-shadow:
    0 0 0 1px var(--auth-link) inset,
    0 0 0 3px color-mix(in srgb, var(--auth-link) 30%, transparent);
}
.auth--stars .card :deep(.el-button:focus-visible) {
  outline: 2px solid var(--auth-link);
  outline-offset: 2px;
}
/* 降级：不支持毛玻璃 / 降低透明度 / 增强对比度 / 强制颜色 */
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .auth--stars .card {
    --glass-c-bg-strong: rgba(16, 18, 32, 0.94);
  }
}
@media (prefers-reduced-transparency: reduce) {
  .auth--stars .card {
    --glass-c-bg-strong: #12141f;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
@media (prefers-contrast: more) {
  .auth--stars .card {
    --glass-c-bg-strong: #0b0c14;
    --glass-c-border: rgba(255, 255, 255, 0.5);
    --el-text-color-secondary: #e5e5ea;
    --el-text-color-placeholder: #e5e5ea;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
@media (forced-colors: active) {
  .auth--stars .card {
    border: 1px solid CanvasText;
  }
}
</style>
