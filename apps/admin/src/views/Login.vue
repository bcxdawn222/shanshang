<template>
  <AuthFrame :title="isAdmin ? '总后台登录' : '商家登录'">
    <el-form ref="formRef" :model="form" :rules="rules" @submit.prevent="submit" label-position="top">
      <el-form-item :label="isAdmin ? '管理员账号' : '用户名'" prop="username">
        <el-input v-model.trim="form.username" autocomplete="username" />
      </el-form-item>
      <el-form-item :label="isAdmin ? '登录口令' : '密码'" prop="password">
        <el-input v-model="form.password" type="password" show-password autocomplete="current-password" />
      </el-form-item>
      <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="err" />
      <el-button type="primary" native-type="submit" :loading="loading" style="width: 100%">登录</el-button>
    </el-form>
    <p class="hint">登录后将按账号权限自动进入对应页面</p>
    <div v-if="!isAdmin" class="links">
      还没有账号？<router-link to="/merchant/register">注册商家</router-link>
    </div>
  </AuthFrame>
</template>

<script setup>
import { computed, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.js';
import AuthFrame from '../components/AuthFrame.vue';
import { store } from '../store.js';

const props = defineProps({ role: { type: String, required: true } });
const isAdmin = computed(() => props.role === 'admin');
const route = useRoute();
const router = useRouter();
const form = reactive({ username: '', password: '' });
const loading = ref(false);
// error 只放服务端返回的错误；必填项在字段下方提示
const error = ref('');
const formRef = ref();
const rules = computed(() => ({
  username: [{ required: true, message: isAdmin.value ? '请填写管理员账号' : '请填写用户名', trigger: 'blur' }],
  password: [{ required: true, message: isAdmin.value ? '请填写登录口令' : '请填写密码', trigger: 'blur' }],
}));

async function submit() {
  if (loading.value) return;
  if (!(await formRef.value.validate().catch(() => false))) return;
  loading.value = true;
  error.value = '';
  try {
    const { account } = await api(`auth/${props.role}/login`, { method: 'POST', body: form });
    store.account = account;
    // 守卫带来的 redirect 只接受本角色的站内路径
    const redirect = route.query.redirect;
    const ok = typeof redirect === 'string' && redirect.startsWith(`/${props.role}/`);
    router.replace(ok ? redirect : isAdmin.value ? '/admin' : '/merchant');
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
.err {
  margin-bottom: 12px;
}
.hint {
  margin: 16px 0 0;
  text-align: center;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.links {
  margin-top: 10px;
  text-align: center;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
</style>
