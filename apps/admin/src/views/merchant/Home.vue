<template>
  <div v-if="account">
    <el-result
      v-if="account.status === 'pending'"
      icon="info"
      title="账号审核中"
      sub-title="平台审核通过后即可上传服饰，请耐心等待或联系平台管理员。"
    />
    <el-result
      v-else-if="account.status === 'rejected'"
      icon="error"
      title="注册未通过审核"
      :sub-title="`原因：${m.reviewNote || '未填写'}。如有疑问请联系平台管理员。`"
    />

    <el-alert
      v-if="points?.hidden"
      type="error"
      show-icon
      :closable="false"
      class="card"
      :title="`余额低于 ${fmtPoints(points.hideThreshold)} 积分，服饰已暂停在设备展示，请充值`"
    />

    <!-- 待办提醒：只用已有接口数据，拿不到的条目不显示 -->
    <el-card v-if="todos.length" shadow="never" class="card">
      <template #header>待办提醒</template>
      <div v-for="t in todos" :key="t.key" class="todo">
        <el-tag :type="t.tag" size="small">{{ t.label }}</el-tag>
        <span class="todo-text">{{ t.text }}</span>
        <el-button type="primary" link @click="router.push(t.to)">{{ t.action }}</el-button>
      </div>
    </el-card>

    <!-- 统计卡片：宽屏一行三块（余额为主指标，略宽），窄屏一块一行；积分加载中显示同形骨架 -->
    <el-row v-if="account.status === 'approved' && (points || pointsLoading)" :gutter="16" class="stat-row">
      <el-col :xs="24" :sm="10">
        <el-card shadow="never" class="card stat-card primary">
          <div class="stat-title">当前余额</div>
          <el-skeleton v-if="!points" animated class="stat-skeleton">
            <template #template>
              <el-skeleton-item variant="text" style="width: 120px; height: 28px" />
            </template>
          </el-skeleton>
          <div v-else class="stat-value" :class="{ negative: points.balance < 0 }">
            {{ fmtPoints(points.balance) }} <span class="stat-unit">积分</span>
          </div>
        </el-card>
      </el-col>
      <el-col :xs="24" :sm="7">
        <el-card shadow="never" class="card stat-card">
          <div class="stat-title">累计试穿时长</div>
          <el-skeleton v-if="!points" animated class="stat-skeleton">
            <template #template>
              <el-skeleton-item variant="text" style="width: 96px; height: 24px" />
            </template>
          </el-skeleton>
          <div v-else class="stat-value">{{ fmtDuration(points.usageMs) }}</div>
        </el-card>
      </el-col>
      <el-col :xs="24" :sm="7">
        <el-card shadow="never" class="card stat-card">
          <div class="stat-title">积分与充值</div>
          <div class="stat-action">
            <el-button type="primary" link @click="router.push('/merchant/points')">查看流水 / 去充值</el-button>
          </div>
        </el-card>
      </el-col>
    </el-row>

    <!-- 账号信息 + 资料设置：宽屏左右并排，窄屏上下堆叠 -->
    <el-row :gutter="16">
      <el-col :xs="24" :lg="account.status === 'approved' ? 14 : 24">
        <el-card shadow="never" class="card">
          <template #header>账号信息</template>
          <el-descriptions :column="narrow ? 1 : 2" border>
            <el-descriptions-item label="用户名">{{ account.username }}</el-descriptions-item>
            <el-descriptions-item label="状态">
              <el-tag :type="STATUS_TAG[account.status]">{{ STATUS_TEXT[account.status] }}</el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="品牌名称">
              {{ m.brandName }}
              <span class="muted">（如需修改请联系管理员）</span>
            </el-descriptions-item>
            <el-descriptions-item label="服饰格位">{{ m.slotQuota }} 格</el-descriptions-item>
            <el-descriptions-item label="联系方式">{{ m.contact || '-' }}</el-descriptions-item>
            <el-descriptions-item label="注册时间">{{ fmtTime(account.createdAt) }}</el-descriptions-item>
          </el-descriptions>
        </el-card>
      </el-col>

      <el-col v-if="account.status === 'approved'" :xs="24" :lg="10">
        <el-card shadow="never" class="card">
          <template #header>资料设置</template>
          <el-form :model="form" label-width="80px" @submit.prevent="save">
            <el-form-item label="昵称">
              <el-input v-model.trim="form.nickname" maxlength="30" />
            </el-form-item>
            <el-form-item label="店铺位置">
              <el-input v-model.trim="form.shopLocation" maxlength="60" placeholder="如：3F-A12 某某女装，试穿时显示在屏幕角落" />
            </el-form-item>
            <el-form-item class="form-actions">
              <el-button type="primary" native-type="submit" :loading="saving">保存</el-button>
            </el-form-item>
          </el-form>
        </el-card>
      </el-col>
    </el-row>
  </div>

  <!-- 首次加载：与最终布局同形的骨架（账号信息 + 资料设置） -->
  <el-row v-else-if="!loadError" :gutter="16" aria-busy="true">
    <el-col :xs="24" :lg="14">
      <el-card shadow="never" class="card">
        <el-skeleton animated :rows="4" />
      </el-card>
    </el-col>
    <el-col :xs="24" :lg="10">
      <el-card shadow="never" class="card">
        <el-skeleton animated :rows="3" />
      </el-card>
    </el-col>
  </el-row>
  <el-empty v-else description="账号信息加载失败，请检查网络后重试" :image-size="72">
    <el-button type="primary" @click="reload">重新加载</el-button>
  </el-empty>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { api } from '../../api.js';
