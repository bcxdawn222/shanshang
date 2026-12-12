<template>
  <div class="services">
    <p class="intro">{{ at('以下是平台提供的增值服务。已开通的可以直接使用；想开通哪一项，请联系平台工作人员。', 'These are the value-added services we offer. Enabled services are ready to use; contact us to enable any of the others.') }}</p>
    <div class="grid">
      <el-card v-for="item in items" :key="item.key" shadow="never" class="card" :class="{ on: item.owned }">
        <div class="head">
          <h3>{{ text(item).label }}</h3>
          <el-tag v-if="item.owned" type="success" disable-transitions>{{ at('已开通', 'Enabled') }}</el-tag>
          <el-tag v-else-if="item.expired" type="warning" disable-transitions>{{ at('已到期', 'Expired') }}</el-tag>
          <el-tag v-else type="info" disable-transitions>{{ at('未开通', 'Not enabled') }}</el-tag>
        </div>
        <p class="desc">{{ text(item).desc }}</p>
        <div class="foot">
          <span class="price">{{ price(item) }}</span>
          <span v-if="item.owned" class="muted">{{ item.expiresAt ? at(`有效期至 ${fmtDate(item.expiresAt)}`, `Valid until ${fmtDate(item.expiresAt)}`) : at('长期有效', 'No expiry') }}</span>
          <span v-else class="muted">{{ at('联系我们开通', 'Contact us to enable') }}</span>
        </div>
        <el-button v-if="item.owned && item.page" type="primary" plain size="small" class="go" @click="router.push(item.page)">{{ at('去使用', 'Open') }}</el-button>
      </el-card>
    </div>
  </div>
</template>

<script setup lang="ts">
// 商家后台「增值服务」：列出全部增值服务、价格和开通状态；开通由平台在总后台操作
// 名称、介绍、价格是服务端给的中文（server/src/lib/merchantFeatures.ts），英文按服务编号对照
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { store } from '../../store.js';
import { at, isAdminEn } from '../../i18n';
import type { FeatureItem, FeatureStates } from '../../api/features';

const EN: Record<string, { label: string; desc: string }> = {
  train_basic: { label: 'Basic Training Pack', desc: '59 display sets in total (men, women and kids). Without a subscription, training takes 30+ minutes and waits in a queue; with one, training is moved up automatically based on the queue' },
  train_pro: { label: 'Pro Training Pack', desc: '89 display sets in total (men, women and kids). Training is moved up automatically based on the queue' },
  train_max: { label: 'Max Training Pack', desc: '199 display sets in total (men, women and kids). Garments go live within 1 minute of upload' },
  slot_expand: { label: 'Extra Display Slots', desc: 'Adds 99 display sets to any training pack. When it expires, displayed garments stay; new uploads go to the warehouse' },
  data_hosting: { label: 'Managed Catalog Service', desc: 'We upload your garments and complete training for you' },
  stats_board: { label: 'Business Analytics', desc: 'Per-location data: impressions, try-ons, photos, redemptions and garment rankings' },
  size_charts: { label: 'Brand Size Charts', desc: 'Body scanning recommends sizes to shoppers from your size charts' },
  devices: { label: 'Device Management', desc: 'Remote restart, scheduled shutdown, daily sleep and idle videos' },
  redeem: { label: 'Promotions & Redemption', desc: 'Redeem coupons and shopper snapshots' },
  home: { label: 'Account Overview', desc: 'Account, slot and device summary' },
};

const router = useRouter();
const items = computed(() => (store.features as FeatureStates | null)?.items ?? []);
const fmtDate = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const text = (item: FeatureItem) => (isAdminEn.value && EN[item.key]) || { label: item.label, desc: item.desc };
const price = (item: FeatureItem) => {
  if (!item.price) return at('按需开通', 'On request');
  return isAdminEn.value ? item.price.replace(/^([\d.*]+)\s*元\s*\/\s*年$/, '¥$1 / year') : item.price;
};
</script>

<style scoped>
.intro { margin: 0 0 16px; color: var(--el-text-color-secondary); font-size: 13px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 16px; }
.card { border-radius: 14px; }
.card.on { border-color: var(--el-color-success-light-5); }
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.head h3 { margin: 0; font-size: 16px; }
.desc { margin: 10px 0 14px; min-height: 40px; font-size: 13px; line-height: 1.6; color: var(--el-text-color-regular); }
.foot { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.price { font-size: 18px; font-weight: 600; color: var(--el-color-primary); font-variant-numeric: tabular-nums; }
.muted { font-size: 12px; color: var(--el-text-color-secondary); }
.go { margin-top: 12px; }
</style>
