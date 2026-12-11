<template>
  <div class="dashboard">
    <!-- 代付方余额提醒：只针对正在替别的商家付积分的商家；余额正常时不占位，加载失败只在这里显示重试 -->
    <LoadError v-if="sponsorAlerts.error" class="sponsor-alerts" :message="sponsorAlerts.error" :loading="sponsorAlerts.loading" @retry="loadSponsorAlerts" />
    <div v-else-if="sponsorAlerts.items.length" class="sponsor-alerts">
      <el-alert
        v-for="a in sponsorAlerts.items"
        :key="a.id"
        :type="a.level === 'hidden' ? 'error' : 'warning'"
        :title="sponsorAlertText(a)"
        show-icon
        :closable="false"
      >
        <template #default>
          <el-button size="small" :type="a.level === 'hidden' ? 'danger' : 'warning'" @click="router.push({ path: '/admin/points', query: { tab: 'balances' } })">去充值</el-button>
        </template>
      </el-alert>
    </div>
    <!-- 指标卡：宽屏一行四块（首块“待审核商家”为主指标，略宽），窄屏一块一行；各自独立加载，失败只影响本卡 -->
    <el-row :gutter="16" class="stat-row">
      <el-col v-for="c in cards" :key="c.key" :xs="24" :sm="12" :lg="c.primary ? 9 : 5">
        <el-card
          shadow="never"
          class="card stat-card"
          :class="{ primary: c.primary }"
          role="link"
          tabindex="0"
          :aria-label="`${c.title}，查看详情`"
          @click="router.push(c.to)"
          @keydown.enter="router.push(c.to)"
        >
          <div class="stat-title">{{ c.title }}</div>
          <el-skeleton v-if="c.state.loading && !c.state.loaded" animated class="stat-skeleton">
            <template #template>
              <el-skeleton-item variant="text" style="width: 72px; height: 24px" />
            </template>
          </el-skeleton>
          <div v-else-if="c.state.error" class="stat-error" @click.stop @keydown.enter.stop>
            <span class="muted">{{ c.state.error }}</span>
            <el-button link type="primary" :loading="c.state.loading" @click="c.load">重试</el-button>
          </div>
          <div v-else class="stat-value">{{ c.value() }}</div>
          <div class="stat-link muted">查看 ›</div>
        </el-card>
      </el-col>
    </el-row>

    <!-- 待办：最近待审核的商家与服饰 -->
    <el-row :gutter="16">
      <el-col :xs="24" :lg="12">
        <el-card shadow="never" class="card">
          <template #header>
            <div class="todo-head">
              <span>待审核商家</span>
              <router-link to="/admin/merchants?status=pending" class="todo-more">全部</router-link>
            </div>
          </template>
          <LoadError v-if="merchants.error" :message="merchants.error" :loading="merchants.loading" @retry="loadMerchants" />
          <el-skeleton v-else-if="!merchants.loaded" animated :count="3" class="todo-skeleton">
            <template #template>
              <div class="todo-item">
                <div class="todo-main">
                  <el-skeleton-item variant="text" style="width: 40%" />
                  <el-skeleton-item variant="text" style="width: 64%; margin-top: 8px" />
                </div>
              </div>
            </template>
          </el-skeleton>
          <div v-else v-loading="merchants.loading">
            <el-empty v-if="!merchants.items.length" description="暂无待审核商家，新注册的商家会出现在这里" :image-size="64" />
            <ul v-else class="todo-list">
              <li v-for="m in merchants.items.slice(0, TODO_LIMIT)" :key="m.id" class="todo-item">
                <div class="todo-main">
                  <div class="todo-title">{{ m.merchant?.brandName || m.username }}</div>
                  <div class="muted">{{ m.username }} · {{ fmtTime(m.createdAt) }}</div>
                </div>
                <router-link to="/admin/merchants?status=pending" class="todo-go">去处理</router-link>
              </li>
            </ul>
          </div>
        </el-card>
      </el-col>
      <el-col :xs="24" :lg="12">
        <el-card shadow="never" class="card">
          <template #header>
            <div class="todo-head">
              <span>审核期服饰</span>
              <router-link to="/admin/garments?status=reviewing" class="todo-more">全部</router-link>
            </div>
          </template>
          <LoadError v-if="garments.error" :message="garments.error" :loading="garments.loading" @retry="loadGarments" />
          <el-skeleton v-else-if="!garments.loaded" animated :count="3" class="todo-skeleton">
            <template #template>
              <div class="todo-item">
                <el-skeleton-item variant="image" class="thumb" />
                <div class="todo-main">
                  <el-skeleton-item variant="text" style="width: 40%" />
                  <el-skeleton-item variant="text" style="width: 64%; margin-top: 8px" />
                </div>
              </div>
            </template>
          </el-skeleton>
          <div v-else v-loading="garments.loading">
            <el-empty v-if="!garments.items.length" description="暂无审核期服饰" :image-size="64">
              <el-button @click="router.push('/admin/garments')">查看全部服饰</el-button>
            </el-empty>
            <ul v-else class="todo-list">
              <li v-for="g in garments.items.slice(0, TODO_LIMIT)" :key="g.id" class="todo-item">
                <el-image :src="mediaUrl(g.imagePath)" fit="cover" loading="lazy" class="thumb" :alt="g.title" />
                <div class="todo-main">
                  <div class="todo-title">{{ g.title }}</div>
                  <div class="muted">{{ g.brandName }} · 自动上架 {{ fmtTime(g.availableAt) }}</div>
                </div>
                <router-link to="/admin/garments?status=reviewing" class="todo-go">去处理</router-link>
              </li>
            </ul>
          </div>
        </el-card>
      </el-col>
    </el-row>
  </div>
