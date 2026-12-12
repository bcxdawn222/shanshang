<template>
  <div>
    <el-card shadow="never" class="block">
      <template #header>{{ at('我要留言', 'Send feedback') }}</template>
      <el-form @submit.prevent="submit">
        <el-form-item>
          <el-input v-model="content" type="textarea" :rows="4" maxlength="500" show-word-limit :placeholder="at('问题、建议都可以写，管理员会尽快回复', 'Send a question or suggestion and the administrator will reply as soon as possible')" :aria-label="at('留言内容', 'Message')" />
        </el-form-item>
        <!-- 放进 form-item 才能套用表单主按钮标准（46px） -->
        <el-form-item class="form-actions">
          <el-button type="primary" native-type="submit" :loading="saving">{{ at('提交', 'Submit') }}</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never">
      <template #header>
        <div class="page-head" style="margin: 0">
          <span>{{ at('我的留言', 'My feedback') }}</span>
          <el-button size="small" @click="load">{{ at('刷新', 'Refresh') }}</el-button>
        </div>
      </template>
      <!-- 状态筛选、关键字（留言 / 回复）都走服务端（全量搜索 + 分页） -->
      <div class="page-head">
        <el-radio-group v-model="status">
          <el-radio-button value="">{{ at('全部', 'All') }}</el-radio-button>
          <el-radio-button value="pending">{{ at('待处理', 'Pending') }}</el-radio-button>
          <el-radio-button value="replied">{{ at('已回复', 'Replied') }}</el-radio-button>
        </el-radio-group>
        <div class="head-actions">
          <el-input
            v-model="keyword"
            class="search"
            clearable
            :prefix-icon="Search"
            :placeholder="at('搜索留言 / 回复内容', 'Search messages or replies')"
            :aria-label="at('搜索留言 / 回复内容', 'Search messages or replies')"
          />
        </div>
      </div>
      <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
      <template v-else>
        <el-empty v-if="!loading && !items.length" :description="emptyText(status ? at('该状态下暂无留言', 'No messages with this status') : at('暂无留言', 'No messages yet'))" />
        <div v-loading="loading">
          <div v-for="f in items" :key="f.id" class="item">
            <div class="meta">
              <el-tag :type="FEEDBACK_STATUS_TAG[f.status]" size="small">{{ FEEDBACK_STATUS_TEXT[f.status] }}</el-tag>
              <span class="muted">{{ fmtTime(f.createdAt) }}</span>
            </div>
            <div class="content">{{ f.content }}</div>
            <div v-if="f.status === 'replied'" class="reply">
              <div class="muted">{{ at('平台回复 ·', 'Platform reply ·') }} {{ fmtTime(f.repliedAt) }}</div>
              <div class="content">{{ f.reply }}</div>
            </div>
          </div>
        </div>
        <el-pagination
          v-if="total > pageSize"
          v-model:current-page="page"
          class="pager"
          background
          layout="total, prev, pager, next"
          :page-size="pageSize"
          :total="total"
          @current-change="load"
        />
      </template>
    </el-card>
  </div>
</template>

<script setup>
import { at } from '../../i18n';
import { Search } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import { useListQuery } from '../../composables/useListQuery.js';
import { FEEDBACK_STATUS_TAG, FEEDBACK_STATUS_TEXT, fmtTime } from '../../store.js';

const content = ref('');
const saving = ref(false);
const items = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);
// 列表加载失败的原因；非空时列表位置显示 LoadError
const loadError = ref('');
const status = ref('');
// 列表是服务端分页：关键字（留言、回复）和 status 都由服务端筛选；
// useListQuery 只负责与 URL 同步，须在首次 load 前恢复；列表直接用服务端返回的 items
const { keyword, emptyText } = useListQuery(items, ['content', 'reply'], {
  status: { ref: status, values: ['', 'pending', 'replied'] },
});

// 关键字防抖 300ms 后回到第 1 页重新请求
let kwTimer = null;
let suppressStatusWatch = false;
watch(status, () => {
  if (!suppressStatusWatch) onStatusChange();
});
watch(keyword, () => {
  clearTimeout(kwTimer);
  kwTimer = setTimeout(onStatusChange, 300);
});
onBeforeUnmount(() => clearTimeout(kwTimer));

let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const query = { page: page.value, pageSize };
    if (status.value) query.status = status.value;
    const kw = keyword.value.trim().slice(0, 50);
    if (kw) query.keyword = kw;
    const res = await api('merchant/feedback', { query });
    if (seq !== loadSeq) return;
    items.value = res.items;
    total.value = res.total;
    loadError.value = '';
  } catch (e) {
    if (seq === loadSeq) loadError.value = e.message || at('加载失败', 'Failed to load');
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

// 切换状态或关键字：回到第一页
function onStatusChange() {
  clearTimeout(kwTimer);
  page.value = 1;
  load();
}

async function submit() {
  if (saving.value) return;
  const text = content.value.trim();
  if (!text) return ElMessage.warning(at('请填写留言内容', 'Enter your message'));
  saving.value = true;
  try {
    await api('merchant/feedback', { method: 'POST', body: { content: text } });
    ElMessage.success(at('已提交，管理员回复后会显示在下方', 'Sent. The administrator’s reply will appear below.'));
    content.value = '';
    if (status.value === 'replied') {
      suppressStatusWatch = true;
      status.value = '';
      try {
        await nextTick();
      } finally {
        suppressStatusWatch = false;
      }
    }
    page.value = 1;
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.block {
  margin-bottom: 16px;
}
.item {
  padding: 12px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.item:last-child {
  border-bottom: none;
}
.meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
/* 最后一行去掉底部间距，避免和卡片 24px 内边距叠加 */
.form-actions {
  margin-bottom: 0;
}
.content {
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.6;
}
.reply {
  margin-top: 8px;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-radius: 8px;
}
.pager {
  margin-top: 16px;
  justify-content: flex-end;
}
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.search {
  width: 240px;
}
@media (max-width: 768px) {
  .head-actions,
  .search {
    width: 100%;
  }
}
</style>
