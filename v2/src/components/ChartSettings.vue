<script setup lang="ts">
import { ref } from 'vue'
import Button from 'primevue/button'
import Popover from 'primevue/popover'
import ChartColorPicker from './ChartColorPicker.vue'
import type { ChartThreshold } from '@/models/types'

const props = defineProps<{
  columns: { key: string; title: string }[]
  selectedColumns: string[]
  thresholds: ChartThreshold[]
  valueAxisMin?: number | null
  valueAxisMax?: number | null
}>()
const emit = defineEmits<{
  'update:columns': [columns: string[]]
  'update:thresholds': [thresholds: ChartThreshold[]]
  'update:valueAxisMin': [value: number | null]
  'update:valueAxisMax': [value: number | null]
}>()
const popup = ref<InstanceType<typeof Popover> | null>(null)
const drafts = ref<ChartThreshold[]>([])
const minDraft = ref('')
const maxDraft = ref('')
const error = ref('')

function open(event: Event) {
  drafts.value = props.thresholds.map(threshold => ({ ...threshold }))
  minDraft.value = typeof props.valueAxisMin === 'number' && Number.isFinite(props.valueAxisMin) ? String(props.valueAxisMin) : ''
  maxDraft.value = typeof props.valueAxisMax === 'number' && Number.isFinite(props.valueAxisMax) ? String(props.valueAxisMax) : ''
  error.value = ''
  popup.value?.toggle(event)
}

function toggleColumn(key: string, checked: boolean) {
  emit('update:columns', checked ? [...props.selectedColumns, key] : props.selectedColumns.filter(column => column !== key))
}

function resetAxisRange() {
  minDraft.value = ''
  maxDraft.value = ''
  error.value = ''
}

function addThreshold() {
  drafts.value.push({ name: `Threshold ${drafts.value.length + 1}`, value: 0, color: '#f59e0b' })
}

function parseOptionalNumber(raw: string | number): number | null | 'invalid' {
  const trimmed = String(raw ?? '').trim()
  if (trimmed === '') return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : 'invalid'
}

function applySettings() {
  const parsedMin = parseOptionalNumber(minDraft.value)
  const parsedMax = parseOptionalNumber(maxDraft.value)
  if (parsedMin === 'invalid' || parsedMax === 'invalid') {
    error.value = 'Value axis min and max must be finite numbers or left blank for auto.'
    return
  }
  if (parsedMin !== null && parsedMax !== null && parsedMin >= parsedMax) {
    error.value = 'Value axis min must be less than max.'
    return
  }
  if (drafts.value.some(threshold => !threshold.name.trim() || typeof threshold.value !== 'number' || !Number.isFinite(threshold.value))) {
    error.value = 'Each threshold needs a name and a finite numeric value.'
    return
  }
  error.value = ''
  emit('update:valueAxisMin', parsedMin)
  emit('update:valueAxisMax', parsedMax)
  emit('update:thresholds', drafts.value.map(threshold => ({ ...threshold, name: threshold.name.trim() })))
  popup.value?.hide()
}
</script>

<template>
  <Button icon="pi pi-sliders-h" text size="small" severity="secondary" aria-label="Chart settings"
    v-tooltip.top="'Chart settings'" @click="open" />
  <Popover ref="popup">
    <div class="chart-settings">
      <strong>Legend columns</strong>
      <div class="legend-column-picker">
        <label v-for="column in columns" :key="column.key">
          <input type="checkbox" :checked="selectedColumns.includes(column.key)"
            @change="toggleColumn(column.key, ($event.target as HTMLInputElement).checked)" /> {{ column.title }}
        </label>
      </div>
      <div class="section-heading">
        <strong>Value axis</strong>
        <Button v-if="String(minDraft).trim() !== '' || String(maxDraft).trim() !== ''" label="Auto" text size="small" @click="resetAxisRange" />
      </div>
      <div class="axis-range-editor">
        <label>Min<input v-model="minDraft" type="number" step="any" placeholder="Auto" aria-label="Value axis min"
          @keydown.enter.prevent="applySettings" /></label>
        <label>Max<input v-model="maxDraft" type="number" step="any" placeholder="Auto" aria-label="Value axis max"
          @keydown.enter.prevent="applySettings" /></label>
      </div>
      <div class="section-heading"><strong>Thresholds</strong>
        <Button label="Add threshold" icon="pi pi-plus" text size="small" @click="addThreshold" />
      </div>
      <div v-if="!drafts.length" class="threshold-empty">No thresholds configured.</div>
      <div v-for="(threshold, index) in drafts" :key="index" class="threshold-editor">
        <Button :icon="threshold.visible === false ? 'pi pi-eye-slash' : 'pi pi-eye'" text size="small" severity="secondary"
          :aria-label="`${threshold.visible === false ? 'Show' : 'Hide'} threshold ${index + 1}`" :aria-pressed="threshold.visible !== false"
          v-tooltip.top="threshold.visible === false ? 'Show threshold' : 'Hide threshold'"
          @click="threshold.visible = threshold.visible === false" />
        <ChartColorPicker :color="threshold.color" :label="`threshold ${index + 1}`" @change="threshold.color = $event" />
        <label>Name<input v-model="threshold.name" :aria-label="`Threshold ${index + 1} name`" /></label>
        <label>Value<input v-model.number="threshold.value" type="number" step="any" :aria-label="`Threshold ${index + 1} value`" /></label>
        <Button icon="pi pi-trash" text size="small" severity="danger" :aria-label="`Remove threshold ${index + 1}`" @click="drafts.splice(index, 1)" />
        <small v-if="threshold.start || threshold.end">{{ threshold.start || 'Any start' }} → {{ threshold.end || 'No end' }}</small>
      </div>
      <span v-if="error" role="alert">{{ error }}</span>
      <Button label="Apply" size="small" @click="applySettings" />
    </div>
  </Popover>
</template>

<style scoped>
.chart-settings { display: grid; gap: 10px; width: min(430px, calc(100vw - 60px)); max-height: 70vh; overflow-y: auto; font-size: 0.8rem; }
.legend-column-picker { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.section-heading { display: flex; justify-content: space-between; align-items: center; border-top: 1px solid var(--tdv-surface-border); padding-top: 6px; }
.axis-range-editor { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.axis-range-editor label, .threshold-editor label { display: grid; gap: 3px; }
.axis-range-editor input, .threshold-editor input { width: 100%; min-width: 0; box-sizing: border-box; border: 1px solid var(--tdv-surface-border); border-radius: 4px; background: var(--tdv-surface); color: var(--tdv-text); padding: 5px; }
.threshold-editor { display: grid; grid-template-columns: 26px 18px minmax(0, 1fr) 85px 30px; gap: 6px; align-items: center; }
.threshold-editor small { grid-column: 3 / -1; color: var(--tdv-text-muted); }
[role=alert] { color: var(--tdv-danger, #dc2626); }
</style>