import { useRouter } from 'vue-router';
import { STATUS_TAG, STATUS_TEXT, fmtDuration, fmtPoints, fmtTime, store } from '../../store.js';

const router = useRouter();
const account = ref(null);
const points = ref(null);
// 自己的服饰列表（仅用于待办提醒）；拿不到为 null
const garments = ref(null);
const m = computed(() => account.value?.merchant ?? {});
const form = reactive({ nickname: '', shopLocation: '' });
const saving = ref(false);

function fill(a) {
  account.value = a;
  store.account = { ...store.account, ...a };
  form.nickname = a.nickname;
  form.shopLocation = a.merchant.shopLocation;
}

// 首次加载失败时显示空状态 + 重新加载；积分请求进行中时显示同形骨架
const loadError = ref(false);
const pointsLoading = ref(false);

async function reload() {
  loadError.value = false;
  try {
    fill((await api('merchant/profile')).account);
  } catch (e) {
    ElMessage.error(e.message);
    loadError.value = true;
    return;
  }
  // 积分接口只对已审核商家开放；失败不打扰（服务端未就绪时也不影响概览）
  if (account.value?.status === 'approved') {
    pointsLoading.value = true;
    try {
      const [p, g] = await Promise.all([
        api('merchant/points').catch(() => null),
        api('merchant/garments').catch(() => null),
      ]);
      points.value = p;
      garments.value = g?.items ?? null;
    } finally {
      pointsLoading.value = false;
    }
  }
}

onMounted(reload);

// 窄屏（< 768px）账号信息改单列，避免横向滚动
const mq = window.matchMedia('(max-width: 767px)');
const narrow = ref(mq.matches);
const onMq = (e) => (narrow.value = e.matches);
mq.addEventListener('change', onMq);
onBeforeUnmount(() => mq.removeEventListener('change', onMq));

// 待办：余额低于隐藏阈值（服饰已暂停展示）、有服饰被驳回；留言没有“未读”数据，不做该条
const todos = computed(() => {
  const list = [];
  if (points.value?.hidden) {
    list.push({
      key: 'balance',
      tag: 'danger',
      label: '余额不足',
      text: `余额低于 ${fmtPoints(points.value.hideThreshold)} 积分，服饰已暂停在设备展示`,
      action: '去充值',
      to: '/merchant/points',
    });
  }
  const rejected = (garments.value ?? []).filter((x) => x.status === 'rejected').length;
  if (rejected) {
    list.push({
      key: 'rejected',
      tag: 'warning',
      label: '服饰未通过',
      text: `有 ${rejected} 件服饰未通过审核，请查看原因后处理`,
      action: '去查看',
      to: { path: '/merchant/garments', query: { status: 'rejected' } },
    });
  }
  return list;
});

async function save() {
  if (!form.nickname) {
    ElMessage.warning('昵称不能为空');
    return;
  }
  saving.value = true;
  try {
    fill((await api('merchant/profile', { method: 'PUT', body: { ...form } })).account);
    ElMessage.success('已保存');
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.card {
  margin-bottom: 16px;
}
/* 同一行指标卡等高 */
.stat-row > .el-col {
  display: flex;
}
.stat-card {
  flex: 1;
  min-width: 0;
}
.stat-title {
  color: var(--el-text-color-secondary);
  font-size: 13px;
  line-height: 20px;
}
.stat-value {
  margin-top: 8px;
  font-size: 24px;
  font-weight: 600;
  /* 文字行高（与链接按钮同高），不是控件高度，保持 32px */
  line-height: 32px;
  color: var(--el-text-color-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
/* 主指标（余额）：数字更大；负数用危险色（真实状态） */
.stat-card.primary .stat-title {
  color: var(--el-text-color-regular);
  font-weight: 600;
}
.stat-card.primary .stat-value {
  font-size: 32px;
  line-height: 40px;
}
.stat-value.negative {
  color: var(--el-color-danger);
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
.stat-action {
  margin-top: 8px;
  line-height: 32px;
}
/* 最后一行（保存按钮）去掉底部间距，避免和卡片 24px 内边距叠加 */
.form-actions {
  margin-bottom: 0;
}
.todo {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  line-height: 32px;
}
.todo-text {
  flex: 1;
}
.stat-unit {
  font-size: 13px;
  font-weight: 400;
}
</style>
