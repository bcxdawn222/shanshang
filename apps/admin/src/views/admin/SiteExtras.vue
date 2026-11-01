<template>
  <el-card v-loading="loading" shadow="never">
    <!-- 加载失败不渲染表单，防止把空值保存出去 -->
    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <template v-else>
    <el-form ref="formRef" :model="form" :rules="rules" label-width="110px" @submit.prevent="save">
      <el-row :gutter="24">
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item label="联系电话" prop="contactPhone">
            <el-input v-model.trim="form.contactPhone" maxlength="50" placeholder="商家在“联系我们”页看到" />
          </el-form-item>
        </el-col>
        <el-col :xs="24" :md="12" :lg="16">
          <el-form-item label="地址" prop="contactAddress">
            <el-input v-model.trim="form.contactAddress" maxlength="200" show-word-limit />
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item>
        <el-button type="primary" native-type="submit" :loading="saving">保存</el-button>
      </el-form-item>
    </el-form>

    <el-divider />

    <el-form label-width="110px">
      <el-row :gutter="24">
        <el-col v-for="q in QRS" :key="q.kind" :xs="24" :md="12">
          <el-form-item :label="q.label">
            <div class="qr-box">
              <el-image
                v-if="info[q.field]"
                :src="mediaUrl(info[q.field])"
                :preview-src-list="[mediaUrl(info[q.field])]"
                preview-teleported
                fit="contain"
                class="qr"
                :alt="q.label"
              />
              <div v-else class="muted">尚未上传</div>
              <div class="ops">
                <input
                  :ref="(el) => (inputs[q.kind] = el)"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  :aria-label="q.label"
                  hidden
                  @change="(e) => upload(q.kind, e)"
                />
                <el-button :loading="uploading === q.kind" @click="inputs[q.kind].click()">{{ info[q.field] ? '更换' : '上传' }}</el-button>
                <span class="muted">JPG / PNG / WebP，不超过 10MB；{{ q.tip }}</span>
              </div>
            </div>
          </el-form-item>
        </el-col>
      </el-row>
    </el-form>
    </template>
  </el-card>
</template>

<script setup>
import { ElMessage } from 'element-plus';
import { onMounted, reactive, ref } from 'vue';
import { api, apiUpload, mediaUrl } from '../../api.js';
import LoadError from '../../components/LoadError.vue';
import { useDirtyGuard } from '../../composables/useDirtyGuard.js';

const QRS = [
  { kind: 'wechat', field: 'wechatQrUrl', label: '微信二维码', tip: '显示在商家“联系我们”页' },
  { kind: 'tip', field: 'tipQrUrl', label: '打赏码', tip: '显示在商家“打赏作者”页，不接在线支付' },
];

const info = ref({ contactPhone: '', contactAddress: '', wechatQrUrl: '', tipQrUrl: '' });
const form = reactive({ contactPhone: '', contactAddress: '' });
const loading = ref(false);
const saving = ref(false);
const uploading = ref('');
const inputs = {};
const formRef = ref();
// 与服务端 admin/site-extras 的 schema 一致：电话 50 字、地址 200 字以内，均可留空
const rules = {
  contactPhone: [{ max: 50, message: '联系电话最多 50 字', trigger: 'blur' }],
  contactAddress: [{ max: 200, message: '地址最多 200 字', trigger: 'blur' }],
};

const { markClean } = useDirtyGuard(() => form);

function apply(data) {
  info.value = data;
  form.contactPhone = data.contactPhone;
  form.contactAddress = data.contactAddress;
}

// 最近一次加载失败的原因；非空时显示 LoadError 代替表单
const loadError = ref('');

async function load() {
  loading.value = true;
  try {
    apply(await api('admin/site-extras'));
    markClean();
    loadError.value = '';
  } catch (e) {
    loadError.value = e.message || '加载失败';
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function save() {
  if (!(await formRef.value.validate().catch(() => false))) return;
  saving.value = true;
  try {
    apply(await api('admin/site-extras', { method: 'PUT', body: { ...form } }));
    markClean();
    ElMessage.success('已保存');
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}

async function upload(kind, e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) return ElMessage.warning('图片不能超过 10MB');
  const body = new FormData();
  body.append('image', file);
  uploading.value = kind;
  try {
    apply(await apiUpload(`admin/site-extras/qr?kind=${kind}`, body));
    ElMessage.success('已上传');
  } catch (err) {
    ElMessage.error(err.message);
  } finally {
    uploading.value = '';
  }
}
</script>

<style scoped>
.qr {
  width: 160px;
  height: 160px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}
/* 表单内容区行高随控件变成 42px，二维码区域的说明文字单独收回 20px */
.qr-box {
  line-height: 20px;
}
.ops {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}
</style>
