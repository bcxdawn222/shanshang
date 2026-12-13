<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Picture } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { apiUpload, mediaUrl } from '../../api.js';
import type { Garment } from '../../merchandisingApi.ts';
import { at, errText } from '../../i18n';

const item = defineModel<Garment | null>({ required: true });
const emit = defineEmits<{ changed: [] }>();
const open = computed({ get: () => item.value !== null, set: value => { if (!value) item.value = null; } });
const displayInput = ref<HTMLInputElement>();
const referenceInput = ref<HTMLInputElement>();
const busy = ref(false);
const display = ref<File>();
const reference = ref<File>();
const previews = ref({ display: '', reference: '' });
let controller: AbortController | null = null;
let disposed = false;
function clear() {
  for (const key of ['display', 'reference'] as const) if (previews.value[key]) URL.revokeObjectURL(previews.value[key]);
  previews.value = { display: '', reference: '' };
  display.value = reference.value = undefined;
}
watch(item, clear);
onBeforeUnmount(() => {
  disposed = true;
  controller?.abort();
  clear();
});
function choose(event: Event, kind: 'display' | 'reference') {
  if (!(event.target instanceof HTMLInputElement)) return;
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  if (!/\.(jpe?g|png|webp)$/i.test(file.name) || !file.size || file.size > 10 * 1024 * 1024) {
    ElMessage.warning(at('请选择 10MB 以内的 JPG / PNG / WebP 图片', 'Choose a JPG / PNG / WebP image up to 10 MB'));
    return;
  }
  if (previews.value[kind]) URL.revokeObjectURL(previews.value[kind]);
  previews.value[kind] = URL.createObjectURL(file);
  if (kind === 'display') display.value = file;
  else reference.value = file;
}
async function save() {
  if (!item.value || busy.value || disposed) return;
  const targetId = item.value.id;
  busy.value = true;
  let uploadedAny = false;
  const myController = new AbortController();
  controller = myController;
  try {
    for (const [kind, file] of [['display-image', display.value], ['tryon-reference', reference.value]] as const) {
      if (!file || disposed) continue;
      const data = new FormData();
      data.append('image', file);
      await apiUpload(`merchant/garments/${targetId}/${kind}`, data, { method: 'PUT', signal: myController.signal });
      uploadedAny = true;
      if (kind === 'display-image') display.value = undefined;
      else reference.value = undefined;
    }
    if (disposed) return;
    ElMessage.success(at('图片已补全', 'Images updated'));
    emit('changed');
    item.value = null;
  } catch (error) {
    if (disposed) return;
    if (uploadedAny) emit('changed');
    ElMessage.error(errText(error, '图片更新失败', 'Failed to update images'));
  } finally {
    busy.value = false;
    if (controller === myController) controller = null;
  }
}
</script>
<template>
  <el-dialog v-model="open" :title="at('补全展示图＋试穿图', 'Complete Display + Try-on Images')" width="640px" append-to-body class="garment-images"
    :show-close="!busy" :close-on-click-modal="!busy" :close-on-press-escape="!busy" @closed="clear">
    <div v-if="item" class="image-pair">
      <section>
        <h3>{{ at('模特展示图', 'Model Display Image') }}</h3>
        <img :src="previews.display || mediaUrl(item.imagePath)" :alt="at('展示图预览', 'Display image preview')" />
        <input ref="displayInput" type="file" hidden accept="image/jpeg,image/png,image/webp"
          :aria-label="at('补全展示图', 'Replace display image')" @change="choose($event, 'display')" />
        <el-button :icon="Picture" :disabled="busy" @click="displayInput?.click()">{{ at('选择展示图', 'Choose Display Image') }}</el-button>
      </section>
      <section>
        <h3>{{ at('纯衣物试穿图', 'Garment-only Try-on Image') }}</h3>
        <img :src="previews.reference || mediaUrl(item.tryonReferencePath || item.imagePath)" :alt="at('试穿图预览', 'Try-on image preview')" />
        <input ref="referenceInput" type="file" hidden accept="image/jpeg,image/png,image/webp"
          :aria-label="at('补全试穿图', 'Replace try-on image')" @change="choose($event, 'reference')" />
        <el-button :icon="Picture" :disabled="busy" @click="referenceInput?.click()">{{ at('选择试穿图', 'Choose Try-on Image') }}</el-button>
      </section>
    </div>
    <template #footer>
      <el-button :disabled="busy" @click="open = false">{{ at('取消', 'Cancel') }}</el-button>
      <el-button type="primary" :loading="busy" :disabled="!display && !reference" @click="save">{{ at('保存图片', 'Save Images') }}</el-button>
    </template>
  </el-dialog>
</template>
<style scoped>
.image-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
section { min-width: 0; text-align: center; }
h3 { margin: 0 0 12px; font-size: 14px; }
img { display: block; width: 100%; height: 220px; object-fit: contain; margin-bottom: 12px; }
@media(max-width:480px) { img { height: 160px; } .image-pair { gap: 8px; } }
</style>
<style>.garment-images { max-width: calc(100vw - 24px); }</style>
