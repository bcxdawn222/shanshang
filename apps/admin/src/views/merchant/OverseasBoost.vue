<script setup lang="ts">
import { computed, ref } from 'vue';
import { at, overseasError } from '../../i18n';
import { mediaUrl } from '../../api.js';
import { canBoost } from '../../api/overseas';
import { genderLabel } from '../../api/contracts';
import { useOverseasGarments } from '../../composables/useOverseasGarments';
import TrainingBoostModal from '../../components/overseas/TrainingBoostModal.vue';
const { reviewing, loading, error, load, remaining } = useOverseasGarments();
const selected = ref<number[]>([]), open = ref(false);
const garments = computed(() => reviewing.value.filter(g => selected.value.includes(g.id) && canBoost(g)));
function select(id: number, checked: boolean) { selected.value = checked ? [...selected.value, id] : selected.value.filter(value => value !== id); }
</script>
<template>
  <section>
    <header><div><h1>{{ at('加速训练', 'Fast-Track Training') }}</h1><p>{{ at('选择训练中的服饰，扫码付费后缩短至 3–5 分钟。此服务不扣积分。', 'Select garments in training. After payment, training is shortened to 3–5 minutes. No points are deducted.') }}</p></div>
      <el-button :loading="loading" @click="load">{{ at('刷新', 'Refresh') }}</el-button></header>
    <el-alert v-if="error" type="error" :title="overseasError(error)" :closable="false" />
    <el-empty v-else-if="!loading && !reviewing.length" :description="at('没有待加速的服饰', 'No garments awaiting training')" />
    <div v-loading="loading" class="garments"><el-card v-for="garment in reviewing" :key="garment.id" shadow="never">
      <img :src="mediaUrl(garment.imagePath)" :alt="garment.title" width="240" height="280" loading="lazy" />
      <h2>{{ garment.title }}</h2><p>{{ genderLabel(garment.gender) }} · {{ at('剩余', 'Remaining') }} {{ remaining(garment) }}</p>
      <p v-if="garment.boostPending">{{ at('已有订单等待付款', 'An existing order is awaiting payment') }}</p>
      <p v-else-if="garment.trainMode === 'accelerated'">{{ at('已在加速训练中', 'Fast-track training is already active') }}</p>
      <p v-else-if="!canBoost(garment)">{{ at('训练即将完成，无需加速', 'Training is almost complete; no acceleration needed') }}</p>
      <el-checkbox :model-value="selected.includes(garment.id)" :disabled="!canBoost(garment)" @update:model-value="select(garment.id, $event === true)">{{ at('选择此服饰', 'Select garment') }}</el-checkbox>
    </el-card></div>
    <div class="actions"><span>{{ garments.length }} {{ at('件已选（最多 50 件）', 'selected (maximum 50)') }}</span><el-button type="primary" :disabled="!garments.length || garments.length > 50" @click="open = true">{{ at('加速所选服饰', 'Fast-track selected') }}</el-button></div>
    <TrainingBoostModal v-model="open" :garments="garments" @paid="load" />
  </section>
</template>
<style scoped>
header { display: flex; justify-content: space-between; align-items: center; gap: 16px; }h1 { font-size: 24px; margin: 0; }p { color: var(--el-text-color-secondary); }
.garments { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 16px; margin: 24px 0; }img { width: 100%; object-fit: contain; border-radius: 8px; }h2 { font-size: 16px; }
.actions { display: flex; justify-content: flex-end; align-items: center; gap: 16px; padding: 16px 0; }
</style>
