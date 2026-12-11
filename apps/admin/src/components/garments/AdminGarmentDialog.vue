<script setup>
// 总后台服饰新增 / 编辑：新增时替指定商家上传（服务端复用商家上传流程），编辑只改文字信息；提交前二次确认
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, reactive, ref, watch } from 'vue';
import { api } from '../../api.js';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  // null = 新增；否则为列表里的一行
  garment: { type: Object, default: null },
  merchants: { type: Array, default: () => [] },
  dicts: { type: Object, required: true },
});
const emit = defineEmits(['update:modelValue', 'saved']);

const open = computed({ get: () => props.modelValue, set: (v) => emit('update:modelValue', v) });
const editing = computed(() => props.garment !== null);
const PRICE = /^(0|[1-9]\d{0,5})(\.\d{1,2})?$/;
const ACCEPT = 'image/jpeg,image/png,image/webp';

const yuan = (fen) => (fen === null || fen === undefined ? '' : String(Number((fen / 100).toFixed(2))));
const blank = () => ({
  merchantId: null, title: '', gender: 'female', setType: '', categoryId: null, colorId: null, sceneIds: [],
  suitPrice: '', topPrice: '', bottomPrice: '', discountText: '', shopLocation: '',
});
const form = reactive(blank());
const image = ref(null);
const reference = ref(null);
const imageInput = ref(null);
const referenceInput = ref(null);
const saving = ref(false);

watch(open, (v) => {
  if (!v) return;
  const g = props.garment;
  Object.assign(form, blank(), g ? {
    title: g.title, gender: g.gender, setType: g.setType ?? '', categoryId: g.categoryId ?? null, colorId: g.colorId ?? null,
    sceneIds: [...(g.sceneIds ?? [])], suitPrice: yuan(g.suitPriceFen), topPrice: yuan(g.topPriceFen),
    bottomPrice: yuan(g.bottomPriceFen), discountText: g.discountText ?? '', shopLocation: g.shopLocation ?? '',
  } : {});
  image.value = null;
  reference.value = null;
  if (imageInput.value) imageInput.value.value = '';
  if (referenceInput.value) referenceInput.value.value = '';
});

const pick = (target) => (e) => { target.value = e.target.files?.[0] ?? null; };
// 商家列表接口的品牌名在 merchant.brandName 里
const labelOf = (m) => m?.merchant?.brandName || m?.brandName || m?.username || '';
const merchantName = (id) => labelOf(props.merchants.find((m) => m.id === id));

function problem() {
  if (!editing.value && !form.merchantId) return '请选择商家';
  if (!editing.value && !image.value) return '请选择服饰图片';
  if (!form.title.trim() || form.title.trim().length > 40) return '请填写服饰名称（40 字以内）';
  for (const [key, label] of [['suitPrice', '套装零售价'], ['topPrice', '上装零售价'], ['bottomPrice', '下装零售价']]) {
    const v = String(form[key] ?? '').trim();
    if (v && !PRICE.test(v)) return `${label}须为 0～999999.99 元，最多两位小数`;
  }
  if (form.sceneIds.length > 10) return '场景标签最多 10 个';
  return '';
}

function fields() {
  const s = (v) => (v === null || v === undefined ? '' : String(v).trim());
  return {
    title: form.title.trim(), gender: form.gender, setType: form.setType, categoryId: s(form.categoryId), colorId: s(form.colorId),
    sceneIds: form.sceneIds.join(','), discountText: s(form.discountText), shopLocation: s(form.shopLocation),
    suitPrice: s(form.suitPrice), topPrice: s(form.topPrice), bottomPrice: s(form.bottomPrice),
  };
}

