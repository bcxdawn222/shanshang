<template>
  <section class="sizing-manager">
    <el-tabs v-if="mode === 'admin'" v-model="activeTab" class="sizing-tabs">
      <el-tab-pane :label="at('品牌尺码表', 'Brand Size Charts')" name="charts" />
      <el-tab-pane :label="at('品类权重与成衣松量规则', 'Category Weights & Garment Ease')" name="rules" />
    </el-tabs>

    <template v-if="activeTab === 'charts'">
      <div class="page-head">
        <span>
          {{
            mode === 'merchant'
              ? at(
                `${merchantBrand || '本品牌'}尺码表（支持净体与成衣平铺，支持公/英制录入并自动换算）`,
                `${merchantBrand || 'Brand'} Size Charts (Body & Garment Flat · Metric/Imperial supported)`,
              )
              : at(
                '品牌尺码表（支持净体与成衣平铺，支持 US/EU/UK/INTL/CN 尺码体系与公英制录入）',
                'Brand Size Charts (Body & Garment Flat · US/EU/UK/INTL/CN · Metric/Imperial)',
              )
          }}
        </span>
        <div>
          <el-button :icon="Refresh" @click="load">{{ at('刷新', 'Refresh') }}</el-button>
          <el-button type="primary" :icon="Plus" @click="edit()">{{ at('新增尺码表', 'New Size Chart') }}</el-button>
        </div>
      </div>

      <el-alert v-if="error" :title="error" type="error" :closable="false" class="mb-12" />

      <el-table :data="items" v-loading="loading" stripe border>
        <el-table-column prop="brand" :label="at('品牌', 'Brand')" min-width="130">
          <template #default="{ row }">
            <span>{{ row.brand }}</span>
            <el-tag v-if="row.readOnly" disable-transitions size="small" type="info" class="ml-6">{{ at('平台公用', 'Platform') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="at('品类', 'Category')" min-width="100">
          <template #default="{ row }">{{ categoryName(row.categoryId) }}</template>
        </el-table-column>
        <el-table-column :label="at('尺码体系', 'System')" width="96" align="center">
          <template #default="{ row }">
            <el-tag disable-transitions size="small" effect="plain">{{ row.sizeSystem || 'INTL' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="at('口径 / 版型', 'Type / Fit')" min-width="160">
          <template #default="{ row }">
            <el-tag disable-transitions size="small" :type="row.measurementKind === 'garment' ? 'warning' : 'success'">
              {{ row.measurementKind === 'garment' ? at('成衣平铺', 'Garment Flat') : at('身体净体', 'Body') }}
            </el-tag>
            <span class="ml-6">{{ genderText(row.gender) }} · {{ fitText(row.fit) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="at('人群', 'Audience')" width="100">
          <template #default="{ row }">{{ row.audience === 'child' ? at('儿童', 'Kids') : at('成人', 'Adult') }}</template>
        </el-table-column>
        <el-table-column :label="at('尺码', 'Sizes')" min-width="150">
          <template #default="{ row }">{{ row.rows.map((r: SizeRow) => r.label).join(' / ') }}</template>
        </el-table-column>
        <el-table-column :label="at('状态', 'Status')" width="86">
          <template #default="{ row }">
            <el-tag disable-transitions size="small" :type="row.enabled ? 'success' : 'info'">{{ row.enabled ? at('启用', 'Active') : at('停用', 'Off') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="at('操作', 'Action')" width="90">
          <template #default="{ row }">
            <el-button v-if="!row.readOnly" link type="primary" :icon="Edit" @click="edit(row)">{{ at('编辑', 'Edit') }}</el-button>
            <span v-else class="muted">{{ at('只读', 'Read-only') }}</span>
          </template>
        </el-table-column>
        <template #empty><el-empty :description="at('暂无品牌尺码表', 'No size charts yet')" /></template>
      </el-table>

      <el-pagination v-model:current-page="page" :page-size="20" :total="total" layout="prev, pager, next, total" class="mt-12" @current-change="load" />

      <el-divider content-position="left">{{ at('关联服饰到尺码表', 'Link Garment to Size Chart') }}</el-divider>
      <div class="size-link">
        <el-select v-model="garmentId" filterable :placeholder="at('选择服饰', 'Select garment')" :aria-label="at('关联服饰', 'Select garment to link')">
          <el-option v-for="g in garments" :key="g.id" :value="g.id" :label="`${g.brandName ? `${g.brandName} · ` : ''}${g.title}`" />
        </el-select>
        <el-select v-model="chartId" clearable :placeholder="at('选择已启用的尺码表', 'Select active size chart')" :aria-label="at('关联尺码表', 'Select size chart')">
          <el-option
            v-for="c in items.filter(c => c.enabled)"
            :key="c.id"
            :value="c.id"
            :label="`${c.brand} · ${categoryName(c.categoryId)} · ${c.sizeSystem || 'INTL'} · ${c.measurementKind === 'garment' ? at('成衣', 'Garment') : at('净体', 'Body')} · #${c.id}`"
          />
        </el-select>
        <el-button type="primary" :icon="Link" :disabled="!garmentId || !chartId || linking" :loading="linking" @click="link">{{ at('关联尺码表', 'Link Chart') }}</el-button>
        <el-button type="warning" plain :disabled="!garmentId || linking" :loading="linking" @click="unlink">{{ at('解除关联', 'Unlink') }}</el-button>
      </div>
    </template>

    <template v-else-if="mode === 'admin' && activeTab === 'rules'">
      <div class="page-head">
        <span>{{ at('按品类配置主次维度权重与成衣平铺版型松量（cm），用于前端软打分匹配引擎。', 'Configure dimension weights and regular-fit garment ease (cm) per category for soft-scoring matching.') }}</span>
        <el-button :icon="Refresh" :loading="rulesLoading" @click="loadRules">{{ at('刷新规则', 'Refresh Rules') }}</el-button>
      </div>
      <el-table :data="categoryRules" v-loading="rulesLoading" border stripe class="table-fit" style="--table-fit-max: 900px">
        <el-table-column :label="at('品类', 'Category')" width="120">
          <template #default="{ row }">{{ trCategoryName(row.categoryName) }}</template>
        </el-table-column>
        <el-table-column :label="at('品类大类', 'Group')" width="140">
          <template #default="{ row }">
            <el-select v-model="row.garmentGroup" size="small">
              <el-option :label="at('上衣 (top)', 'Top (top)')" value="top" />
              <el-option :label="at('外套 (outer)', 'Outerwear (outer)')" value="outer" />
              <el-option :label="at('下装 (bottom)', 'Bottom (bottom)')" value="bottom" />
              <el-option :label="at('连衣裙 (dress)', 'Dress (dress)')" value="dress" />
            </el-select>
          </template>
        </el-table-column>
        <el-table-column :label="at('常规松量（胸 / 腰 / 臀 / 肩 cm）', 'Regular Ease (Chest / Waist / Hip / Shoulder cm)')" min-width="340">
          <template #default="{ row }">
            <div class="rule-ease-row">
              <label>{{ at('胸', 'Chest') }} <el-input-number v-model="row.ease.regular.chest" :controls="false" :min="0" :max="40" size="small" /></label>
              <label>{{ at('腰', 'Waist') }} <el-input-number v-model="row.ease.regular.waist" :controls="false" :min="0" :max="40" size="small" /></label>
              <label>{{ at('臀', 'Hip') }} <el-input-number v-model="row.ease.regular.hip" :controls="false" :min="0" :max="40" size="small" /></label>
              <label>{{ at('肩', 'Shoulder') }} <el-input-number v-model="row.ease.regular.shoulder" :controls="false" :min="0" :max="20" size="small" /></label>
            </div>
          </template>
        </el-table-column>
        <el-table-column :label="at('操作', 'Action')" width="100">
          <template #default="{ row }">
            <el-button type="primary" link :loading="savingRuleId === row.categoryId" @click="saveRule(row)">{{ at('保存', 'Save') }}</el-button>
          </template>
        </el-table-column>
      </el-table>
    </template>

    <el-dialog
      v-model="open"
      append-to-body
      :title="form.id ? at('编辑品牌尺码表', 'Edit Brand Size Chart') : at('新增品牌尺码表', 'New Brand Size Chart')"
      width="min(1140px, 96vw)"
      :close-on-click-modal="false"
      :close-on-press-escape="!saving"
      :show-close="!saving"
    >
      <el-form label-position="top">
        <div class="size-form-head">
          <el-form-item :label="mode === 'merchant' ? at('品牌（固定为本店品牌）', 'Brand (Fixed to Your Store)') : at('品牌（与商家品牌完全一致）', 'Brand (Exact Merchant Brand)')">
            <el-input v-model.trim="form.brand" maxlength="80" :disabled="mode === 'merchant'" />
          </el-form-item>
          <el-form-item :label="at('品类', 'Category')">
            <el-select v-model="form.categoryId">
              <el-option v-for="c in categories" :key="c.id" :label="trCategoryName(c.name)" :value="c.id" />
            </el-select>
          </el-form-item>
          <el-form-item :label="at('尺码体系', 'Size System')">
            <el-select v-model="form.sizeSystem">
              <el-option label="INTL (XS/S/M/L)" value="INTL" />
              <el-option :label="at('CN 中国码', 'CN (China)')" value="CN" />
              <el-option :label="at('US 美码', 'US (United States)')" value="US" />
              <el-option :label="at('EU 欧码', 'EU (Europe)')" value="EU" />
              <el-option :label="at('UK 英码', 'UK (United Kingdom)')" value="UK" />
            </el-select>
          </el-form-item>
          <el-form-item :label="at('适用人群', 'Audience')">
            <el-select v-model="form.audience">
              <el-option :label="at('成人', 'Adult')" value="adult" />
              <el-option :label="at('儿童（仅手选身高）', 'Kids (Height Lookup Only)')" value="child" />
            </el-select>
          </el-form-item>
          <el-form-item :label="at('适用性别', 'Gender')">
            <el-select v-model="form.gender">
              <el-option :label="at('女装', 'Women')" value="female" />
              <el-option :label="at('男装', 'Men')" value="male" />
              <el-option :label="at('男女通用', 'Unisex')" value="unisex" />
            </el-select>
          </el-form-item>
          <el-form-item :label="at('尺寸口径', 'Measurement Type')">
            <el-select v-model="form.measurementKind">
              <el-option :label="at('身体净体尺码', 'Body Measurements')" value="body" />
              <el-option :label="at('成衣平铺尺码（自动减松量）', 'Garment Flat (Auto Ease Deduct)')" value="garment" />
            </el-select>
          </el-form-item>
          <el-form-item :label="at('版型', 'Garment Fit')">
            <el-select v-model="form.fit">
              <el-option :label="at('修身', 'Slim')" value="slim" />
              <el-option :label="at('常规', 'Regular')" value="regular" />
              <el-option :label="at('宽松', 'Relaxed')" value="loose" />
              <el-option :label="at('大廓形', 'Oversized')" value="oversize" />
            </el-select>
          </el-form-item>
          <el-form-item :label="at('启用', 'Enabled')"><el-switch v-model="form.enabled" /></el-form-item>
        </div>

        <div class="editor-unit-bar">
          <span>{{ at('录入与预览单位：', 'Input & Preview Units:') }}</span>
          <el-radio-group :model-value="editorUnit" size="small" @change="(u: string | number | boolean | undefined) => switchEditorUnit(u === 'imperial' ? 'imperial' : 'metric')">
            <el-radio-button value="metric">{{ at('公制 (cm / kg)', 'Metric (cm / kg)') }}</el-radio-button>
            <el-radio-button value="imperial">{{ at('英制 (in / lbs)', 'Imperial (in / lbs)') }}</el-radio-button>
          </el-radio-group>
          <span class="muted">{{ at('底层统一按厘米与公斤存储，设备端自动随中英文与公英制换算。', 'Saved canonically in cm/kg and auto-converted for kiosk metric/imperial display.') }}</span>
        </div>

        <el-form-item :label="at('尺码表来源说明（如官方吊牌/门店实测）', 'Source Note (e.g. Official Tag / Store Spec)')">
          <el-input v-model.trim="form.sourceNote" maxlength="500" />
        </el-form-item>

        <el-table :data="form.rows" class="size-editor" border>
          <el-table-column :label="at('尺码', 'Size')" min-width="95" fixed="left">
            <template #default="{ row }"><el-input v-model="row.label" maxlength="20" :placeholder="at('如 M / 170', 'e.g. M / 6 / 38')" /></template>
          </el-table-column>
          <el-table-column v-for="dim in visibleDims" :key="dim.key" :label="`${dim.label} (${at('最小 / 最大', 'Min / Max')})`" min-width="180">
            <template #default="{ row }">
              <el-checkbox
                :model-value="Boolean(row.dims[dim.key])"
                :aria-label="`${at('填写', 'Enable ')}${dim.label}`"
                @change="(v: boolean | string | number) => toggleDim(row, dim.key, Boolean(v))"
              />
              <div v-if="row.dims[dim.key]" class="size-bound">
                <el-input-number v-model="row.dims[dim.key]!.min" :controls="false" :min="1" :max="500" :precision="editorUnit === 'imperial' ? 1 : 1" :aria-label="`${dim.label} Min`" />
                <el-input-number v-model="row.dims[dim.key]!.max" :controls="false" :min="1" :max="500" :precision="editorUnit === 'imperial' ? 1 : 1" :aria-label="`${dim.label} Max`" />
              </div>
            </template>
          </el-table-column>
          <el-table-column width="58" fixed="right">
            <template #default="{ $index }">
              <el-button :icon="Delete" circle :aria-label="at('删除尺码行', 'Delete size row')" @click="form.rows.splice($index, 1)" />
            </template>
          </el-table-column>
        </el-table>
        <el-button :icon="Plus" class="mt-10" @click="addRow">{{ at('添加尺码', 'Add Size Row') }}</el-button>
        <el-alert v-if="dialogError" :title="dialogError" type="error" :closable="false" class="mt-10" />
      </el-form>
      <template #footer>
        <el-button @click="open = false" :disabled="saving">{{ at('取消', 'Cancel') }}</el-button>
        <el-button type="primary" :icon="Check" :loading="saving" @click="save">{{ at('保存', 'Save') }}</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { Check, Delete, Edit, Link, Plus, Refresh } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../../api.js';
import { categoryList, chartList, loadCategoryRules, saveCategoryRule } from '../../consumerApi.ts';
import { adminLocale, at, trCategoryName } from '../../i18n.ts';
import {
  isRecord,
  type Bounds,
  type CategoryRule,
  type ChartGender,
  type GarmentFit,
  type MeasurementKind,
  type SizeChart,
  type SizeDimKey,
  type SizeDimMap,
  type SizeRow,
  type SizeSystem,
  type UnitSystem,
} from '../../../../../packages/shared/src/consumer.ts';
import { dimToCanonical, dimToDisplay, dimUnitSuffix } from '../../../../../packages/shared/src/units.ts';
import { remember } from '../../composables/useRemember';

const props = defineProps<{ mode: 'admin' | 'merchant' }>();

interface EditableRow {
  label: string;
  dims: SizeDimMap;
}

const GENDER_ZH: Record<ChartGender, string> = { female: '女装', male: '男装', unisex: '通用' };
const GENDER_EN: Record<ChartGender, string> = { female: 'Women', male: 'Men', unisex: 'Unisex' };
const FIT_ZH: Record<GarmentFit, string> = { slim: '修身', regular: '常规', loose: '宽松', oversize: '大廓形' };
const FIT_EN: Record<GarmentFit, string> = { slim: 'Slim', regular: 'Regular', loose: 'Relaxed', oversize: 'Oversized' };
const genderText = (g?: ChartGender) => (adminLocale.value === 'en' ? GENDER_EN[g ?? 'unisex'] : GENDER_ZH[g ?? 'unisex']) ?? at('通用', 'Unisex');
const fitText = (f?: GarmentFit) => (adminLocale.value === 'en' ? FIT_EN[f ?? 'regular'] : FIT_ZH[f ?? 'regular']) ?? at('常规', 'Regular');

const DIM_NAME_ZH: Record<SizeDimKey, string> = {
  height: '身高',
  weight: '体重',
  chest: '胸围',
  waist: '腰围',
  hip: '臀围',
  shoulder: '肩宽',
  sleeve: '袖长',
  garment_length: '衣长',
  inseam: '内长',
  outseam: '裤长',
};
const DIM_NAME_EN: Record<SizeDimKey, string> = {
  height: 'Height',
  weight: 'Weight',
  chest: 'Chest',
  waist: 'Waist',
  hip: 'Hip',
  shoulder: 'Shoulder',
  sleeve: 'Sleeve',
  garment_length: 'Length',
  inseam: 'Inseam',
  outseam: 'Outseam',
};

const activeTab = remember('sizing.tab', ref<'charts' | 'rules'>('charts'), ['charts', 'rules']);
const items = ref<SizeChart[]>([]);
const total = ref(0);
const page = ref(1);
const merchantBrand = ref('');
const loading = ref(false);
const saving = ref(false);
const linking = ref(false);
const open = ref(false);
const error = ref('');
const dialogError = ref('');
const categories = ref<{ id: number; name: string }[]>([]);
const garments = ref<{ id: number; title: string; brandName: string }[]>([]);
const garmentId = ref<number>();
const chartId = ref<number>();
const categoryRules = ref<CategoryRule[]>([]);
const rulesLoading = ref(false);
const savingRuleId = ref<number | null>(null);
const editorUnit = ref<UnitSystem>('metric');

const form = reactive<{
  id: number;
  brand: string;
  categoryId: number | undefined;
  audience: 'adult' | 'child';
  gender: ChartGender;
  fit: GarmentFit;
  sizeSystem: SizeSystem;
  measurementKind: MeasurementKind;
  sourceNote: string;
  enabled: boolean;
  rows: EditableRow[];
}>({
  id: 0,
  brand: '',
  categoryId: undefined,
  audience: 'adult',
  gender: 'unisex',
  fit: 'regular',
  sizeSystem: 'INTL',
  measurementKind: 'body',
  sourceNote: '',
  enabled: true,
  rows: [],
});

const rawCategoryName = (id: number) => categories.value.find(c => c.id === id)?.name || `#${id}`;
const categoryName = (id: number) => trCategoryName(rawCategoryName(id));

const visibleDims = computed(() => {
  const names = adminLocale.value === 'en' ? DIM_NAME_EN : DIM_NAME_ZH;
  const formatLabel = (key: SizeDimKey) => `${names[key]} ${dimUnitSuffix(key, editorUnit.value)}`;
  if (form.audience === 'child') {
    return (['height', 'weight'] as SizeDimKey[]).map(key => ({ key, label: formatLabel(key) }));
  }
  const catName = form.categoryId ? rawCategoryName(form.categoryId) : '';
  const keys: SizeDimKey[] = ['裤装', '半身裙'].includes(catName)
    ? ['height', 'waist', 'hip', 'outseam', 'inseam', 'weight']
    : ['连衣裙'].includes(catName)
      ? ['height', 'chest', 'waist', 'hip', 'shoulder', 'garment_length', 'weight']
      : ['height', 'chest', 'waist', 'shoulder', 'garment_length', 'sleeve', 'weight'];
  return keys.map(key => ({ key, label: formatLabel(key) }));
});

const msg = (e: unknown) => (e instanceof Error ? e.message : at('操作失败', 'Operation failed'));
let loadSeq = 0;

function convertRowDims(dims: SizeDimMap, fromUnit: UnitSystem, toUnit: UnitSystem): SizeDimMap {
  if (fromUnit === toUnit) return dims;
  const next: SizeDimMap = {};
  for (const [k, b] of Object.entries(dims) as [SizeDimKey, Bounds | undefined][]) {
    if (!b) continue;
    const minCanon = dimToCanonical(k, b.min, fromUnit);
    const maxCanon = dimToCanonical(k, b.max, fromUnit);
    next[k] = {
      min: dimToDisplay(k, minCanon, toUnit),
      max: dimToDisplay(k, maxCanon, toUnit),
    };
  }
  return next;
}

function switchEditorUnit(nextUnit: UnitSystem) {
  if (nextUnit === editorUnit.value) return;
  const prev = editorUnit.value;
  for (const row of form.rows) {
    row.dims = convertRowDims(row.dims, prev, nextUnit);
  }
  editorUnit.value = nextUnit;
}

async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  error.value = '';
  try {
    const r = await chartList(props.mode, page.value);
    if (seq !== loadSeq) return;
    items.value = r.items;
    total.value = r.total;
    if (r.brandName) merchantBrand.value = r.brandName;
  } catch (e) {
    if (seq === loadSeq) error.value = msg(e);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function loadRules() {
  if (props.mode !== 'admin') return;
  rulesLoading.value = true;
  try {
    categoryRules.value = await loadCategoryRules();
  } catch (e) {
    ElMessage.error(msg(e));
  } finally {
    rulesLoading.value = false;
  }
}

async function saveRule(rule: CategoryRule) {
  savingRuleId.value = rule.categoryId;
  try {
    await saveCategoryRule(rule.categoryId, {
      garmentGroup: rule.garmentGroup,
      weights: rule.weights,
      ease: rule.ease,
    });
    ElMessage.success(at(`已保存「${rule.categoryName || rule.categoryId}」规则`, `Saved rule for ${trCategoryName(rule.categoryName) || rule.categoryId}`));
  } catch (e) {
    ElMessage.error(msg(e));
  } finally {
    savingRuleId.value = null;
  }
}

function toggleDim(row: EditableRow, key: SizeDimKey, enabled: boolean) {
  if (enabled) {
    row.dims[key] = { min: 1, max: 1 };
  } else {
    delete row.dims[key];
  }
}

function addRow() {
  form.rows.push({ label: '', dims: {} });
}

function rowToEditable(row: SizeRow, targetUnit: UnitSystem): EditableRow {
  const dims: SizeDimMap = {};
  if (row.dims) {
    for (const [k, v] of Object.entries(row.dims) as [SizeDimKey, Bounds | undefined][]) {
      if (v) dims[k] = { min: dimToDisplay(k, v.min, targetUnit), max: dimToDisplay(k, v.max, targetUnit) };
    }
  }
  for (const k of ['height', 'chest', 'waist', 'hip'] as const) {
    const b = row[k];
    if (b && !dims[k]) dims[k] = { min: dimToDisplay(k, b.min, targetUnit), max: dimToDisplay(k, b.max, targetUnit) };
  }
  return { label: row.label, dims };
}

function edit(row?: SizeChart) {
  editorUnit.value = adminLocale.value === 'en' ? 'imperial' : 'metric';
  Object.assign(form, {
    id: row?.id ?? 0,
    brand: props.mode === 'merchant' ? (merchantBrand.value || row?.brand || '') : (row?.brand ?? ''),
    categoryId: row?.categoryId ?? categories.value[0]?.id,
    audience: row?.audience ?? 'adult',
    gender: row?.gender ?? 'unisex',
    fit: row?.fit ?? 'regular',
    sizeSystem: row?.sizeSystem ?? 'INTL',
    measurementKind: row?.measurementKind ?? 'body',
    sourceNote: row?.sourceNote ?? '',
    enabled: row?.enabled ?? true,
    rows: row ? row.rows.map(r => rowToEditable(r, editorUnit.value)) : [],
  });
  if (!form.rows.length) addRow();
  dialogError.value = '';
  open.value = true;
}

async function save() {
  if (saving.value) return;
  saving.value = true;
  dialogError.value = '';
  try {
    const prefix = props.mode === 'merchant' ? 'merchant/size-charts' : 'admin/size-charts';
    const canonicalRows = form.rows.map(r => ({
      label: r.label,
      dims: convertRowDims(r.dims, editorUnit.value, 'metric'),
    }));
    await api(`${prefix}${form.id ? `/${form.id}` : ''}`, {
      method: form.id ? 'PUT' : 'POST',
      body: {
        ...(props.mode === 'admin' ? { brand: form.brand } : {}),
        categoryId: form.categoryId,
        audience: form.audience,
        gender: form.gender,
        fit: form.fit,
        sizeSystem: form.sizeSystem,
        measurementKind: form.measurementKind,
        sourceNote: form.sourceNote,
        enabled: form.enabled,
        rows: canonicalRows,
      },
    });
    open.value = false;
    await load();
    ElMessage.success(at('尺码表已保存', 'Size chart saved'));
  } catch (e) {
    dialogError.value = msg(e);
  } finally {
    saving.value = false;
  }
}

async function link() {
  if (linking.value || !garmentId.value || !chartId.value) return;
  linking.value = true;
  try {
    const prefix = props.mode === 'merchant' ? 'merchant/garments' : 'admin/garments';
    await api(`${prefix}/${garmentId.value}/size-chart`, { method: 'PATCH', body: { sizeChartId: chartId.value } });
    ElMessage.success(at('已关联尺码表', 'Garment linked to size chart'));
  } catch (e) {
    ElMessage.error(msg(e));
  } finally {
    linking.value = false;
  }
}

async function unlink() {
  if (linking.value || !garmentId.value) return;
  try {
    await ElMessageBox.confirm(
      at('解除关联后，设备端对该服饰将明确提示暂不给确定衣码。确认解除？', 'After unlinking, kiosks will explicitly show no definitive size for this item. Continue?'),
      at('确认解除', 'Confirm Unlink'),
    );
  } catch {
    return;
  }
  linking.value = true;
  try {
    const prefix = props.mode === 'merchant' ? 'merchant/garments' : 'admin/garments';
    await api(`${prefix}/${garmentId.value}/size-chart`, { method: 'PATCH', body: { sizeChartId: null } });
    chartId.value = undefined;
    ElMessage.success(at('已解除关联', 'Garment unlinked'));
  } catch (e) {
    ElMessage.error(msg(e));
  } finally {
    linking.value = false;
  }
}

onMounted(async () => {
  try {
    const [cats, gRes] = await Promise.all([
      categoryList(),
      api(props.mode === 'merchant' ? 'merchant/garments' : 'admin/garments', { query: { pageSize: 200 } }),
    ]);
    categories.value = cats;
    if (isRecord(gRes) && Array.isArray(gRes.items)) {
      garments.value = gRes.items
        .filter((g: unknown): g is Record<string, unknown> => isRecord(g) && typeof g.id === 'number' && typeof g.title === 'string')
        .map(g => ({ id: g.id as number, title: g.title as string, brandName: typeof g.brandName === 'string' ? g.brandName : '' }));
    }
  } catch (e) {
    error.value = msg(e);
  }
  await load();
  if (props.mode === 'admin') void loadRules();
});
</script>

<style scoped>
.page-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
.size-link { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.size-form-head { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
.editor-unit-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 4px 0 12px; padding: 8px 12px; border-radius: 8px; background: rgba(148, 163, 184, 0.12); font-size: 13px; }
.size-bound { display: flex; gap: 6px; margin-top: 6px; }
.rule-ease-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.rule-ease-row label { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; }
.ml-6 { margin-left: 6px; }
.mt-10 { margin-top: 10px; }
.mt-12 { margin-top: 12px; }
.mb-12 { margin-bottom: 12px; }
.muted { color: #94a3b8; font-size: 12px; }
</style>
