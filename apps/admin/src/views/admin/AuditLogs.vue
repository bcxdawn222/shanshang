<template>
  <div>
    <div class="page-head">
      <div class="filters">
        <el-select v-model="filter.action" clearable filterable placeholder="全部操作" aria-label="按操作筛选" class="action-select" @change="load()">
          <el-option v-for="(text, key) in ACTION_TEXT" :key="key" :label="text" :value="key" />
        </el-select>
        <el-date-picker
          v-model="filter.range"
          type="daterange"
          range-separator="至"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          aria-label="按日期范围筛选"
          @change="load()"
        />
      </div>
      <div class="head-actions">
        <el-button :loading="exporting" @click="onExport">导出</el-button>
      </div>
    </div>
    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load()" />
    <el-table v-else v-loading="loading" :data="items" border stripe>
      <template #empty>
        <el-empty :image-size="80" :description="filter.action || filter.range ? '没有符合筛选条件的日志' : '暂无日志'" />
      </template>
      <el-table-column label="时间" width="150" align="center" class-name="num">
        <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="操作人" width="110">
        <template #default="{ row }">{{ row.actor || '-' }}</template>
      </el-table-column>
      <el-table-column label="操作" width="130">
        <template #default="{ row }">{{ ACTION_TEXT[row.action] || row.action }}</template>
      </el-table-column>
      <el-table-column label="对象" width="110">
        <template #default="{ row }">{{ row.targetType ? `${row.targetType} #${row.targetId}` : '-' }}</template>
      </el-table-column>
      <el-table-column label="详情" min-width="220" show-overflow-tooltip>
        <template #default="{ row }">{{ row.detail ? JSON.stringify(row.detail) : '' }}</template>
      </el-table-column>
      <el-table-column prop="ip" label="IP" width="130" class-name="num" />
    </el-table>
    <div v-if="!loadError" class="more">
      <el-button v-if="hasMore" :loading="loading" @click="load(true)">加载更多</el-button>
      <span v-else-if="items.length" class="muted">没有更多了</span>
    </div>
  </div>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { onMounted, reactive, ref } from 'vue';
import { api, apiDownload } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import { fmtTime } from '../../store.js';

const PAGE = 50;
const ACTION_TEXT = {
  'garment.advance_review': '商家批量提前通过',
  'garment.update': '总后台修改服饰',
  'garment.advance_review.request': '商家申请提前通过',
  'admin.login': '管理员登录',
  'merchant.approve': '审核通过',
  'merchant.reject': '审核驳回',
  'merchant.disable': '停用商家',
  'merchant.enable': '启用商家',
  'merchant.update': '编辑商家',
  'merchant.reset_password': '重置密码',
  'device.bind': '绑定设备',
  'device.update': '编辑设备',
  'device.disable': '停用设备',
  'device.enable': '启用设备',
  'device.delete': '删除待绑定设备',
  'device.hours_adjust': '调整设备时长',
  'device.demo': '设置演示机',
  'settings.update': '修改平台设置',
  'points.add': '加积分',
  'points.deduct': '扣积分',
  'points.config': '修改积分配置',
  'account.password_change': '修改密码',
  'ad.upload': '上传广告素材',
  'ad.delete': '删除广告素材',
  'playlist.update': '修改播放列表',
  'hot.pin': '热门榜置顶',
  'hot.unpin': '热门榜取消置顶',
  'hot.remove': '移出热门榜',
  'hot.restore': '恢复进热门榜',
  'drama.create': '新建短剧专题',
  'drama.update': '修改短剧专题',
  'drama.delete': '删除短剧专题',
  'snapshot.redeem': '核销快照',
  'fun.zodiac': '修改星座轮盘映射',
  'fun.recommend': '修改 AI 推荐选项',
  'fun.fortune': '修改运势文案库',
  'stats.export': '导出数据统计',
  'stats.devices.export': '导出设备使用统计',
  'feedback.create': '提交留言',
  'feedback.reply': '回复留言',
  'site.update': '修改站点信息',
  'audit.export': '导出操作日志',
  'points.ledger_export': '导出积分流水',
};

const items = ref([]);
const loading = ref(false);
const hasMore = ref(false);
// 首屏加载失败的原因；非空时表格位置显示 LoadError（加载更多失败只提示，保留已加载的数据）
const loadError = ref('');
// 筛选：动作精确匹配；日期范围按本地日的 00:00 ~ 23:59:59.999 转毫秒时间戳
const filter = reactive({ action: '', range: null });

function filterQuery() {
  const [start, end] = filter.range ?? [];
  return {
    action: filter.action || undefined,
    from: start ? new Date(start).setHours(0, 0, 0, 0) : undefined,
    to: end ? new Date(end).setHours(23, 59, 59, 999) : undefined,
  };
}

// 筛选变化时 more=false，从第一页重新加载
let loadSeq = 0;
async function load(more = false) {
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const beforeId = more ? items.value.at(-1)?.id : undefined;
    const page = (await api('admin/audit-logs', { query: { limit: PAGE, beforeId, ...filterQuery() } })).items;
    if (seq !== loadSeq) return;
    items.value = more ? [...items.value, ...page] : page;
    hasMore.value = page.length === PAGE;
    loadError.value = '';
  } catch (e) {
    if (seq !== loadSeq) return;
    if (more) ElMessage.error(e.message);
    else loadError.value = e.message || '加载失败';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

// 导出：带当前筛选（不分页，服务端最多 10000 行）；loading 期间按钮不可再点
const exporting = ref(false);
async function onExport() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    await apiDownload('admin/audit-logs/export', { query: filterQuery(), filename: '操作日志.xls' });
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    exporting.value = false;
  }
}

onMounted(() => load());
</script>

<style scoped>
.filters,
.head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.action-select {
  width: 200px;
}
/* 时间、IP 列等宽数字，便于纵向比对 */
:deep(.num) {
  font-variant-numeric: tabular-nums;
}
@media (max-width: 768px) {
  .filters,
  .action-select {
    width: 100%;
  }
}
.more {
  margin-top: 16px;
  text-align: center;
}
</style>