async function submit() {
  const bad = problem();
  if (bad) { ElMessage.warning(bad); return; }
  const title = form.title.trim();
  const message = editing.value
    ? `保存对「${props.garment.brandName}」的「${title}」的修改？修改后设备上立即生效。`
    : `替「${merchantName(form.merchantId)}」上传「${title}」？会占用该商家的格位，按平台规则训练等待后自动上架。`;
  const ok = await ElMessageBox.confirm(message, editing.value ? '确认修改' : '确认新增', { type: 'info' }).catch(() => false);
  if (!ok) return;
  saving.value = true;
  try {
    if (editing.value) {
      const res = await api(`admin/garments/${props.garment.id}`, { method: 'PATCH', body: fields() });
      ElMessage.success(res?.changed?.length ? '已保存' : '没有改动');
    } else {
      const body = new FormData();
      body.append('merchantId', String(form.merchantId));
      for (const [k, v] of Object.entries(fields())) body.append(k, v);
      body.append('image', image.value);
      if (reference.value) body.append('tryonReference', reference.value);
      await api('admin/garments', { method: 'POST', body });
      ElMessage.success('已上传，进入训练等待');
    }
    open.value = false;
    emit('saved');
  } catch (e) {
    ElMessage.error(e.message || '保存失败');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <el-dialog v-model="open" :title="editing ? '编辑服饰' : '新增服饰'" width="560px" :close-on-click-modal="false" destroy-on-close>
    <el-form label-width="96px" @submit.prevent>
      <el-form-item v-if="editing" label="商家">
        <span>{{ garment.brandName }}</span>
      </el-form-item>
      <el-form-item v-else label="商家" required>
        <el-select v-model="form.merchantId" filterable placeholder="替哪个商家上传" aria-label="商家" class="wide">
          <el-option v-for="m in merchants" :key="m.id" :label="labelOf(m)" :value="m.id" />
        </el-select>
      </el-form-item>
      <template v-if="!editing">
        <el-form-item label="展示图" required>
          <input ref="imageInput" type="file" :accept="ACCEPT" aria-label="展示图" @change="pick(image)($event)" />
        </el-form-item>
        <el-form-item label="试穿识别图">
          <input ref="referenceInput" type="file" :accept="ACCEPT" aria-label="试穿识别图" @change="pick(reference)($event)" />
          <div class="tip">选填；不传则用展示图识别</div>
        </el-form-item>
      </template>
      <el-form-item label="名称" required>
        <el-input v-model.trim="form.title" maxlength="40" show-word-limit aria-label="服饰名称" />
      </el-form-item>
      <el-form-item label="性别" required>
        <el-radio-group v-model="form.gender">
          <el-radio v-for="(label, key) in dicts.genders" :key="key" :value="key">{{ label }}</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="类型">
        <el-radio-group v-model="form.setType">
          <el-radio value="">不指定</el-radio>
          <el-radio v-for="(label, key) in dicts.setTypes" :key="key" :value="key">{{ label }}</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="品类">
        <el-select v-model="form.categoryId" clearable placeholder="选填" aria-label="品类" class="wide">
          <el-option v-for="d in dicts.category" :key="d.id" :label="d.name" :value="d.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="主色">
        <el-select v-model="form.colorId" clearable placeholder="选填" aria-label="主色" class="wide">
          <el-option v-for="d in dicts.color" :key="d.id" :label="d.name" :value="d.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="场景标签">
        <el-select v-model="form.sceneIds" multiple clearable :multiple-limit="10" placeholder="选填，最多 10 个" aria-label="场景标签" class="wide">
          <el-option v-for="d in dicts.scene" :key="d.id" :label="d.name" :value="d.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="套装零售价">
        <el-input v-model="form.suitPrice" type="number" min="0" max="999999.99" step="0.01" placeholder="选填" aria-label="套装零售价（元）">
          <template #append>元</template>
        </el-input>
      </el-form-item>
      <el-form-item label="上装零售价">
        <el-input v-model="form.topPrice" type="number" min="0" max="999999.99" step="0.01" placeholder="选填" aria-label="上装零售价（元）">
          <template #append>元</template>
        </el-input>
      </el-form-item>
      <el-form-item label="下装零售价">
        <el-input v-model="form.bottomPrice" type="number" min="0" max="999999.99" step="0.01" placeholder="选填" aria-label="下装零售价（元）">
          <template #append>元</template>
        </el-input>
      </el-form-item>
      <el-form-item label="折扣说明">
        <el-input v-model.trim="form.discountText" maxlength="60" placeholder="选填" aria-label="折扣说明" />
      </el-form-item>
      <el-form-item label="店铺位置">
        <el-input v-model.trim="form.shopLocation" maxlength="60" placeholder="选填" aria-label="店铺位置" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="open = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submit">{{ editing ? '保存' : '上传' }}</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.wide {
  width: 100%;
}
.tip {
  width: 100%;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
</style>
