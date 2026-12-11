<template>
  <section>
    <div class="security-toolbar">
      <span class="muted">诱饵路径与诱饵凭证的访问记录</span>
      <el-button :icon="Refresh" :loading="loading" @click="refresh">刷新</el-button>
    </div>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="refresh" />
    <div v-else v-loading="loading">
      <el-table :data="data?.items || []" class="security-table security-wide-table" stripe border empty-text="暂无蜜罐命中记录">
        <el-table-column prop="label" label="蜜罐 / 诱饵" min-width="260" show-overflow-tooltip />
        <el-table-column prop="hits24h" label="24 小时命中" width="120" />
        <el-table-column prop="hits30d" label="30 天命中" width="115" />
        <el-table-column label="最近来源 IP" min-width="150"><template #default="{ row }">
          <el-button v-if="row.lastIp" link type="primary" @click="emit('timeline', { ip: row.lastIp })">{{ row.lastIp }}</el-button><span v-else>-</span>
        </template></el-table-column>
        <el-table-column label="最近命中" min-width="165"><template #default="{ row }">{{ time(row.lastAt) }}</template></el-table-column>
      </el-table>
      <div class="security-mobile-list">
        <el-empty v-if="!data?.items.length && !loading" description="暂无蜜罐命中记录" :image-size="64" />
        <article v-for="row in data?.items" :key="row.label">
          <h3><code>{{ row.label }}</code></h3>
          <dl><dt>24 小时</dt><dd>{{ row.hits24h }} 次</dd><dt>30 天</dt><dd>{{ row.hits30d }} 次</dd>
            <dt>最近来源</dt><dd>{{ row.lastIp || '-' }}</dd><dt>最近命中</dt><dd>{{ time(row.lastAt) }}</dd></dl>
          <footer v-if="row.lastIp"><el-button @click="emit('timeline', { ip: row.lastIp })">查看时间线</el-button></footer>
        </article>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { Refresh } from '@element-plus/icons-vue';
import { api } from '../../../api.js';
import LoadError from '../../../components/LoadError.vue';
import { parseHoneypots, type TimelineTarget } from './types';
import { time, useSecurityResource } from './ui';
const emit = defineEmits<{ timeline: [target: TimelineTarget] }>();
const { data, loading, error, refresh } = useSecurityResource(async signal =>
  parseHoneypots(await api('admin/security/honeypots', { signal })));
</script>
