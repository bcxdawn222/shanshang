<template>
  <el-card shadow="never">
    <!-- 首次加载用骨架占位；加载失败不渲染表单，防止把空值保存出去 -->
    <el-skeleton v-if="loading && !loaded" animated :rows="4" />
    <LoadError v-else-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <el-form v-else ref="formRef" :model="form" :rules="rules" label-width="100px" @submit.prevent="save">
      <el-row :gutter="24">
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item label="平台名称" prop="platformName">
            <el-input v-model.trim="form.platformName" maxlength="20" />
          </el-form-item>
        </el-col>
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item label="Logo 地址" prop="logoUrl">
            <div class="url-row">
              <el-input v-model.trim="form.logoUrl" placeholder="http(s) 地址或站内路径" />
              <input ref="logoInput" type="file" accept="image/jpeg,image/png,image/webp" aria-label="上传 Logo 图片" hidden @change="(e) => upload('logo', e)" />
              <el-button :loading="uploading === 'logo'" :disabled="!!uploading" @click="logoInput.click()">上传图片</el-button>
            </div>
            <div class="muted field-help">留空用默认占位；上传图片后立即生效</div>
          </el-form-item>
        </el-col>
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item label="登录页背景" prop="loginBgUrl">
            <div class="url-row">
              <el-input v-model.trim="form.loginBgUrl" placeholder="http(s) 地址或站内路径" />
              <input ref="bgInput" type="file" accept="image/jpeg,image/png,image/webp" aria-label="上传登录页背景图片" hidden @change="(e) => upload('loginBg', e)" />
              <el-button :loading="uploading === 'loginBg'" :disabled="!!uploading" @click="bgInput.click()">上传图片</el-button>
            </div>
            <div class="muted field-help">留空用渐变占位；上传图片后立即生效</div>
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item>
        <el-button type="primary" native-type="submit" :loading="saving" :disabled="!loaded || !!loadError">保存</el-button>
        <span class="muted" style="margin-left: 12px">商家端只读，不能修改</span>
      </el-form-item>
    </el-form>
  </el-card>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { onMounted, reactive, ref } from 'vue';
import { api, apiUpload } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import { useDirtyGuard } from '../../composables/useDirtyGuard.js';
import { store } from '../../store.js';

const formRef = ref();
const form = reactive({ platformName: '', logoUrl: '', loginBgUrl: '' });
const saving = ref(false);
// 上传中的图片类型（logo / loginBg），空串表示空闲
const uploading = ref('');
const logoInput = ref();
const bgInput = ref();
// 与服务端一致：另允许上传后得到的 media/site/xxx 路径
const URL_RE = /^(|https?:\/\/\S+|\/\S*|media\/[A-Za-z0-9/._-]+)$/;
const urlRule = { pattern: URL_RE, message: '需为 http(s) 地址或以 / 开头的站内路径', trigger: 'blur' };
// 与服务端 admin/settings 的 schema 一致：平台名称 1~20 字
const rules = {
  platformName: [
    { required: true, whitespace: true, message: '平台名称不能为空', trigger: 'blur' },
    { max: 20, message: '平台名称最多 20 字', trigger: 'blur' },
  ],
  logoUrl: [urlRule],
  loginBgUrl: [urlRule],
};

const { markClean } = useDirtyGuard(() => form);

// loading：请求进行中；loaded：至少成功加载过一次；loadError：最近一次加载失败原因
const loading = ref(true);
const loaded = ref(false);
const loadError = ref('');

async function load() {
  loading.value = true;
  try {
    Object.assign(form, await api('admin/settings'));
    markClean();
    loaded.value = true;
    loadError.value = '';
  } catch (e) {
    loadError.value = e.message || '加载失败';
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function save() {
  // 未成功加载时不允许保存，避免用空值覆盖线上设置
  if (!loaded.value || loadError.value) return;
  if (!(await formRef.value.validate().catch(() => false))) return;
  saving.value = true;
  try {
    Object.assign(store.settings, await api('admin/settings', { method: 'PUT', body: { ...form } }));
    markClean();
    ElMessage.success('已保存');
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}

const UPLOAD_FIELD = { logo: 'logoUrl', loginBg: 'loginBgUrl' };

// 上传即生效（服务端直接写入设置），只回填对应字段，其他未保存的修改保留
async function upload(kind, e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return ElMessage.warning('只支持 JPG、PNG、WebP 图片');
  if (file.size > 10 * 1024 * 1024) return ElMessage.warning('图片不能超过 10MB');
  const body = new FormData();
  body.append('image', file);
  uploading.value = kind;
  try {
    const data = await apiUpload(`admin/settings/image?kind=${kind}`, body);
    const field = UPLOAD_FIELD[kind];
    store.settings[field] = data[field];
    // 其他字段若无未保存修改，就整体视为已保存；否则只回填本字段，保留脏状态
    const others = ['platformName', 'logoUrl', 'loginBgUrl'].filter((k) => k !== field);
    const untouched = others.every((k) => form[k] === data[k]);
    form[field] = data[field];
    if (untouched) markClean();
    ElMessage.success('已上传');
  } catch (err) {
    ElMessage.error(err.message);
  } finally {
    uploading.value = '';
  }
}
</script>

<style scoped>
.url-row {
  display: flex;
  gap: 8px;
  width: 100%;
}
/* 输入框下方的说明文字，独占一行 */
.field-help {
  width: 100%;
  margin-top: 4px;
}
</style>
