<template>
  <section>
    <div class="security-toolbar">
      <div class="security-filters">
        <el-radio-group v-model="view" aria-label="IP 列表视图">
          <el-radio-button value="rules">{{ kind === 'block' ? '封禁列表' : '白名单' }}</el-radio-button>
          <el-radio-button value="protected">受保护 IP</el-radio-button>
        </el-radio-group>
        <template v-if="view === 'rules'">
          <el-select v-if="kind === 'block'" v-model="source" clearable placeholder="全部来源" aria-label="规则来源" @change="filter">
            <el-option value="auto" label="自动" /><el-option value="manual" label="人工" />
          </el-select>
          <el-checkbox v-model="activeOnly" @change="filter">仅有效规则</el-checkbox>
        </template>
      </div>
      <div class="security-actions">
        <el-button :icon="Refresh" :loading="loading" @click="refresh">刷新</el-button>
        <el-button v-if="kind === 'block'" :icon="Delete" type="danger" plain :disabled="saving" @click="clearAuto">清空自动封禁</el-button>
        <el-button :icon="Plus" type="primary" :disabled="saving" @click="openRule()">{{ kind === 'block' ? '新增封禁' : '新增白名单' }}</el-button>
      </div>
    </div>
    <el-alert v-if="protectedWarning" type="warning" :closable="false" show-icon>
      <template #title>此 IP 有活跃门店设备或管理员正在使用，不能按 IP 封禁。</template>
      请到设备风险中重置该设备票据，或到设备管理停用设备。
      <el-button link type="primary" @click="emit('devices')">查看设备风险</el-button>
    </el-alert>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="refresh" />
    <div v-else v-loading="loading">
      <template v-if="view === 'rules'">
        <el-table :data="data?.rules.items || []" class="security-table security-wide-table" stripe border empty-text="暂无规则">
          <el-table-column prop="cidr" label="IP / 网段" min-width="165" />
          <el-table-column label="来源" width="75"><template #default="{ row }">{{ row.source === 'auto' ? '自动' : '人工' }}</template></el-table-column>
          <el-table-column prop="reason" label="原因" min-width="180" show-overflow-tooltip />
          <el-table-column label="到期时间" min-width="165"><template #default="{ row }">{{ row.expiresAt === null ? '永久' : time(row.expiresAt) }}</template></el-table-column>
          <el-table-column label="状态" width="75"><template #default="{ row }"><el-tag :type="row.active ? 'success' : 'info'">{{ row.active ? '有效' : '已到期' }}</el-tag></template></el-table-column>
          <el-table-column prop="hits" label="拦截次数" width="90" />
          <el-table-column label="操作" min-width="230" fixed="right"><template #default="{ row }">
            <el-button link type="primary" :disabled="saving" @click="openRule(row)">延期 / 编辑</el-button>
            <el-button v-if="row.expiresAt !== null" link :disabled="saving" @click="makePermanent(row)">转永久</el-button>
            <el-button link type="danger" :disabled="saving" @click="remove(row)">删除</el-button>
          </template></el-table-column>
        </el-table>
        <div class="security-mobile-list">
          <el-empty v-if="!data?.rules.items.length && !loading" description="暂无规则" :image-size="64" />
          <article v-for="row in data?.rules.items" :key="row.id">
            <header><code>{{ row.cidr }}</code><el-tag :type="row.active ? 'success' : 'info'">{{ row.active ? '有效' : '已到期' }}</el-tag></header>
            <dl><dt>原因</dt><dd>{{ row.reason }}</dd><dt>来源</dt><dd>{{ row.source === 'auto' ? '自动' : '人工' }}</dd>
              <dt>到期</dt><dd>{{ row.expiresAt === null ? '永久' : time(row.expiresAt) }}</dd><dt>拦截次数</dt><dd>{{ row.hits }}</dd></dl>
            <footer><el-button :disabled="saving" @click="openRule(row)">延期 / 编辑</el-button>
              <el-button v-if="row.expiresAt !== null" :disabled="saving" @click="makePermanent(row)">转永久</el-button>
              <el-button type="danger" plain :disabled="saving" @click="remove(row)">删除</el-button></footer>
          </article>
        </div>
        <div class="security-pagination"><el-pagination v-model:current-page="page" :page-size="20" :total="data?.rules.total || 0"
          layout="prev, pager, next, total" :pager-count="5" @current-change="refresh" /></div>
      </template>
      <template v-else>
        <el-alert title="这些出口由活跃门店设备或管理员使用，不能创建 IP 封禁规则。" type="info" :closable="false" show-icon />
        <el-table :data="data?.protected.items || []" class="security-table" stripe border empty-text="暂无受保护出口">
          <el-table-column label="IP" min-width="145"><template #default="{ row }">
            <el-button link type="primary" @click="emit('timeline', { ip: row.ip })">{{ row.ip }}</el-button>
          </template></el-table-column>
          <el-table-column label="活跃设备" min-width="220"><template #default="{ row }">
            <div v-for="device in row.devices" :key="device.id">{{ device.name || device.code }} · {{ device.code }}<div class="muted">{{ time(device.lastSeenAt) }}</div></div>
            <span v-if="!row.devices.length">-</span>
          </template></el-table-column>
          <el-table-column label="管理员会话" min-width="120"><template #default="{ row }">{{ row.adminSession ? '使用中' : '-' }}</template></el-table-column>
        </el-table>
      </template>
    </div>
    <el-dialog v-model="dialog.open" :title="dialog.id === null ? (kind === 'block' ? '新增封禁' : '新增白名单') : '编辑规则'"
      width="500px" class="security-rule-dialog" :close-on-click-modal="!saving" :show-close="!saving" :close-on-press-escape="!saving">
      <el-form label-position="top" @submit.prevent="submit">
        <el-form-item label="IP / 网段"><el-input v-model.trim="dialog.cidr" :disabled="dialog.id !== null" placeholder="如 203.0.113.10 或 203.0.113.0/24" maxlength="49" /></el-form-item>
        <el-form-item label="原因"><el-input v-model.trim="dialog.reason" type="textarea" :rows="3" maxlength="200" show-word-limit /></el-form-item>
        <el-form-item label="有效期">
          <el-radio-group v-model="dialog.expiryMode">
            <el-radio v-if="dialog.id !== null" value="keep">保持原到期时间（{{ dialog.currentExpiryText }}）</el-radio>
            <el-radio value="duration">重新设置（从现在起生效）</el-radio>
            <el-radio value="permanent">永久</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="dialog.expiryMode === 'duration'" label="从现在起生效的分钟数">
          <el-input-number v-model="dialog.minutes" :min="5" :max="525600" :precision="0" :step="5" />
        </el-form-item>
      </el-form>
      <template #footer><el-button :disabled="saving" @click="dialog.open = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submit">保存</el-button></template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { Delete, Plus, Refresh } from '@element-plus/icons-vue';
