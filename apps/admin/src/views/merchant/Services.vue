<template>
  <div class="services">
    <p class="intro">以下是平台提供的增值服务。已开通的可以直接使用；想开通哪一项，请联系平台工作人员。</p>
    <div class="grid">
      <el-card v-for="item in items" :key="item.key" shadow="never" class="card" :class="{ on: item.owned }">
        <div class="head">
          <h3>{{ item.label }}</h3>
          <el-tag v-if="item.owned" type="success" disable-transitions>已开通</el-tag>
          <el-tag v-else-if="item.expired" type="warning" disable-transitions>已到期</el-tag>
          <el-tag v-else type="info" disable-transitions>未开通</el-tag>
        </div>
        <p class="desc">{{ item.desc }}</p>
        <div class="foot">
          <span class="price">{{ item.price || '按需开通' }}</span>
          <span v-if="item.owned" class="muted">{{ item.expiresAt ? `有效期至 ${fmtDate(item.expiresAt)}` : '长期有效' }}</span>
          <span v-else class="muted">联系我们开通</span>
        </div>
        <el-button v-if="item.owned && item.page" type="primary" plain size="small" class="go" @click="router.push(item.page)">去使用</el-button>
      </el-card>
    </div>
  </div>
</template>

<script setup lang="ts">
// 商家后台「增值服务」：列出全部增值服务、价格和开通状态；开通由平台在总后台操作
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { store } from '../../store.js';
import type { FeatureStates } from '../../api/features';

const router = useRouter();
const items = computed(() => (store.features as FeatureStates | null)?.items ?? []);
const fmtDate = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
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
