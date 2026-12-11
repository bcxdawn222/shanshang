<script setup lang="ts">
import { ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api, mediaUrl } from '../../api.js';
import { at, overseasError } from '../../i18n';
import { genderLabel, invalid, record } from '../../api/contracts';
import { canBoost, type OverseasGarment } from '../../api/overseas';
import { useOverseasGarments } from '../../composables/useOverseasGarments';
import OverseasFolderCard from '../../components/overseas/OverseasFolderCard.vue';
import TrainingBoostModal from '../../components/overseas/TrainingBoostModal.vue';
const { items, error, loading, load, remaining, status } = useOverseasGarments();
const selected = ref<OverseasGarment[]>([]), boostItems = ref<OverseasGarment[]>([]), boostOpen = ref(false), confirming = ref<number | null>(null);
const selectable = (garment: OverseasGarment) => canBoost(garment);
function boost(garments: OverseasGarment[]) { boostItems.value = garments; boostOpen.value = true; }
async function confirm(garment: OverseasGarment) {
  if (confirming.value !== null) return;
  confirming.value = garment.id;
  try {
    const result: unknown = await api('merchant/garments/confirm', { method: 'POST', body: { ids: [garment.id] } });
    if (!record(result) || !Array.isArray(result.ok) || !Array.isArray(result.skipped)) return invalid();
    if (result.ok.includes(garment.id)) ElMessage.success(at('已确认上架', 'Garment published'));
    else ElMessage.warning(at('该服饰暂不能确认，请刷新状态后重试', 'This garment cannot be confirmed yet. Refresh its status and try again.'));
    await load();
  } catch (e) { ElMessage.error(overseasError(e)); }
  finally { confirming.value = null; }
}
</script>
<template>
  <section class="upload-page">
    <header><h1>{{ at('上传并提交服饰', 'Upload & Submit Garments') }}</h1>
      <p>{{ at('将文件夹拖入对应入口，检查预览后提交。普通训练预计 20 分钟–1 小时。', 'Drop a folder into its category, review the images, then submit. Standard training takes 20 minutes–1 hour.') }}</p></header>
    <div class="upload-categories">
      <OverseasFolderCard gender="male" :title="at('男士服装', `Men's Wear`)" @uploaded="load" />
      <OverseasFolderCard gender="female" :title="at('女士服装', `Women's Wear`)" @uploaded="load" />
      <OverseasFolderCard gender="kid" :title="at('童装', `Kids' Wear`)" @uploaded="load" />
    </div>
    <el-card shadow="never">
      <template #header><div class="list-heading"><h2>{{ at('提交记录', 'Submitted garments') }}</h2>
        <div><el-button type="primary" :disabled="!selected.length || selected.length > 50" @click="boost(selected)">{{ at('加速所选服饰', 'Fast-track selected') }} ({{ selected.length }})</el-button>
        <el-button :loading="loading" @click="load">{{ at('刷新', 'Refresh') }}</el-button></div></div></template>
      <el-alert v-if="error" type="error" :title="overseasError(error)" :closable="false" />
      <el-table v-else v-loading="loading" :data="items" row-key="id" :empty-text="at('还没有提交服饰，请从上方选择文件夹', 'No submissions yet. Choose a folder above to begin.')" @selection-change="selected = $event">
        <el-table-column type="selection" :selectable="selectable" width="48" />
        <el-table-column :label="at('服饰', 'Garment')" min-width="220"><template #default="{ row }"><div class="garment"><img :src="mediaUrl(row.imagePath)" :alt="row.title" width="48" height="64" loading="lazy" /><div>{{ row.title }}<small>{{ genderLabel(row.gender) }}</small></div></div></template></el-table-column>
        <el-table-column :label="at('状态', 'Status')" min-width="140"><template #default="{ row }"><el-tag :type="row.awaitingConfirm ? 'warning' : row.status === 'ready' ? 'success' : 'info'">{{ status(row) }}</el-tag></template></el-table-column>
        <el-table-column :label="at('预计训练时间', 'Estimated training')" min-width="200"><template #default="{ row }"><template v-if="row.status === 'reviewing'">{{ row.trainMode === 'accelerated' ? at('加速 3–5 分钟', 'Fast-track: 3–5 min') : at('20 分钟–1 小时', '20 min–1 hour') }}<small>{{ at('剩余', 'Remaining') }} {{ remaining(row) }}</small></template><span v-else>—</span></template></el-table-column>
        <el-table-column :label="at('操作', 'Actions')" min-width="220"><template #default="{ row }">
          <el-button v-if="row.awaitingConfirm" type="success" :loading="confirming === row.id" :disabled="confirming !== null" @click="confirm(row)">{{ at('确认上架', 'Confirm') }}</el-button>
          <el-button v-else-if="row.status === 'reviewing'" type="primary" plain :disabled="!canBoost(row)" @click="boost([row])">{{ row.boostPending ? at('等待付款', 'Awaiting payment') : at('加速训练（3–5 分钟）', 'Fast-Track (3–5 min)') }}</el-button>
        </template></el-table-column>
      </el-table>
    </el-card>
    <TrainingBoostModal v-model="boostOpen" :garments="boostItems" @paid="load" />
  </section>
</template>
<style scoped>
.upload-page { display: grid; gap: 24px; }h1 { font-size: 24px; margin: 0 0 8px; }header p { color: var(--el-text-color-secondary); margin: 0; }
.upload-categories { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }.list-heading { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
h2 { font-size: 20px; margin: 0; }.garment { display: flex; gap: 12px; align-items: center; }img { object-fit: cover; border-radius: 8px; }small { display: block; color: var(--el-text-color-secondary); margin-top: 4px; }
@media (max-width: 1000px) { .upload-categories { grid-template-columns: 1fr; } }
</style>
