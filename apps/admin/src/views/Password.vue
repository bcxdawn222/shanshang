<template>
  <el-card shadow="never">
    <el-form ref="formRef" :model="form" :rules="rules" label-width="96px" @submit.prevent="submit">
      <el-row :gutter="24">
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item :label="`原${word}`" prop="oldPassword">
            <el-input v-model="form.oldPassword" type="password" show-password autocomplete="current-password" />
          </el-form-item>
        </el-col>
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item :label="`新${word}`" prop="newPassword">
            <el-input v-model="form.newPassword" type="password" show-password autocomplete="new-password" />
            <div class="muted field-help">{{ minLen }}~64 位</div>
          </el-form-item>
        </el-col>
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item :label="`确认新${word}`" prop="confirm">
            <el-input v-model="form.confirm" type="password" show-password autocomplete="new-password" />
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item class="form-actions">
        <el-button type="primary" native-type="submit" :loading="loading">保存</el-button>
        <span class="muted" style="margin-left: 12px">修改后其他设备上的登录会全部退出</span>
      </el-form-item>
    </el-form>
  </el-card>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { computed, reactive, ref } from 'vue';
import { api } from '../api.js';
import { store } from '../store.js';

const word = computed(() => (store.account?.role === 'admin' ? '口令' : '密码'));
const minLen = computed(() => (store.account?.role === 'admin' ? 12 : 8));
const formRef = ref();
const form = reactive({ oldPassword: '', newPassword: '', confirm: '' });
const loading = ref(false);

const rules = {
  oldPassword: [{ required: true, message: '请填写', trigger: 'blur' }],
  newPassword: [
    {
      validator: (_r, v, cb) =>
        v && v.length >= minLen.value && v.length <= 64 ? cb() : cb(new Error(`长度 ${minLen.value}~64 位`)),
      trigger: 'blur',
    },
  ],
  confirm: [
    { validator: (_r, v, cb) => (v === form.newPassword ? cb() : cb(new Error('两次输入不一致'))), trigger: 'blur' },
  ],
};

async function submit() {
  if (!(await formRef.value.validate().catch(() => false))) return;
  loading.value = true;
  try {
    await api('auth/password', {
      method: 'POST',
      body: { oldPassword: form.oldPassword, newPassword: form.newPassword },
    });
    ElMessage.success('已修改');
    formRef.value.resetFields();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
/* 最后一行（保存按钮）去掉底部间距，避免和卡片 24px 内边距叠加 */
.form-actions {
  margin-bottom: 0;
}
/* 输入框下方的说明文字，独占一行 */
.field-help {
  width: 100%;
  margin-top: 4px;
}
</style>
