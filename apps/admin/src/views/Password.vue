<template>
  <el-card shadow="never">
    <el-form ref="formRef" :model="form" :rules="rules" label-width="96px" @submit.prevent="submit">
      <el-row :gutter="24">
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item :label="at(`原${word}`, 'Current password')" prop="oldPassword">
            <el-input v-model="form.oldPassword" type="password" show-password autocomplete="current-password" />
          </el-form-item>
        </el-col>
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item :label="at(`新${word}`, 'New password')" prop="newPassword">
            <el-input v-model="form.newPassword" type="password" show-password autocomplete="new-password" />
            <div class="muted field-help">{{ at(`${minLen}~64 位`, `${minLen}–64 characters`) }}</div>
          </el-form-item>
        </el-col>
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item :label="at(`确认新${word}`, 'Confirm new password')" prop="confirm">
            <el-input v-model="form.confirm" type="password" show-password autocomplete="new-password" />
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item class="form-actions">
        <el-button type="primary" native-type="submit" :loading="loading">{{ at('保存', 'Save') }}</el-button>
        <span class="muted" style="margin-left: 12px">{{ at('修改后其他设备上的登录会全部退出', 'Other devices will be signed out after the password changes') }}</span>
      </el-form-item>
    </el-form>
  </el-card>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { computed, reactive, ref } from 'vue';
import { api } from '../api.js';
import { at, overseasError } from '../i18n';
import { store } from '../store.js';

const word = computed(() => (store.account?.role === 'admin' ? '口令' : '密码'));
const minLen = computed(() => (store.account?.role === 'admin' ? 12 : 8));
const formRef = ref();
const form = reactive({ oldPassword: '', newPassword: '', confirm: '' });
const loading = ref(false);

const rules = computed(() => ({
  oldPassword: [{ required: true, message: at('请填写', 'Required'), trigger: 'blur' }],
  newPassword: [
    {
      validator: (_r, v, cb) =>
        v && v.length >= minLen.value && v.length <= 64 ? cb() : cb(new Error(at(`长度 ${minLen.value}~64 位`, `Use ${minLen.value}–64 characters`))),
      trigger: 'blur',
    },
  ],
  confirm: [
    { validator: (_r, v, cb) => (v === form.newPassword ? cb() : cb(new Error(at('两次输入不一致', 'Passwords do not match')))), trigger: 'blur' },
  ],
}));

async function submit() {
  if (loading.value) return;
  loading.value = true;
  try {
    if (!(await formRef.value.validate().catch(() => false))) return;
    await api('auth/password', {
      method: 'POST',
      body: { oldPassword: form.oldPassword, newPassword: form.newPassword },
    });
    ElMessage.success(at('已修改', 'Password updated'));
    formRef.value.resetFields();
  } catch (e) {
    ElMessage.error(overseasError(e));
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
