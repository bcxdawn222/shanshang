<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { mediaUrl } from '../../api.js';
import { at, overseasError } from '../../i18n';
import {
  getMerchantProfile, removeMerchantLogo, saveMerchantProfile, uploadMerchantLogo, type MerchantProfile,
} from '../../merchantApi';
import { loadMe } from '../../store.js';
import LoadError from '../../components/LoadError.vue';

// 店铺资料：显示名称（左上角、右上角都显示它）、店铺位置、店铺标志；品牌名由平台维护
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const account = ref<MerchantProfile>();
const error = ref('');
const loading = ref(false);
const saving = ref(false);
const logoBusy = ref(false);
const logoInput = ref<HTMLInputElement>();
const form = reactive({ nickname: '', shopLocation: '' });
const approved = computed(() => account.value?.status === 'approved');
const logoSrc = computed(() => (account.value?.merchant.logoUrl ? mediaUrl(account.value.merchant.logoUrl) : ''));

async function load() {
  loading.value = true;
  error.value = '';
  try {
    account.value = await getMerchantProfile();
    form.nickname = account.value.nickname;
    form.shopLocation = account.value.merchant.shopLocation;
  } catch (cause) {
    error.value = overseasError(cause);
  } finally { loading.value = false; }
}

async function save() {
  if (saving.value) return;
  if (!form.nickname) { ElMessage.warning(at('显示名称不能为空', 'Display name is required')); return; }
  saving.value = true;
  try {
    account.value = await saveMerchantProfile({ ...form });
    await loadMe();
    ElMessage.success(at('已保存', 'Saved'));
  } catch (cause) { ElMessage.error(overseasError(cause)); }
  finally { saving.value = false; }
}

function pickLogo() {
  if (!logoBusy.value) logoInput.value?.click();
}

async function onLogoPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || logoBusy.value) return;
  if (!LOGO_TYPES.includes(file.type)) {
    ElMessage.warning(at('只支持 JPG、PNG、WebP 图片', 'Only JPG, PNG or WebP images are supported'));
    return;
  }
  if (file.size > LOGO_MAX_BYTES) {
    ElMessage.warning(at('标志图片不能超过 2MB', 'The logo must be 2 MB or smaller'));
    return;
  }
  logoBusy.value = true;
  try {
    const next = await uploadMerchantLogo(file);
    if (account.value) account.value = { ...account.value, merchant: { ...account.value.merchant, logoUrl: next.merchant.logoUrl } };
    await loadMe();
    ElMessage.success(at('标志已更新', 'Logo updated'));
  } catch (cause) { ElMessage.error(overseasError(cause)); }
  finally { logoBusy.value = false; }
}

async function removeLogo() {
  if (logoBusy.value) return;
  try {
    await ElMessageBox.confirm(
      at('删除后左上角只显示名称。确定删除标志吗？', 'After removal only the name is shown in the top-left corner. Remove the logo?'),
      at('删除标志', 'Remove Logo'),
      { type: 'warning', confirmButtonText: at('删除', 'Remove'), cancelButtonText: at('取消', 'Cancel') },
    );
  } catch { return; }
  logoBusy.value = true;
  try {
    const next = await removeMerchantLogo();
    if (account.value) account.value = { ...account.value, merchant: { ...account.value.merchant, logoUrl: next.merchant.logoUrl } };
    await loadMe();
    ElMessage.success(at('标志已删除', 'Logo removed'));
  } catch (cause) { ElMessage.error(overseasError(cause)); }
  finally { logoBusy.value = false; }
}

onMounted(load);
</script>

<template>
  <section class="merchant-section" v-loading="loading">
    <h2 class="section-title">{{ at('店铺资料', 'Store Profile') }}</h2>
    <LoadError v-if="error" :message="error" :loading="loading" @retry="load" />
    <el-form v-else-if="account" class="profile-form" :model="form" label-position="top" @submit.prevent="save">
      <el-alert v-if="!approved" type="warning" show-icon :closable="false" class="status-alert"
        :title="account.status === 'rejected'
          ? at('账号审核未通过，暂不可修改资料', 'Your account was not approved, so the profile cannot be edited.')
          : at('账号审核中，通过后可修改店铺资料', 'Your account is under review. You can edit the profile once it is approved.')" />

      <el-form-item :label="at('店铺标志', 'Store Logo')">
        <div class="logo-row">
          <div class="logo-box" :class="{ empty: !logoSrc }">
            <img v-if="logoSrc" :src="logoSrc" :alt="at('店铺标志', 'Store logo')" />
            <span v-else>{{ at('未上传', 'None') }}</span>
          </div>
          <div class="logo-actions">
            <div>
              <el-button :loading="logoBusy" :disabled="!approved" @click="pickLogo">
                {{ logoSrc ? at('更换标志', 'Replace') : at('上传标志', 'Upload') }}
              </el-button>
              <el-button v-if="logoSrc" link type="danger" :disabled="logoBusy || !approved" @click="removeLogo">{{ at('删除', 'Remove') }}</el-button>
            </div>
            <span class="muted help">{{ at('显示在后台左上角。JPG、PNG、WebP，2MB 以内，建议正方形、透明背景。', 'Shown in the top-left corner. JPG, PNG or WebP, up to 2 MB; square with a transparent background works best.') }}</span>
          </div>
          <input ref="logoInput" hidden type="file" accept="image/jpeg,image/png,image/webp" :aria-label="at('选择店铺标志', 'Choose store logo')" @change="onLogoPicked" />
        </div>
      </el-form-item>

      <el-form-item :label="at('品牌名称', 'Brand Name')">
        <span class="profile-brand">{{ account.merchant.brandName }}</span>
        <span class="muted help">{{ at('品牌名称由平台维护，需要修改请联系我们。', 'The brand name is managed by the platform. Contact us to change it.') }}</span>
      </el-form-item>
      <el-form-item :label="at('显示名称', 'Display Name')">
        <el-input v-model.trim="form.nickname" :aria-label="at('显示名称', 'Display Name')" maxlength="30" show-word-limit :disabled="saving || !approved" />
        <span class="muted help">{{ at('显示在后台左上角和右上角的「欢迎！」后面。', 'Shown in the top-left corner and after "Hi," in the top-right corner.') }}</span>
      </el-form-item>
      <el-form-item :label="at('店铺位置', 'Store Location')">
        <el-input v-model.trim="form.shopLocation" :aria-label="at('店铺位置', 'Store Location')" maxlength="60" :disabled="saving || !approved" />
      </el-form-item>
      <el-button type="primary" native-type="submit" :loading="saving" :disabled="!approved">{{ at('保存资料', 'Save') }}</el-button>
    </el-form>
  </section>
</template>

<style scoped>
.profile-form { max-width: 480px; padding: 8px 0 24px; }
.status-alert { margin-bottom: 16px; }
.profile-brand { line-height: 24px; overflow-wrap: anywhere; }
.help { display: block; width: 100%; margin-top: 4px; font-size: 12px; line-height: 18px; }
.logo-row { display: flex; align-items: center; gap: 16px; }
.logo-box {
  width: 72px; height: 72px; flex: none; display: flex; align-items: center; justify-content: center;
  border: 1px solid var(--el-border-color); border-radius: 8px; overflow: hidden;
}
.logo-box img { width: 100%; height: 100%; object-fit: contain; }
.logo-box.empty { border-style: dashed; font-size: 12px; color: var(--el-text-color-secondary); }
.logo-actions { min-width: 0; }
</style>