import { api, ApiError } from '../../../api.js';
import LoadError from '../../../components/LoadError.vue';
import { parseClearResponse, parseDeleteResponse, parseProtectedIps, parseRuleResponse, parseRules,
  type CreateRule, type IpRule, type RuleKind, type RuleSource, type TimelineTarget, type UpdateRule } from './types';
import { confirmAction, errorMessage, performAction, time, useSecurityResource } from './ui';
import { remember } from '../../../composables/useRemember';

const props = defineProps<{ kind: RuleKind }>();
const emit = defineEmits<{ devices: []; timeline: [target: TimelineTarget] }>();
const view = remember('security.ipRules.view', ref('rules'), ['rules', 'protected']), source = ref<RuleSource | ''>(''), activeOnly = ref(true), page = ref(1);
const saving = ref(false), protectedWarning = ref(false);
const dialog = reactive<{
  open: boolean;
  id: number | null;
  cidr: string;
  reason: string;
  expiryMode: 'keep' | 'duration' | 'permanent';
  currentExpiryText: string;
  minutes: number | undefined;
}>({ open: false, id: null, cidr: '', reason: '', expiryMode: 'duration', currentExpiryText: '', minutes: 60 });
const { data, loading, error, refresh } = useSecurityResource(async signal => {
  const [rules, protectedIps] = await Promise.all([
    api('admin/security/ip-rules', { query: { kind: props.kind, source: source.value,
      active: activeOnly.value ? 1 : undefined, page: page.value, pageSize: 20 }, signal }),
    api('admin/security/protected-ips', { signal }),
  ]);
  return { rules: parseRules(rules), protected: parseProtectedIps(protectedIps) };
});
async function filter() { page.value = 1; await refresh(); }
function openRule(rule?: IpRule) {
  dialog.id = rule?.id ?? null; dialog.cidr = rule?.cidr ?? ''; dialog.reason = rule?.reason ?? '';
  if (rule) {
    dialog.expiryMode = 'keep';
    dialog.currentExpiryText = rule.expiresAt === null
      ? '永久'
      : `${time(rule.expiresAt)}${rule.active ? '' : '，已到期'}`;
  } else {
    dialog.expiryMode = 'duration';
    dialog.currentExpiryText = '';
  }
  dialog.minutes = rule?.expiresAt && rule.expiresAt > Date.now()
    ? Math.min(525600, Math.max(5, Math.ceil((rule.expiresAt - Date.now()) / 60_000))) : 60;
  dialog.open = true;
  protectedWarning.value = false;
}
function reportRuleError(failure: unknown) {
  if (failure instanceof ApiError && failure.status === 409 && failure.code === 'IP_PROTECTED') {
    dialog.open = false; protectedWarning.value = true;
  } else ElMessage.error(errorMessage(failure));
}
async function submit() {
  if (saving.value) return;
  if (!dialog.cidr || !dialog.reason || (dialog.expiryMode === 'duration' && (!dialog.minutes || dialog.minutes < 5))) {
    ElMessage.warning('请填写 IP、原因和有效期'); return;
  }
  saving.value = true;
  try {
    if (dialog.id === null) {
      const expiresInMinutes = dialog.expiryMode === 'permanent' ? null : dialog.minutes;
      const body: CreateRule = { cidr: dialog.cidr, kind: props.kind, reason: dialog.reason, expiresInMinutes };
      parseRuleResponse(await api('admin/security/ip-rules', { method: 'POST', body }));
    } else {
      const body: UpdateRule = { reason: dialog.reason };
      if (dialog.expiryMode === 'permanent') body.expiresInMinutes = null;
      else if (dialog.expiryMode === 'duration') body.expiresInMinutes = dialog.minutes;
      parseRuleResponse(await api(`admin/security/ip-rules/${dialog.id}`, { method: 'PATCH', body }));
    }
    dialog.open = false; ElMessage.success('规则已保存'); await refresh();
  } catch (failure) {
    reportRuleError(failure);
  } finally { saving.value = false; }
}
async function makePermanent(rule: IpRule) {
  if (saving.value) return;
  saving.value = true;
  try {
    if (!(await confirmAction(`将 ${rule.cidr} 转为永久人工规则？`, '转为永久规则'))) return;
    parseRuleResponse(await api(`admin/security/ip-rules/${rule.id}`, { method: 'PATCH', body: { expiresInMinutes: null } }));
    ElMessage.success('已转为永久规则'); await refresh();
  } catch (failure) { reportRuleError(failure); }
  finally { saving.value = false; }
}
async function remove(rule: IpRule) {
  if (saving.value) return;
  saving.value = true;
  try {
    if (!(await confirmAction(`确定删除 ${rule.cidr} 的规则？`, '删除规则', '确认删除'))) return;
    if (await performAction(async () => parseDeleteResponse(await api(`admin/security/ip-rules/${rule.id}`,
      { method: 'DELETE' })), '规则已删除')) await refresh();
  } finally { saving.value = false; }
}
async function clearAuto() {
  if (saving.value) return;
  saving.value = true;
  try {
    if (!(await confirmAction('清空全部自动封禁后，这些 IP 将可重新访问。人工封禁与白名单不受影响。', '清空自动封禁', '确认清空'))) return;
    const result = parseClearResponse(await api('admin/security/ip-rules/clear-auto', { method: 'POST' }));
    ElMessage.success(`已清空 ${result.removed} 条自动封禁`); await refresh();
  } catch (failure) { ElMessage.error(errorMessage(failure)); }
  finally { saving.value = false; }
}
</script>
