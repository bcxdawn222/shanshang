<template>
  <el-card v-loading="loading" shadow="never">
    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <div v-else class="tip">
      <el-image
        v-if="qrUrl"
        :src="mediaUrl(qrUrl)"
        :preview-src-list="[mediaUrl(qrUrl)]"
        preview-teleported
        fit="contain"
        class="qr"
        alt="打赏收款码"
      />
      <el-empty v-else-if="loaded" :image-size="80" description="管理员尚未上传收款码" />
      <p class="muted">觉得好用可以扫码打赏作者，金额随意。打赏与积分充值无关，不会增加积分。</p>
    </div>
  </el-card>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { api, mediaUrl } from '../../api.js';
import LoadError from '../../components/LoadError.vue';

const qrUrl = ref('');
const loading = ref(false);
// loaded：至少成功加载过一次；loadError：最近一次加载失败原因
const loaded = ref(false);
const loadError = ref('');

async function load() {
  loading.value = true;
  try {
    qrUrl.value = (await api('merchant/tip')).qrUrl;
    loaded.value = true;
    loadError.value = '';
  } catch (e) {
    loadError.value = e.message || '加载失败';
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.tip {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}
.qr {
  width: 240px;
  height: 240px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}
/* 说明文字：上方 16px，去掉段落默认下边距（卡片已有 24px 内边距） */
.tip p {
  margin: 16px 0 0;
}
</style>