</template>

<script setup>
import { onMounted, reactive } from 'vue';
import { useRouter } from 'vue-router';
import { api, mediaUrl } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import { fmtPoints, fmtTime } from '../../store.js';

const router = useRouter();
const TODO_LIMIT = 5;

const newState = () => reactive({ loading: false, loaded: false, error: '', items: [] });
const merchants = newState();
const garments = newState();
const devices = newState();
const feedback = reactive({ loading: false, loaded: false, error: '', pending: 0 });
const sponsorAlerts = newState();

// 通用加载：成功写入 apply，失败只记录到本状态
async function run(state, fetcher) {
  state.loading = true;
  try {
    await fetcher();
    state.error = '';
    state.loaded = true;
  } catch (e) {
    state.error = e.message || '加载失败';
  } finally {
    state.loading = false;
  }
}

// 服务端列表最多返回 500 条，数量以返回条数为准
const loadMerchants = () =>
  run(merchants, async () => {
    merchants.items = (await api('admin/merchants', { query: { status: 'pending' } })).items;
  });
const loadGarments = () =>
  run(garments, async () => {
    garments.items = (await api('admin/garments', { query: { status: 'reviewing' } })).items;
  });
const loadDevices = () =>
  run(devices, async () => {
    devices.items = (await api('admin/devices')).items;
  });
// 反馈接口分页，响应里的 pending 是全表待处理数；只取 1 条减少传输
const loadFeedback = () =>
  run(feedback, async () => {
    feedback.pending = (await api('admin/feedback', { query: { pageSize: 1 } })).pending;
  });

const loadSponsorAlerts = () =>
  run(sponsorAlerts, async () => {
    sponsorAlerts.items = (await api('admin/points/sponsor-alerts')).items;
  });
// 文案与设计文档「界面」一节一致
function sponsorAlertText(a) {
  const names = a.sponsored.join('、');
  return a.level === 'hidden'
    ? `${a.brandName} 积分 ${fmtPoints(a.balance)} 低于展示阈值 ${fmtPoints(a.hideThreshold)}，它和 ${names} 的服饰已在设备上下架`
    : `${a.brandName} 积分仅剩 ${fmtPoints(a.balance)}，已低于提醒线 ${fmtPoints(a.lowPointsWarnThreshold)}，正在为 ${names} 代付，请尽快充值`;
}

const cards = [
  {
    key: 'merchants',
    title: '待审核商家',
    primary: true,
    state: merchants,
    load: loadMerchants,
    value: () => merchants.items.length,
    to: { path: '/admin/merchants', query: { status: 'pending' } },
  },
  {
    key: 'garments',
    title: '审核期服饰',
    state: garments,
    load: loadGarments,
    value: () => garments.items.length,
    to: { path: '/admin/garments', query: { status: 'reviewing' } },
  },
  {
    key: 'devices',
    title: '在线设备 / 设备总数',
    state: devices,
    load: loadDevices,
    value: () => `${devices.items.filter((d) => d.online).length} / ${devices.items.length}`,
    to: { path: '/admin/devices' },
  },
  {
    key: 'feedback',
    title: '待处理留言',
    state: feedback,
    load: loadFeedback,
    value: () => feedback.pending,
    to: { path: '/admin/feedback' },
  },
];

onMounted(() => {
  loadSponsorAlerts();
  loadMerchants();
  loadGarments();
  loadDevices();
  loadFeedback();
});
</script>

<style scoped>
.card {
  margin-bottom: 16px;
}
/* 同一行指标卡等高（主指标数字更大） */
.sponsor-alerts { display: grid; gap: 8px; margin-bottom: 16px; }
.sponsor-alerts :deep(.el-alert__description) { margin-top: 6px; }
.stat-row > .el-col {
  display: flex;
}
.stat-card {
  flex: 1;
  min-width: 0;
  cursor: pointer;
  transition: transform 0.15s ease;
}
.stat-card:hover {
  transform: translateY(-2px);
}
.stat-card:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
.stat-title {
  color: var(--el-text-color-secondary);
  font-size: 13px;
  line-height: 20px;
}
.stat-value {
  margin-top: 8px;
  font-size: 26px;
  font-weight: 600;
  line-height: 32px;
  min-height: 32px;
  color: var(--el-text-color-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
/* 主指标：数字更大，用主色标示（不加渐变/光晕） */
.stat-card.primary .stat-value {
  font-size: 32px;
  line-height: 40px;
  min-height: 40px;
  color: var(--el-color-primary);
}
.stat-card.primary .stat-title {
  color: var(--el-text-color-regular);
  font-weight: 600;
}
.stat-skeleton {
  display: flex;
  align-items: center;
  margin-top: 8px;
  height: 32px;
}
.stat-card.primary .stat-skeleton {
  height: 40px;
}
.todo-skeleton .todo-item:last-child {
  border-bottom: none;
}
.stat-error {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  min-height: 32px;
}
.stat-link {
  margin-top: 4px;
  text-align: right;
}
.todo-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.todo-more,
.todo-go {
  color: var(--el-color-primary);
  font-size: 13px;
  text-decoration: none;
  white-space: nowrap;
}
.todo-more:hover,
.todo-go:hover {
  text-decoration: underline;
}
.todo-list {
  list-style: none;
  margin: 0;
  padding: 0;
  min-height: 48px;
}
.todo-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--glass-hairline, var(--el-border-color-lighter));
}
.todo-item:last-child {
  border-bottom: none;
}
.todo-main {
  flex: 1;
  min-width: 0;
}
.todo-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thumb {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 6px;
}
@media (prefers-reduced-motion: reduce) {
  .stat-card {
    transition: none;
  }
  .stat-card:hover {
    transform: none;
  }
}
</style>
