<template>
  <el-card v-loading="loading" shadow="never">
    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <!-- 管理员未配置任何联系方式时给空状态，避免一屏 '-' -->
    <el-empty v-else-if="loaded && !info.phone && !info.address && !info.wechatQrUrl" :image-size="80" :description="at('管理员尚未配置联系方式', 'The administrator has not added contact details')" />
    <el-row v-else :gutter="24">
      <el-col :xs="24" :md="14" :lg="16">
        <el-descriptions :column="1" border>
          <el-descriptions-item :label="at('联系电话', 'Phone')">{{ info.phone || '-' }}</el-descriptions-item>
          <el-descriptions-item :label="at('地址', 'Address')">{{ info.address || '-' }}</el-descriptions-item>
        </el-descriptions>
      </el-col>
      <el-col :xs="24" :md="10" :lg="8">
        <div class="qr-box">
          <div class="qr-title">{{ at('微信二维码', 'WeChat QR code') }}</div>
          <el-image
            v-if="info.wechatQrUrl"
            :src="mediaUrl(info.wechatQrUrl)"
            :preview-src-list="[mediaUrl(info.wechatQrUrl)]"
            preview-teleported
            fit="contain"
            class="qr"
            :alt="at('平台微信二维码', 'Platform WeChat QR code')"
          />
          <span v-else class="muted">{{ at('平台尚未上传', 'The platform has not uploaded a code') }}</span>
        </div>
      </el-col>
    </el-row>
    <p class="muted foot-tip">{{ at('有问题也可以在“留言反馈”里留言，管理员回复后会显示在留言列表里。', 'You can also send a question in Feedback. The administrator’s reply will appear in your message list.') }}</p>
  </el-card>
</template>

<script setup>
import { at } from '../../i18n';
import { onMounted, ref } from 'vue';
import { api, mediaUrl } from '../../api.js';
import LoadError from '../../components/LoadError.vue';

const info = ref({ phone: '', address: '', wechatQrUrl: '' });
const loading = ref(false);
// loaded：至少成功加载过一次；loadError：最近一次加载失败原因
const loaded = ref(false);
const loadError = ref('');

async function load() {
  loading.value = true;
  try {
    info.value = await api('merchant/contact');
    loaded.value = true;
    loadError.value = '';
  } catch (e) {
    loadError.value = e.message || at('加载失败', 'Failed to load');
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.qr-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}
.qr-title {
  font-weight: 500;
}
@media (max-width: 991px) {
  .qr-box {
    margin-top: 16px;
  }
}
.qr {
  width: 180px;
  height: 180px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}
/* 底部说明：和上方内容拉开 16px，去掉段落默认下边距（卡片已有 24px 内边距） */
.foot-tip {
  margin: 16px 0 0;
}
</style>
