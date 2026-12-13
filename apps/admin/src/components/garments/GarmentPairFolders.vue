<script setup lang="ts">
import { computed, ref } from 'vue';
import { FolderOpened } from '@element-plus/icons-vue';
import { pairGarmentFiles, type GarmentPair } from './pairFiles.ts';
import { at } from '../../i18n';

defineProps<{ disabled: boolean }>();
const emit = defineEmits<{ paired: [pairs: GarmentPair[]] }>();
const displays = ref<File[]>([]);
const references = ref<File[]>([]);
const displayInput = ref<HTMLInputElement>();
const referenceInput = ref<HTMLInputElement>();
const result = computed(() => pairGarmentFiles(displays.value, references.value));
function select(event: Event, kind: 'display' | 'reference') {
  if (!(event.target instanceof HTMLInputElement)) return;
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (kind === 'display') displays.value = files;
  else references.value = files;
  emit('paired', result.value.pairs);
}
</script>

<template>
  <div class="pair-folders">
    <p>{{ at('按同名编号配对。可只选择一个文件夹；缺少另一侧图片时共用现有图片，之后可以补全。', 'Files are paired by matching names. You can pick just one folder; if the other image is missing, the existing image is reused and you can complete it later.') }}</p>
    <div class="folder-buttons">
      <el-button :icon="FolderOpened" :disabled="disabled" @click="displayInput?.click()">{{ at('选择展示图文件夹', 'Choose Display Folder') }}</el-button>
      <el-button :icon="FolderOpened" :disabled="disabled" @click="referenceInput?.click()">{{ at('选择识别图文件夹', 'Choose Reference Folder') }}</el-button>
    </div>
    <input ref="displayInput" hidden type="file" webkitdirectory multiple :disabled="disabled"
      :aria-label="at('展示图文件夹', 'Display image folder')" @change="select($event, 'display')" />
    <input ref="referenceInput" hidden type="file" webkitdirectory multiple :disabled="disabled"
      :aria-label="at('试穿图文件夹', 'Try-on image folder')" @change="select($event, 'reference')" />
    <p role="status">{{ at(`展示图文件 ${displays.length} 个，试穿图文件 ${references.length} 个；已配对 ${result.pairs.length} 款。`,
      `${displays.length} display file(s), ${references.length} try-on file(s); ${result.pairs.length} paired.`) }}</p>
    <div v-if="result.issues.length" class="pair-issues" role="alert">
      <p>{{ at('以下文件不会上传，其他配对成功的款式可以上传：', 'These files will not be uploaded; the other paired items can still be uploaded:') }}</p>
      <ul><li v-for="issue in result.issues" :key="issue">{{ issue }}</li></ul>
    </div>
  </div>
</template>

<style scoped>
.pair-folders p { margin: 8px 0; font-size: 13px; line-height: 1.6; }
.folder-buttons { display: flex; flex-wrap: wrap; gap: 8px; }
.folder-buttons .el-button { margin: 0; }
.pair-issues { max-height: 140px; overflow: auto; color: var(--el-color-warning); overflow-wrap: anywhere; }
.pair-issues ul { padding-left: 20px; font-size: 13px; }
</style>
