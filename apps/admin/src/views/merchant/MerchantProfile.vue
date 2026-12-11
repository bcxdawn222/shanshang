<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { getMerchantProfile, saveMerchantProfile, type MerchantProfile } from '../../merchantApi';
import { loadMe } from '../../store.js';
import LoadError from '../../components/LoadError.vue';

const account = ref<MerchantProfile>();
const error = ref('');
const loading = ref(false);
const saving = ref(false);
const form = reactive({ nickname: '', shopLocation: '' });
async function load() {
  loading.value = true;
  error.value = '';
  try {
    account.value = await getMerchantProfile();
    form.nickname = account.value.nickname;
    form.shopLocation = account.value.merchant.shopLocation;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '资料加载失败';
  } finally { loading.value = false; }
}
async function save() {
  if (saving.value) return;
  if (!form.nickname) { ElMessage.warning('昵称不能为空'); return; }
  saving.value = true;
  try {
    account.value = await saveMerchantProfile({ ...form });
    await loadMe();
    ElMessage.success('已保存');
  } catch (cause) { ElMessage.error(cause instanceof Error ? cause.message : '保存失败'); }
  finally { saving.value = false; }
}
onMounted(load);
</script>

<template>
  <section class="merchant-section" v-loading="loading">
    <h2 class="section-title">店铺资料</h2>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="load" />
    <el-form v-else-if="account" class="profile-form" :model="form" label-position="top" @submit.prevent="save">
      <el-alert v-if="account.status !== 'approved'" type="warning" show-icon :closable="false" class="status-alert"
        :title="account.status === 'rejected' ? '账号审核未通过，暂不可修改资料' : '账号审核中，通过后可修改店铺资料'" />
      <el-form-item label="品牌名称"><span class="profile-brand">{{ account.merchant.brandName }}</span></el-form-item>
      <el-form-item label="昵称">
        <el-input v-model.trim="form.nickname" aria-label="昵称" maxlength="30" :disabled="saving || account.status !== 'approved'" />
      </el-form-item>
      <el-form-item label="店铺位置">
        <el-input v-model.trim="form.shopLocation" aria-label="店铺位置" maxlength="60" :disabled="saving || account.status !== 'approved'" />
      </el-form-item>
      <el-button type="primary" native-type="submit" :loading="saving" :disabled="account.status !== 'approved'">保存资料</el-button>
    </el-form>
  </section>
</template>

<style scoped>
.profile-form { max-width: 480px; padding: 8px 0 24px; }
.status-alert { margin-bottom: 16px; }
.profile-brand { line-height: 24px; overflow-wrap: anywhere; }
</style>
