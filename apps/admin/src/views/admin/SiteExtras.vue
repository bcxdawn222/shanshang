<template>
  <el-card v-loading="loading" shadow="never">
    <!-- 加载失败不渲染表单，防止把空值保存出去 -->
    <LoadError v-if="loadError" :message="loadError" :loading="loading" @retry="load" />
    <template v-else>
    <p class="site-extras-tip muted">
      {{ at('以下信息会同步展示在商家后台与共创款设备前台「联系我们」页，修改保存后设备下次同步即可生效。', 'These fields sync to both the Merchant Portal and co-creation kiosk Contact Us page.') }}
    </p>
    <el-form ref="formRef" :model="form" :rules="rules" label-width="120px" @submit.prevent="save">
      <el-row :gutter="24">
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item :label="at('公司名称', 'Company Name')" prop="companyName">
            <el-input v-model.trim="form.companyName" maxlength="100" :placeholder="at('留空则显示平台名称', 'Leave blank to use platform name')" />
          </el-form-item>
        </el-col>
        <el-col :xs="24" :md="12" :lg="8">
          <el-form-item :label="at('联系电话', 'Phone')" prop="contactPhone">
            <el-input v-model.trim="form.contactPhone" maxlength="50" :placeholder="at('展示在设备前台与商家「联系我们」页', 'Shown on kiosk & merchant Contact Us')" />
          </el-form-item>
        </el-col>
        <el-col :xs="24" :md="24" :lg="8">
          <el-form-item :label="at('公司地址', 'Address')" prop="contactAddress">
            <el-input v-model.trim="form.contactAddress" maxlength="200" show-word-limit />
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item :label="at('公司简介', 'Company Profile')" prop="companyIntro">
        <el-input
          v-model="form.companyIntro"
          type="textarea"
          :rows="4"
          maxlength="1000"
          show-word-limit
          :placeholder="at('填写主营业务与定制能力简介，显示在设备「联系我们」页', 'Describe your core products and deployment capabilities')"
        />
      </el-form-item>
      <el-form-item :label="at('诚招代理说明', 'Partner / Agency')" prop="agencyText">
        <el-input
          v-model="form.agencyText"
          type="textarea"
          :rows="3"
          maxlength="1000"
          show-word-limit
          :placeholder="at('填写招商加盟与渠道代理合作说明，显示在设备「联系我们」页', 'Describe partnership & regional distributor opportunities')"
        />
      </el-form-item>
      <el-form-item>
        <el-button type="primary" native-type="submit" :loading="saving">{{ at('保存', 'Save') }}</el-button>
      </el-form-item>
    </el-form>

    <el-divider />

    <el-form label-width="120px">
      <el-row :gutter="24">
        <el-col v-for="q in QRS" :key="q.kind" :xs="24" :md="12">
          <el-form-item :label="at(q.label, q.enLabel)">
            <div class="qr-box">
              <el-image
                v-if="info[q.field]"
                :src="mediaUrl(info[q.field])"
                :preview-src-list="[mediaUrl(info[q.field])]"
                preview-teleported
                fit="contain"
                class="qr"
                :alt="at(q.label, q.enLabel)"
              />
              <div v-else class="muted">{{ at(q.emptyTip, q.enEmptyTip) }}</div>
              <div class="ops">
                <input
                  :ref="(el) => (inputs[q.kind] = el)"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  :aria-label="at(q.label, q.enLabel)"
                  hidden
                  @change="(e) => upload(q.kind, e)"
                />
                <el-button :loading="uploading === q.kind" @click="inputs[q.kind].click()">{{ info[q.field] ? at('更换', 'Replace') : at('上传', 'Upload') }}</el-button>
                <span class="muted">JPG / PNG / WebP ≤ 10MB · {{ at(q.tip, q.enTip) }}</span>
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
import { at } from '../../i18n.ts';

const QRS = [
  {
    kind: 'wechat',
    field: 'wechatQrUrl',
    label: '微信二维码',
    enLabel: 'WeChat QR',
    tip: '显示在商家与设备前台「联系我们」页，未上传时设备使用内置默认二维码',
    enTip: 'Shown on merchant & kiosk Contact Us; kiosk uses built-in QR if unset',
    emptyTip: '尚未上传自定义二维码（设备端使用内置默认二维码）',
    enEmptyTip: 'No custom QR uploaded (kiosk uses built-in QR)',
  },
  {
    kind: 'tip',
    field: 'tipQrUrl',
    label: '打赏码',
    enLabel: 'Tip QR',
    tip: '显示在商家「打赏作者」页，不接在线支付',
    enTip: 'Shown on merchant Tip page',
    emptyTip: '尚未上传',
    enEmptyTip: 'Not uploaded',
  },
];

const info = ref({
  companyName: '',
  contactPhone: '',
  contactAddress: '',
  companyIntro: '',
  agencyText: '',
  wechatQrUrl: '',
  tipQrUrl: '',
});
const form = reactive({
  companyName: '',
  contactPhone: '',
  contactAddress: '',
  companyIntro: '',
  agencyText: '',
});
const loading = ref(false);
const saving = ref(false);
const uploading = ref('');
const inputs = {};
const formRef = ref();
const rules = {
  companyName: [{ max: 100, message: '公司名称最多 100 字', trigger: 'blur' }],
  contactPhone: [{ max: 50, message: '联系电话最多 50 字', trigger: 'blur' }],
  contactAddress: [{ max: 200, message: '地址最多 200 字', trigger: 'blur' }],
  companyIntro: [{ max: 1000, message: '公司简介最多 1000 字', trigger: 'blur' }],
  agencyText: [{ max: 1000, message: '诚招代理说明最多 1000 字', trigger: 'blur' }],
};

const { markClean } = useDirtyGuard(() => form);

function apply(data) {
  info.value = data;
  form.companyName = data.companyName ?? '';
  form.contactPhone = data.contactPhone ?? '';
  form.contactAddress = data.contactAddress ?? '';
  form.companyIntro = data.companyIntro ?? '';
  form.agencyText = data.agencyText ?? '';
}

const loadError = ref('');

async function load() {
  loading.value = true;
  try {
    apply(await api('admin/site-extras'));
    markClean();
    loadError.value = '';
  } catch (e) {
    loadError.value = e.message || at('加载失败', 'Load failed');
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function save() {
  if (saving.value) return;
  saving.value = true;
  try {
    if (!(await formRef.value.validate().catch(() => false))) return;
    apply(await api('admin/site-extras', { method: 'PUT', body: { ...form } }));
    markClean();
    ElMessage.success(at('已保存', 'Saved'));
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}

async function upload(kind, e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file || uploading.value) return;
  if (file.size > 10 * 1024 * 1024) return ElMessage.warning(at('图片不能超过 10MB', 'Image must be 10MB or smaller'));
  const body = new FormData();
  body.append('image', file);
  uploading.value = kind;
  try {
    const data = await apiUpload(`admin/site-extras/qr?kind=${kind}`, body);
    const qr = QRS.find((q) => q.kind === kind);
    if (qr) info.value = { ...info.value, [qr.field]: data[qr.field] };
    ElMessage.success(at('已上传', 'Uploaded'));
  } catch (err) {
    ElMessage.error(err.message);
  } finally {
    uploading.value = '';
  }
}
</script>

<style scoped>
.site-extras-tip {
  margin: 0 0 18px;
  font-size: 13px;
}
.qr {
  width: 160px;
  height: 160px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}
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
