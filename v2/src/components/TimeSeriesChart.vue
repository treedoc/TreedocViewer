<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount, onMounted, nextTick } from 'vue'
import { storeToRefs } from 'pinia'
import { Bar, Pie } from 'vue-chartjs'
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  TimeScale,
  BarElement,
  BarController,
  ArcElement,
  PieController,
  LineElement,
  LineController,
  PointElement,
  Filler,
  Title,
  Tooltip,
  Legend,
  type ChartData,
  type ChartOptions,
  type Plugin,
  type ScriptableScaleContext,
} from 'chart.js'
import 'chartjs-adapter-date-fns'
import type { TableRow, TableColumn, TimeBucket } from '@/utils/TableUtil'
import { detectTimeColumns, detectNumericColumns, detectDefaultValueColumn, detectGroupableColumns, detectBucketSize, detectColumnDateFormat } from '@/utils/TableUtil'
import { formatDateLikeOriginal, formatLocalTooltipDateTime, tryParseDate } from '@/utils/DateUtil'
import { getHtmlTooltipPosition, getTooltipDatasetLabel } from '@/utils/ChartTooltipUtil'
import { getAdapterDaySpans, getAdapterGridTicks, isTimeUnitFinerThanDay, type ChartCalendarAdapter, type ChartTimeUnit } from '@/utils/ChartTimeGridUtil'
import { thresholdBands } from '@/utils/ChartThresholdUtil'
import ChartSettings from './ChartSettings.vue'
import ChartColorPicker from './ChartColorPicker.vue'
import { summarizeChartValues } from '@/utils/ChartLegendUtil'
import Select from 'primevue/select'
import MultiSelect from 'primevue/multiselect'
import Button from 'primevue/button'
import ToggleSwitch from 'primevue/toggleswitch'
import BasicColumnFilterPopover from './BasicColumnFilterPopover.vue'
import type { ChartShowStatus, ChartThreshold, FieldQuery } from '@/models/types'
import { matchFieldQuery } from '@/utils/QueryUtil'
import { useThemeStore } from '@/stores/themeStore'

// Register Chart.js components
ChartJS.register(
  CategoryScale,
  LinearScale,
  TimeScale,
  BarElement,
  BarController,
  ArcElement,
  PieController,
  LineElement,
  LineController,
  PointElement,
  Filler,
  Title,
  Tooltip,
  Legend
)

const { isDarkMode } = storeToRefs(useThemeStore())

const chartThemeColors = computed(() => isDarkMode.value
  ? {
      grid: 'rgba(148, 163, 184, 0.20)',
      dayGrid: 'rgba(226, 232, 240, 0.52)',
      axisBorder: 'rgba(203, 213, 225, 0.38)',
      weekend: 'rgba(148, 163, 184, 0.10)',
      text: '#cbd5e1',
      crosshair: 'rgba(226, 232, 240, 0.62)',
    }
  : {
      grid: 'rgba(148, 163, 184, 0.25)',
      dayGrid: 'rgba(71, 85, 105, 0.58)',
      axisBorder: 'rgba(71, 85, 105, 0.35)',
      weekend: 'rgba(148, 163, 184, 0.14)',
      text: '#475569',
      crosshair: 'rgba(51, 65, 85, 0.58)',
    })

const props = defineProps<{
  data: TableRow[]
  originalData?: TableRow[]
  columns: TableColumn[]
  // Chart state props (for persistence across remounts)
  showStatusModel?: ChartShowStatus
  timeColumnModel?: string
  valueColumnsModel?: string[]
  groupColumnsModel?: string[]
  groupFilterValues?: string[] | null
  bucketSizeModel?: TimeBucket
  hiddenGroupsModel?: Set<string>
  showCountModel?: boolean
  showValueSumModel?: boolean
  stackedModel?: boolean
  barChartModel?: boolean
  valueAggModel?: ValueAggregation
  valueAxisMinModel?: number | null
  valueAxisMaxModel?: number | null
  showPieChartsModel?: boolean
  pieChartsPerRowModel?: number
  timeSelectionStartModel?: number | null
  timeSelectionEndModel?: number | null
  thresholds?: ChartThreshold[]
  seriesColors?: Record<string, string>
  legendColumnsModel?: string[]
  chartHeight?: number
}>()

const emit = defineEmits<{
  'update:thresholds': [value: ChartThreshold[]]
  'update:seriesColors': [value: Record<string, string>]
  'update:legendColumns': [value: string[]]
  close: []
  'update:showStatus': [value: ChartShowStatus]
  'update:timeColumn': [value: string]
  'update:valueColumns': [value: string[]]
  'update:groupColumns': [value: string[]]
  'update:bucketSize': [value: TimeBucket]
  'update:hiddenGroups': [value: Set<string>]
  'update:showCount': [value: boolean]
  'update:showValueSum': [value: boolean]
  'update:stacked': [value: boolean]
  'update:barChart': [value: boolean]
  'update:valueAgg': [value: ValueAggregation]
  'update:valueAxisMin': [value: number | null]
  'update:valueAxisMax': [value: number | null]
  'update:showPieCharts': [value: boolean]
  'update:pieChartsPerRow': [value: number]
  'update:chartHeight': [value: number]
  'update:time-range': [payload: { timeColumn: string; startMs: number | null; endMs: number | null }]
}>()

type ValueAggregation = 'avg' | 'sum' | 'max'
type SeriesKind = 'count' | 'value'

interface BucketData {
  time: Date
  count: number
  countGroups: Record<string, number>
  valueGroups: Record<string, Record<string, { sum: number; count: number; max: number }>>
}

interface SeriesSummary {
  key: string
  kind: SeriesKind
  name: string
  valueColumn?: string
  groupParts: string[]
  max: number
  mean: number
  last: number
  increase: number
}

interface LegendRow {
  series: SeriesSummary
  originalIndex: number
}

interface PieSliceStats {
  label: string
  count: number
  valueStats: Record<string, { sum: number; count: number; max: number }>
}

const crosshairPlugin: Plugin<'bar'> = {
  id: 'treedocCrosshair',
  afterEvent(chart, args) {
    const event = args.event
    const area = chart.chartArea
    const isInside = event.type !== 'mouseout'
      && typeof event.x === 'number'
      && typeof event.y === 'number'
      && event.x >= area.left
      && event.x <= area.right
      && event.y >= area.top
      && event.y <= area.bottom
    const next = isInside ? { x: event.x as number, y: event.y as number } : null
    const previous = (chart as any).$tdvCrosshair

    if (previous?.x === next?.x && previous?.y === next?.y) return
    ;(chart as any).$tdvCrosshair = next
    args.changed = true
  },
  afterDraw(chart) {
    const crosshair = (chart as any).$tdvCrosshair as { x: number; y: number } | null
    if (!crosshair) return

    const { ctx, chartArea } = chart
    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.width, chartArea.height)
    ctx.clip()
    ctx.beginPath()
    ctx.setLineDash([4, 3])
    ctx.lineWidth = 1
    ctx.strokeStyle = chartThemeColors.value.crosshair
    ctx.moveTo(crosshair.x, chartArea.top)
    ctx.lineTo(crosshair.x, chartArea.bottom)
    ctx.moveTo(chartArea.left, crosshair.y)
    ctx.lineTo(chartArea.right, crosshair.y)
    ctx.stroke()
    ctx.restore()
  },
}

const timeGridPlugin: Plugin<'bar'> = {
  id: 'treedocTimeGrid',
  beforeDatasetsDraw(chart) {
    const xScale = chart.scales.x
    const { ctx, chartArea } = chart
    const min = Number(xScale?.min)
    const max = Number(xScale?.max)
    if (!xScale || !Number.isFinite(min) || !Number.isFinite(max)) return
    const adapter = (xScale as TimeScale & { _adapter: ChartCalendarAdapter })._adapter
    if (!adapter) return

    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.width, chartArea.height)
    ctx.clip()
    ctx.fillStyle = chartThemeColors.value.weekend
    for (const span of getAdapterDaySpans(min, max, adapter)) {
      if (!span.isWeekend) continue
      const left = Math.max(chartArea.left, xScale.getPixelForValue(span.start))
      const right = Math.min(chartArea.right, xScale.getPixelForValue(span.end))
      if (right > left) ctx.fillRect(left, chartArea.top, right - left, chartArea.height)
    }
    ctx.restore()
  },
}

const applicableThresholds = computed(() => (props.thresholds ?? []).filter(threshold =>
  Number.isFinite(threshold.value)
  && (!threshold.valueColumn || (effectiveValueColumns.value.length === 1 && effectiveValueColumns.value.includes(threshold.valueColumn)))
  && (!threshold.bucketSize || threshold.bucketSize === bucketSize.value)
  && (!threshold.valueAgg || threshold.valueAgg === valueAgg.value)
  && (!threshold.groupColumn || effectiveGroupColumns.value.includes(threshold.groupColumn))
  && (!threshold.start || (tryParseDate(threshold.start)?.getTime() ?? NaN) <= (effectiveTimeRange.value.max ?? Infinity))
  && (!threshold.end || (tryParseDate(threshold.end)?.getTime() ?? NaN) > (effectiveTimeRange.value.min ?? -Infinity))
))

const activeThresholds = computed(() => applicableThresholds.value.filter(threshold => threshold.visible !== false))

const thresholdPlugin: Plugin<'bar'> = {
  id: 'treedocThresholds',
  beforeDatasetsDraw(chart) {
    const { ctx, chartArea, scales } = chart
    const x = scales.x, y = scales.y1
    if (!x || !y) return
    const bands = thresholdBands(activeThresholds.value, Number(x.min), Number(x.max))
    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.width, chartArea.height)
    ctx.clip()
    for (const band of bands) {
      const left = x.getPixelForValue(band.start), right = x.getPixelForValue(band.end)
      const bottom = y.getPixelForValue(band.value)
      const top = band.upper == null ? chartArea.top : y.getPixelForValue(band.upper)
      ctx.fillStyle = band.color
      ctx.globalAlpha = 0.12
      ctx.fillRect(left, top, right - left, bottom - top)
      ctx.globalAlpha = 0.85
      ctx.strokeStyle = band.color
      ctx.lineWidth = 1
      ctx.setLineDash([5, 3])
      ctx.beginPath()
      ctx.moveTo(left, bottom)
      ctx.lineTo(right, bottom)
      ctx.stroke()
    }
    ctx.restore()
  },
}

interface PieChartConfig {
  key: string
  title: string
  data: ChartData<'pie'>
  total: number
}

interface PieChartSource {
  key: string
  title: string
  valuesByLabel: Map<string, number>
}

interface PieLegendRow {
  label: string
  groupParts: string[]
  values: Record<string, number>
}

interface PieLegendTableRow {
  row: PieLegendRow
  originalIndex: number
}

type LegendSortField = 'name' | 'max' | 'mean' | 'last' | 'increase' | `group:${number}` | `pie:${string}`
type LegendSortOrder = 1 | -1
type LegendColumnKey = LegendSortField

const MAX_RENDERED_SERIES = 200
const MIN_BAR_WIDTH_PX = 4
const TOOLTIP_SINGLE_SERIES_THRESHOLD = 50
const DEBOUNCE_MS = 250
const LEGEND_VISIBILITY_COL_WIDTH = 26
const LEGEND_COLOR_COL_WIDTH = 16
const LEGEND_COLUMN_DEFAULT_WIDTHS: Record<string, number> = {
  name: 130,
  max: 58,
  mean: 58,
  last: 58,
  increase: 72,
}
const LEGEND_COLUMN_MIN_WIDTHS: Record<string, number> = {
  name: 80,
  max: 48,
  mean: 48,
  group: 64,
}

// State - use props if provided, otherwise use local state
const timeColumn = ref<string>(props.timeColumnModel || '')
const valueColumns = ref<string[]>(props.valueColumnsModel ? [...props.valueColumnsModel] : [])
const autoDetectValueColumn = ref(props.valueColumnsModel === undefined)
const groupColumns = ref<string[]>(props.groupColumnsModel ? [...props.groupColumnsModel] : [])
const effectiveValueColumns = ref<string[]>([...valueColumns.value])
const effectiveGroupColumns = ref<string[]>([...groupColumns.value])
const showCount = ref(props.showCountModel ?? true)
const showValueSum = ref(props.showValueSumModel ?? false)
const stacked = ref(props.stackedModel ?? false)
const barChart = ref(props.barChartModel ?? false)
const valueAgg = ref<ValueAggregation>(props.valueAggModel ?? 'sum')
const valueAxisMin = ref<number | null>(typeof props.valueAxisMinModel === 'number' && Number.isFinite(props.valueAxisMinModel) ? props.valueAxisMinModel : null)
const valueAxisMax = ref<number | null>(typeof props.valueAxisMaxModel === 'number' && Number.isFinite(props.valueAxisMaxModel) ? props.valueAxisMaxModel : null)
const showPieCharts = ref(props.showPieChartsModel ?? false)
const pieChartsPerRow = ref(props.pieChartsPerRowModel ?? 3)
const bucketSize = ref<TimeBucket>(props.bucketSizeModel || 'minute')
const autoDetectBucket = ref(!props.bucketSizeModel) // Auto-detect only if no saved bucket
const isMaximized = ref(props.showStatusModel === 'maximized')
const hiddenGroups = ref<Set<string>>(props.hiddenGroupsModel ? new Set(props.hiddenGroupsModel) : new Set())
const explicitlyShownValueSeries = ref<Set<string>>(new Set())
const legendWidth = ref(320)
const isResizingLegend = ref(false)
const legendResizeRight = ref(0)
const timeSelectionStart = ref<number | null>(props.timeSelectionStartModel ?? null)
const timeSelectionEnd = ref<number | null>(props.timeSelectionEndModel ?? null)
const chartRef = ref<any>(null)
const chartContainerRef = ref<HTMLElement | null>(null)
const chartAreaVersion = ref(0)
const isChartProcessing = ref(false)
let chartResizeObserver: ResizeObserver | null = null
let selectionOverlaySyncFrame: number | null = null
let lastSelectionOverlayGeometry = ''
const isDraggingSelection = ref(false)
const dragStartClientX = ref(0)
const dragCurrentClientX = ref(0)
const legendSortField = ref<LegendSortField>('max')
const legendSortOrder = ref<LegendSortOrder>(-1)
const legendFilterQueries = ref<Record<string, FieldQuery>>({})
const activeLegendFilterField = ref<LegendSortField>('name')
const activeLegendFilterTitle = ref('Name')
const legendFilterPopoverRef = ref<InstanceType<typeof BasicColumnFilterPopover> | null>(null)
const previousChartHeight = ref<number | null>(null)
const legendColumnWidths = ref<Record<string, number>>({})
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let resizeTimer: ReturnType<typeof setTimeout> | null = null
let legendFilterHoverTimer: ReturnType<typeof setTimeout> | null = null
let pendingResizeClientX: number | null = null
let resizingLegendColumnKey: LegendColumnKey | null = null
let legendColumnResizeStartX = 0
let legendColumnResizeStartWidth = 0
let pendingChartActions: Array<() => void> = []
let chartActionFlushScheduled = false
let chartProcessingGeneration = 0
let chartProcessingStartedAt = 0
const chartActionFrameIds = new Set<number>()
const chartProcessingTimers = new Set<ReturnType<typeof setTimeout>>()

const MIN_CHART_PROCESSING_INDICATOR_MS = 300

function requestChartActionFrame(callback: () => void) {
  const frameId = requestAnimationFrame(() => {
    chartActionFrameIds.delete(frameId)
    callback()
  })
  chartActionFrameIds.add(frameId)
}

function syncSelectionOverlayGeometry(chart = chartRef.value?.chart) {
  const area = chart?.chartArea
  const canvas = chart?.canvas as HTMLCanvasElement | undefined
  const container = chartContainerRef.value
  if (!area || !canvas || !container) return

  const canvasRect = canvas.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  const geometry = [
    canvasRect.left - containerRect.left,
    area.left,
    area.right,
  ].map(value => value.toFixed(2)).join(':')

  if (geometry === lastSelectionOverlayGeometry) return
  lastSelectionOverlayGeometry = geometry
  chartAreaVersion.value++
}

function scheduleSelectionOverlaySync(chart = chartRef.value?.chart) {
  if (selectionOverlaySyncFrame != null) cancelAnimationFrame(selectionOverlaySyncFrame)
  selectionOverlaySyncFrame = requestAnimationFrame(() => {
    selectionOverlaySyncFrame = null
    syncSelectionOverlayGeometry(chart)
  })
}

const selectionOverlaySyncPlugin: Plugin<'bar'> = {
  id: 'treedocSelectionOverlaySync',
  afterLayout(chart) {
    scheduleSelectionOverlaySync(chart)
  },
}

function finishChartProcessing(generation: number) {
  const delay = Math.max(0, MIN_CHART_PROCESSING_INDICATOR_MS - (performance.now() - chartProcessingStartedAt))
  const timer = setTimeout(() => {
    chartProcessingTimers.delete(timer)
    requestChartActionFrame(() => {
      if (generation !== chartProcessingGeneration) return
      if (pendingChartActions.length > 0) {
        scheduleChartActionFlush()
        return
      }
      isChartProcessing.value = false
    })
  }, delay)
  chartProcessingTimers.add(timer)
}

function flushChartActions() {
  chartActionFlushScheduled = false
  const actions = pendingChartActions.splice(0)
  const generation = chartProcessingGeneration

  try {
    for (const action of actions) action()
  } finally {
    nextTick(() => finishChartProcessing(generation))
  }
}

function scheduleChartActionFlush() {
  if (chartActionFlushScheduled) return
  chartActionFlushScheduled = true
  nextTick(() => {
    // The second frame lets the processing indicator paint before expensive
    // computed chart data and Chart.js rendering begin.
    requestChartActionFrame(() => requestChartActionFrame(flushChartActions))
  })
}

function scheduleChartAction(action: () => void) {
  pendingChartActions.push(action)
  chartProcessingGeneration++
  chartProcessingStartedAt = performance.now()
  isChartProcessing.value = true
  scheduleChartActionFlush()
}

function sameStringArray(a: string[], b?: string[]) {
  if (!b || a.length !== b.length) return false
  return a.every((item, index) => item === b[index])
}

function applyEffectiveColumnsImmediately() {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  effectiveValueColumns.value = [...valueColumns.value]
  effectiveGroupColumns.value = [...groupColumns.value]
}

// Emit state changes to parent
watch(timeColumn, (val) => emit('update:timeColumn', val))
watch(valueColumns, (val) => {
  emit('update:valueColumns', [...val])
}, { deep: true })
watch(groupColumns, (val) => {
  emit('update:groupColumns', [...val])
}, { deep: true })
watch(bucketSize, (val) => emit('update:bucketSize', val))
watch(hiddenGroups, (val) => emit('update:hiddenGroups', val))
watch(showCount, (val) => emit('update:showCount', val))
watch(showValueSum, (val) => emit('update:showValueSum', val))
watch(stacked, (val) => {
  if (val && showValueSum.value) showValueSum.value = false
  emit('update:stacked', val)
})
watch(barChart, (val) => {
  emit('update:barChart', val)
})
watch(valueAgg, (val) => emit('update:valueAgg', val))
watch(valueAxisMin, (val) => emit('update:valueAxisMin', val))
watch(valueAxisMax, (val) => emit('update:valueAxisMax', val))
watch(showPieCharts, (val) => emit('update:showPieCharts', val))
watch(pieChartsPerRow, (val) => emit('update:pieChartsPerRow', val))
watch(() => props.showStatusModel, (val) => {
  isMaximized.value = val === 'maximized'
})
watch(() => props.timeColumnModel, (val) => {
  const next = val || ''
  if (timeColumn.value !== next) timeColumn.value = next
})
watch(() => props.valueColumnsModel, (val) => {
  if (val === undefined) {
    autoDetectValueColumn.value = true
    return
  }
  autoDetectValueColumn.value = false
  if (!sameStringArray(valueColumns.value, val)) {
    valueColumns.value = [...val]
    applyEffectiveColumnsImmediately()
  }
}, { deep: true })
watch(() => props.groupColumnsModel, (val) => {
  if (!sameStringArray(groupColumns.value, val)) {
    groupColumns.value = val ? [...val] : []
    sanitizeGroupColumns()
    applyEffectiveColumnsImmediately()
  }
}, { deep: true })
watch(() => props.bucketSizeModel, (val) => {
  if (val && bucketSize.value !== val) bucketSize.value = val
})
watch(() => props.hiddenGroupsModel, (val) => {
  const next = val ? new Set<string>(val) : new Set<string>()
  if (hiddenGroups.value.size !== next.size || [...hiddenGroups.value].some(item => !next.has(item))) {
    hiddenGroups.value = next
  }
})
watch(() => props.showCountModel, (val) => {
  const next = val ?? true
  if (showCount.value !== next) showCount.value = next
})
watch(() => props.showValueSumModel, (val) => {
  const next = val ?? false
  if (showValueSum.value !== next) showValueSum.value = next
})
watch(() => props.stackedModel, (val) => {
  const next = val ?? false
  if (stacked.value !== next) stacked.value = next
  if (next && showValueSum.value) showValueSum.value = false
})
watch(() => props.barChartModel, (val) => {
  const next = val ?? false
  if (barChart.value !== next) barChart.value = next
})
watch(() => props.valueAggModel, (val) => {
  const next = val ?? 'sum'
  if (valueAgg.value !== next) valueAgg.value = next
})
watch(() => props.valueAxisMinModel, (val) => {
  const next = typeof val === 'number' && Number.isFinite(val) ? val : null
  if (valueAxisMin.value !== next) valueAxisMin.value = next
})
watch(() => props.valueAxisMaxModel, (val) => {
  const next = typeof val === 'number' && Number.isFinite(val) ? val : null
  if (valueAxisMax.value !== next) valueAxisMax.value = next
})
watch(() => props.showPieChartsModel, (val) => {
  const next = val ?? false
  if (showPieCharts.value !== next) showPieCharts.value = next
})
watch(() => props.pieChartsPerRowModel, (val) => {
  const next = val ?? 3
  if (pieChartsPerRow.value !== next) pieChartsPerRow.value = next
})

watch([valueColumns, groupColumns], () => {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    effectiveValueColumns.value = [...valueColumns.value]
    effectiveGroupColumns.value = [...groupColumns.value]
  }, DEBOUNCE_MS)
}, { deep: true })

watch(
  [timeSelectionStart, timeSelectionEnd],
  () => {
    emit('update:time-range', {
      timeColumn: timeColumn.value,
      startMs: timeSelectionStart.value,
      endMs: timeSelectionEnd.value
    })
  },
  { immediate: true }
)

// Detect columns
const timeColumns = computed(() => detectTimeColumns(props.data, props.columns))
const timeColumnFormat = computed(() => timeColumn.value ? detectColumnDateFormat(props.data, timeColumn.value) : null)
const numericColumns = computed(() => detectNumericColumns(props.data, props.columns))
const GROUP_BY_MAX_UNIQUE_VALUES = 2000
const visibleChartColumns = computed(() => props.columns.filter(col => col.visible))
const groupableColumns = computed(() => detectGroupableColumns(props.data, visibleChartColumns.value, GROUP_BY_MAX_UNIQUE_VALUES))

function getValidGroupColumns(cols: string[]) {
  const validFields = new Set(groupableColumns.value.filter(field => field !== timeColumn.value))
  return cols.filter(field => validFields.has(field))
}

function sanitizeGroupColumns() {
  const next = getValidGroupColumns(groupColumns.value)
  if (!sameStringArray(groupColumns.value, next)) {
    groupColumns.value = next
    applyEffectiveColumnsImmediately()
  }
}

watch([groupableColumns, timeColumn], () => {
  sanitizeGroupColumns()
}, { immediate: true })

const groupColumnCardinality = computed<Record<string, number>>(() => {
  const result: Record<string, number> = {}

  for (const col of props.columns) {
    if (col.field === '__node') continue

    const uniqueValues = new Set<string>()
    for (const row of props.data) {
      const val = row[col.field]
      if (val && typeof val === 'object' && 'type' in val) {
        uniqueValues.add(String((val as any).value ?? ''))
      } else if (val === undefined || val === null) {
        uniqueValues.add('')
      } else {
        uniqueValues.add(String(val))
      }
    }

    result[col.field] = uniqueValues.size
  }

  return result
})

const groupColumnOptions = computed(() => {
  return [
    { label: 'None', value: '' },
    ...groupableColumns.value
      .filter(field => field !== timeColumn.value)
      .map(field => ({
        label: `${field} (${groupColumnCardinality.value[field] ?? 0})`,
        value: field,
      }))
  ]
})

const groupMultiSelectOptions = computed(() => groupColumnOptions.value.filter(option => option.value))
const countSeriesCount = computed(() => {
  if (!showCount.value) return 0
  if (effectiveGroupColumns.value.length === 0) return 1
  if (groupedCountEnabled.value) return visibleCountGroupKeys.value.length
  return visibleCountGroupKeys.value.length > MAX_RENDERED_SERIES ? 1 : 0
})
const originalTimePointCount = computed(() => {
  if (!timeColumn.value) return 0
  const rows = props.originalData ?? props.data
  const buckets = new Set<string>()
  for (const row of rows) {
    const date = tryParseDate(getCellAnyValue(row, timeColumn.value))
    if (date) buckets.add(getBucketKey(date, bucketSize.value))
    if (buckets.size > 1) break
  }
  return buckets.size
})
const hasUsableTimeSeriesAxis = computed(() => !!timeColumn.value && originalTimePointCount.value > 1)
const timeSeriesHasData = computed(() => chartBuckets.value.length > 0 && (countSeriesCount.value > 0 || valueSeriesSummaries.value.length > 0))
const renderTimeSeriesChart = computed(() => hasUsableTimeSeriesAxis.value && timeSeriesHasData.value)
const renderPieCharts = computed(() => !hasUsableTimeSeriesAxis.value || showPieCharts.value)
const pieChartsControl = computed({
  get: () => renderPieCharts.value,
  set: (value: boolean) => {
    showPieCharts.value = value
  }
})
const chartHasData = computed(() => {
  return renderTimeSeriesChart.value || (renderPieCharts.value && pieChartSources.value.length > 0)
})
const chartLayoutStyle = computed(() => {
  const height = props.chartHeight ?? 250
  return {
    height: `${height}px`,
    minHeight: `${height}px`
  }
})
const pieGridStyle = computed(() => ({
  gridTemplateColumns: `repeat(${Math.max(1, Math.min(pieChartsPerRow.value, pieChartConfigs.value.length || 1))}, minmax(0, 1fr))`
}))

// Auto-select first time column
watch(timeColumns, (cols) => {
  if (cols.length > 0 && !timeColumn.value) {
    timeColumn.value = cols[0]
  }
}, { immediate: true })

const defaultValueColumn = computed(() => {
  const excluded = timeColumn.value ? [...timeColumns.value, timeColumn.value] : timeColumns.value
  return detectDefaultValueColumn(props.data, props.columns, excluded)
})

// Auto-detect default value column when not specified
watch([autoDetectValueColumn, defaultValueColumn], ([shouldAutoDetect, detected]) => {
  if (shouldAutoDetect && valueColumns.value.length === 0 && detected) {
    autoDetectValueColumn.value = false
    valueColumns.value = [detected]
    applyEffectiveColumnsImmediately()
  }
}, { immediate: true })

// Auto-detect bucket size when time column changes
watch([() => timeColumn.value, () => props.data], () => {
  if (autoDetectBucket.value && timeColumn.value && props.data.length > 0) {
    bucketSize.value = detectBucketSize(props.data, timeColumn.value)
  }
}, { immediate: true })

// Reset hidden series when grouping changes
watch(groupColumns, () => {
  hiddenGroups.value = new Set()
  explicitlyShownValueSeries.value = new Set()
}, { deep: true })

watch(timeColumn, () => {
  if (timeColumn.value && groupColumns.value.includes(timeColumn.value)) {
    groupColumns.value = groupColumns.value.filter(field => field !== timeColumn.value)
  }
  resetTimeSelection()
})

function getCellAnyValue(row: TableRow, field: string): unknown {
  const val = row[field]
  if (val && typeof val === 'object' && 'type' in val && 'value' in val) {
    return (val as any).value
  }
  return val
}

function getNumericValue(row: TableRow, field: string): number | null {
  const val = getCellAnyValue(row, field)
  if (val === null || val === undefined || val === '') return null
  const num = Number(val)
  return Number.isFinite(num) ? num : null
}

function getStringValue(row: TableRow, field: string): string {
  const val = getCellAnyValue(row, field)
  if (val === null || val === undefined || val === '') return '(empty)'
  return String(val)
}

function getGroupParts(row: TableRow): string[] {
  return effectiveGroupColumns.value.map(field => getStringValue(row, field))
}

function getGroupKey(parts: string[]): string {
  return parts.length ? parts.join(' | ') : 'All'
}

function getBucketKey(date: Date, bucket: TimeBucket): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hour = String(date.getHours()).padStart(2, '0')
  const minute = date.getMinutes()

  switch (bucket) {
    case 'second':
      return `${year}-${month}-${day} ${hour}:${String(minute).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`
    case 'minute':
      return `${year}-${month}-${day} ${hour}:${String(minute).padStart(2, '0')}`
    case '5min':
      return `${year}-${month}-${day} ${hour}:${String(Math.floor(minute / 5) * 5).padStart(2, '0')}`
    case '10min':
      return `${year}-${month}-${day} ${hour}:${String(Math.floor(minute / 10) * 10).padStart(2, '0')}`
    case '30min':
      return `${year}-${month}-${day} ${hour}:${String(Math.floor(minute / 30) * 30).padStart(2, '0')}`
    case 'hour':
      return `${year}-${month}-${day} ${hour}:00`
    case 'day':
      return `${year}-${month}-${day}`
    case 'week': {
      const d = new Date(date)
      const dayOfWeek = d.getDay()
      d.setDate(d.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1))
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    }
    case 'month':
      return `${year}-${month}`
  }
}

function getBucketStartDate(key: string, bucket: TimeBucket): Date {
  if (bucket === 'month') {
    const [year, month] = key.split('-').map(Number)
    return new Date(year, month - 1, 1)
  }
  if (bucket === 'day' || bucket === 'week') {
    const [year, month, day] = key.split('-').map(Number)
    return new Date(year, month - 1, day)
  }
  const [datePart, timePart] = key.split(' ')
  const [year, month, day] = datePart.split('-').map(Number)
  const [hour, minute, second = 0] = timePart.split(':').map(Number)
  return new Date(year, month - 1, day, hour, minute, second)
}

const chartBuckets = computed<BucketData[]>(() => {
  if (!timeColumn.value || props.data.length === 0) return []

  const buckets = new Map<string, BucketData>()

  for (const row of props.data) {
    const date = tryParseDate(getCellAnyValue(row, timeColumn.value))
    if (!date) continue

    const bucketKey = getBucketKey(date, bucketSize.value)
    let bucket = buckets.get(bucketKey)
    if (!bucket) {
      bucket = {
        time: getBucketStartDate(bucketKey, bucketSize.value),
        count: 0,
        countGroups: {},
        valueGroups: {}
      }
      buckets.set(bucketKey, bucket)
    }

    const groupParts = getGroupParts(row)
    const groupKey = getGroupKey(groupParts)
    bucket.count++
    bucket.countGroups[groupKey] = (bucket.countGroups[groupKey] || 0) + 1

    for (const column of effectiveValueColumns.value) {
      const numericValue = getNumericValue(row, column)
      if (numericValue === null) continue
      bucket.valueGroups[column] ||= {}
      const stats = bucket.valueGroups[column][groupKey] ||= { sum: 0, count: 0, max: -Infinity }
      stats.sum += numericValue
      stats.count++
      stats.max = Math.max(stats.max, numericValue)
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.time.getTime() - b.time.getTime())
})

const countGroupKeys = computed(() => {
  const keys = new Set<string>()
  for (const bucket of chartBuckets.value) {
    for (const key of Object.keys(bucket.countGroups)) keys.add(key)
  }
  return Array.from(keys).sort()
})

const visibleCountGroupKeys = computed(() => {
  let keys = countGroupKeys.value

  // Table group filters are the source of truth when they are simple selected-value filters.
  if (
    effectiveGroupColumns.value.length === 1
    && props.groupFilterValues
    && props.groupFilterValues.length > 0
  ) {
    const selected = new Set(props.groupFilterValues)
    keys = keys.filter(key => selected.has(key))
  }

  // When the group selection table is visible, count follows the same visible group selection.
  if (effectiveValueColumns.value.length > 0 && effectiveGroupColumns.value.length > 0) {
    keys = keys.filter(key => valueSeriesSummaries.value.some((series, index) => {
      return getGroupKey(series.groupParts) === key && isValueSeriesVisible(series, index)
    }))
  }

  return keys
})

const groupedCountEnabled = computed(() => {
  return effectiveGroupColumns.value.length > 0
    && visibleCountGroupKeys.value.length > 0
    && visibleCountGroupKeys.value.length <= MAX_RENDERED_SERIES
})

// Derive palette slots from full data and stable keys, never selected-range ranks.
const paletteGroupKeys = computed(() => {
  const keys = new Set((props.originalData ?? props.data).map(row => getGroupKey(getGroupParts(row))))
  return new Map([...keys].sort().map((key, index) => [key, index]))
})

const pieGroupLabels = computed(() => {
  const labels = new Set<string>()
  for (const row of props.data) labels.add(getGroupKey(getGroupParts(row)))
  return Array.from(labels).sort()
})

function getPieHiddenKey(label: string): string {
  return `pie:${label}`
}

function isPieSliceVisible(label: string): boolean {
  return !hiddenGroups.value.has(getPieHiddenKey(label))
}

const pieSlices = computed<PieSliceStats[]>(() => {
  const sliceMap = new Map<string, PieSliceStats>()

  for (const row of props.data) {
    const label = getGroupKey(getGroupParts(row))
    let slice = sliceMap.get(label)
    if (!slice) {
      slice = { label, count: 0, valueStats: {} }
      sliceMap.set(label, slice)
    }

    slice.count++

    for (const column of effectiveValueColumns.value) {
      const numericValue = getNumericValue(row, column)
      if (numericValue === null) continue
      const stats = slice.valueStats[column] ||= { sum: 0, count: 0, max: -Infinity }
      stats.sum += numericValue
      stats.count++
      stats.max = Math.max(stats.max, numericValue)
    }
  }

  const labels = pieGroupLabels.value
  return Array.from(sliceMap.values()).sort((a, b) => {
    return labels.indexOf(a.label) - labels.indexOf(b.label)
  })
})

const pieChartSources = computed<PieChartSource[]>(() => {
  const charts: PieChartSource[] = []

  if (showCount.value) {
    const valuesByLabel = new Map<string, number>()
    for (const slice of pieSlices.value) valuesByLabel.set(slice.label, slice.count)
    if (Array.from(valuesByLabel.values()).some(value => value > 0)) {
      charts.push({
        key: 'pie:count',
        title: 'count',
        valuesByLabel,
      })
    }
  }

  for (const column of effectiveValueColumns.value) {
    const valuesByLabel = new Map<string, number>()
    for (const slice of pieSlices.value) {
      const value = getValueForStats(slice.valueStats[column])
      if (value !== null) valuesByLabel.set(slice.label, value)
    }
    if (Array.from(valuesByLabel.values()).some(value => value > 0)) {
      charts.push({
        key: `pie:value:${column}`,
        title: column,
        valuesByLabel,
      })
    }
  }

  if (showValueSum.value && effectiveValueColumns.value.length > 0) {
    const valuesByLabel = new Map<string, number>()
    for (const slice of pieSlices.value) {
      let total = 0
      let hasValue = false
      for (const column of effectiveValueColumns.value) {
        const value = getValueForStats(slice.valueStats[column])
        if (value === null || !Number.isFinite(value)) continue
        total += value
        hasValue = true
      }
      if (hasValue) valuesByLabel.set(slice.label, total)
    }
    if (Array.from(valuesByLabel.values()).some(value => value > 0)) {
      charts.push({
        key: 'pie:value-sum',
        title: 'visible',
        valuesByLabel,
      })
    }
  }

  return charts
})

const allPieLegendMetricColumns = computed(() => pieChartSources.value.map(source => ({
  key: source.key as LegendSortField,
  title: source.title,
})))

const pieLegendRows = computed<PieLegendRow[]>(() => {
  const metricKeys = allPieLegendMetricColumns.value.map(column => column.key)

  return pieSlices.value.map(slice => {
    const values: Record<string, number> = {}
    for (const source of pieChartSources.value) {
      values[source.key] = source.valuesByLabel.get(slice.label) || 0
    }

    return {
      label: slice.label,
      groupParts: slice.label === 'All' ? [] : slice.label.split(' | '),
      values,
    }
  }).sort((a, b) => {
    const primaryKey = metricKeys[0]
    const diff = (b.values[primaryKey] || 0) - (a.values[primaryKey] || 0)
    return diff || a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' })
  })
})

const allPieSlicesHidden = computed(() => pieLegendRows.value.length > 0 && pieLegendRows.value.every(row => !isPieSliceVisible(row.label)))
const showPieLegendNameColumn = computed(() => selectedLegendColumns.value.includes('name'))
const pieLegendMetricColumns = computed(() => allPieLegendMetricColumns.value.filter(column => selectedLegendColumns.value.includes(column.key)))

const pieLegendResizableColumnKeys = computed<LegendColumnKey[]>(() => [
  ...(showPieLegendNameColumn.value ? ['name' as const] : []),
  ...visibleLegendGroups.value.map(column => column.key),
  ...pieLegendMetricColumns.value.map(column => column.key),
])

const pieLegendTableWidth = computed(() => {
  const resizableWidth = pieLegendResizableColumnKeys.value.reduce((sum, key) => sum + getLegendColumnWidth(key), 0)
  return LEGEND_VISIBILITY_COL_WIDTH + LEGEND_COLOR_COL_WIDTH + resizableWidth
})
const pieLegendColumnCount = computed(() => {
  return 2
    + (showPieLegendNameColumn.value ? 1 : 0) + visibleLegendGroups.value.length
    + pieLegendMetricColumns.value.length
})

function getValueForStats(stats: { sum: number; count: number; max: number } | undefined): number | null {
  if (!stats || stats.count === 0) return null
  if (valueAgg.value === 'sum') return stats.sum
  if (valueAgg.value === 'max') return stats.max
  return stats.sum / stats.count
}

const valueSeriesSummaries = computed<SeriesSummary[]>(() => {
  const series = new Map<string, { valueColumn: string; groupParts: string[]; values: number[] }>()

  for (const bucket of chartBuckets.value) {
    if (timeSelectionStart.value != null && timeSelectionEnd.value != null
      && (bucket.time.getTime() < Math.min(timeSelectionStart.value, timeSelectionEnd.value)
        || bucket.time.getTime() > Math.max(timeSelectionStart.value, timeSelectionEnd.value))) continue
    for (const column of effectiveValueColumns.value) {
      const groups = bucket.valueGroups[column] || {}
      for (const [groupKey, stats] of Object.entries(groups)) {
        const value = getValueForStats(stats)
        if (value === null) continue
        const key = `value:${column}:${groupKey}`
        if (!series.has(key)) {
          series.set(key, {
            valueColumn: column,
            groupParts: groupKey === 'All' ? [] : groupKey.split(' | '),
            values: []
          })
        }
        series.get(key)!.values.push(value)
      }
    }
  }

  return Array.from(series.entries()).map(([key, data]) => {
    const stats = summarizeChartValues(data.values)
    return {
      key,
      kind: 'value' as const,
      name: data.groupParts.length ? `${data.valueColumn} | ${data.groupParts.join(' | ')}` : data.valueColumn,
      valueColumn: data.valueColumn,
      groupParts: data.groupParts,
      max: stats.max,
      mean: stats.mean,
      last: stats.last,
      increase: stats.increase
    }
  }).sort((a, b) => b.max - a.max)
})

function isValueSeriesVisible(series: SeriesSummary, index: number): boolean {
  if (hiddenGroups.value.has(series.key)) return false
  return index < MAX_RENDERED_SERIES || explicitlyShownValueSeries.value.has(series.key)
}

const visibleValueSeries = computed(() => valueSeriesSummaries.value.filter((series, index) => isValueSeriesVisible(series, index)))
const maxUnstackedBarsPerBucket = computed(() => {
  const chartWidth = chartRef.value?.chart?.chartArea?.width || chartRef.value?.chart?.width || 1200
  const bucketCount = Math.max(1, chartBuckets.value.length)
  return Math.max(1, Math.floor(chartWidth / bucketCount / MIN_BAR_WIDTH_PX))
})
const unstackedBarSeriesKeysByBucket = computed(() => {
  const result = new Map<number, Set<string>>()
  if (!barChart.value || stacked.value) return result

  for (const bucket of chartBuckets.value) {
    const ranked = visibleValueSeries.value
      .map(series => {
        const groupKey = getGroupKey(series.groupParts)
        return {
          key: series.key,
          value: getValueForStats(bucket.valueGroups[series.valueColumn!]?.[groupKey]),
        }
      })
      .filter((entry): entry is { key: string; value: number } => entry.value !== null && Number.isFinite(entry.value))
      .sort((a, b) => b.value - a.value)
      .slice(0, maxUnstackedBarsPerBucket.value)
    result.set(bucket.time.getTime(), new Set(ranked.map(entry => entry.key)))
  }
  return result
})
const hasVisibleValueSeries = computed(() => visibleValueSeries.value.length > 0)
const totalSeriesCount = computed(() => countSeriesCount.value + visibleValueSeries.value.length + (showValueSum.value && hasVisibleValueSeries.value ? 1 : 0))
const allValueSeriesHidden = computed(() => valueSeriesSummaries.value.length > 0 && valueSeriesSummaries.value.every((series, index) => !isValueSeriesVisible(series, index)))
const legendColumnSelection = ref<string[] | undefined>(props.legendColumnsModel)
watch(() => props.legendColumnsModel, value => { legendColumnSelection.value = value })
const metricColumns = [
  { key: 'max', title: 'Max' }, { key: 'last', title: 'Last' },
  { key: 'mean', title: 'Mean' }, { key: 'increase', title: 'Increase' },
] as const
const groupLegendColumns = computed(() => effectiveGroupColumns.value.map((title, index) => ({
  title, index, key: `group:${index}` as const,
  varying: new Set(props.data.map(row => getStringValue(row, title))).size > 1,
})))
const legendColumnOptions = computed(() => [
  { key: 'name', title: 'Name' }, ...groupLegendColumns.value, ...metricColumns,
  ...(showPieCharts.value ? allPieLegendMetricColumns.value : []),
])
const selectedLegendColumns = computed({
  get: () => legendColumnSelection.value ?? [
    ...(effectiveValueColumns.value.length > 1 || (showPieCharts.value && !effectiveGroupColumns.value.length) ? ['name'] : []),
    ...groupLegendColumns.value.filter(column => column.varying).map(column => column.key), 'max', 'last',
    ...allPieLegendMetricColumns.value.map(column => column.key),
  ],
  set: (value: string[]) => {
    legendColumnSelection.value = value
    emit('update:legendColumns', value)
  },
})
const visibleLegendGroups = computed(() => groupLegendColumns.value.filter(column => selectedLegendColumns.value.includes(column.key)))
const visibleLegendMetrics = computed(() => metricColumns.filter(column => selectedLegendColumns.value.includes(column.key)))
const showLegendNameColumn = computed(() => selectedLegendColumns.value.includes('name'))
const legendResizableColumnKeys = computed<LegendColumnKey[]>(() => [
  ...(showLegendNameColumn.value ? ['name' as const] : []),
  ...visibleLegendGroups.value.map(column => column.key),
  ...visibleLegendMetrics.value.map(column => column.key),
])

function hideLegendColumn() {
  selectedLegendColumns.value = selectedLegendColumns.value.filter(key => key !== activeLegendFilterField.value)
  legendFilterPopoverRef.value?.hide()
}

function seriesTooltipLabel(series: SeriesSummary): string {
  const parts = groupLegendColumns.value.filter(column => column.varying).map(column => series.groupParts[column.index])
  if (effectiveValueColumns.value.length > 1) parts.unshift(series.valueColumn || '')
  return parts.filter(Boolean).join(' | ') || series.valueColumn || 'Value'
}

function getLegendColumnWidth(key: LegendColumnKey): number {
  return legendColumnWidths.value[key] ?? LEGEND_COLUMN_DEFAULT_WIDTHS[key] ?? 120
}

function getLegendColumnMinWidth(key: LegendColumnKey): number {
  return key.startsWith('group:') ? LEGEND_COLUMN_MIN_WIDTHS.group : LEGEND_COLUMN_MIN_WIDTHS[key] ?? 48
}

const legendTableWidth = computed(() => {
  const resizableWidth = legendResizableColumnKeys.value.reduce((sum, key) => sum + getLegendColumnWidth(key), 0)
  return LEGEND_VISIBILITY_COL_WIDTH + LEGEND_COLOR_COL_WIDTH + resizableWidth
})

const filteredLegendRows = computed<LegendRow[]>(() => {
  const rows = valueSeriesSummaries.value
    .map((series, originalIndex) => ({ series, originalIndex }))
    .filter(({ series }) => {
      if (showLegendNameColumn.value && !matchesLegendFilter('name', `${series.name} ${series.valueColumn || ''}`)) return false

      for (let index = 0; index < effectiveGroupColumns.value.length; index++) {
        if (!matchesLegendFilter(`group:${index}`, series.groupParts[index] || '')) return false
      }

      if (!matchesLegendMetricFilter('max', series.max)) return false
      if (!matchesLegendMetricFilter('mean', series.mean)) return false
      if (!matchesLegendMetricFilter('last', series.last)) return false
      if (!matchesLegendMetricFilter('increase', series.increase)) return false
      return true
    })

  const field = !showLegendNameColumn.value && legendSortField.value === 'name' ? 'max' : legendSortField.value
  const order = legendSortOrder.value
  return rows.sort((a, b) => compareLegendRows(a, b, field) * order)
})

const filteredPieLegendRows = computed<PieLegendTableRow[]>(() => {
  const metricKeys = new Set(pieLegendMetricColumns.value.map(column => column.key))
  const rows = pieLegendRows.value
    .map((row, originalIndex) => ({ row, originalIndex }))
    .filter(({ row }) => {
      if (showPieLegendNameColumn.value && !matchesLegendFilter('name', row.label)) return false

      for (let index = 0; index < effectiveGroupColumns.value.length; index++) {
        if (!matchesLegendFilter(`group:${index}`, row.groupParts[index] || '')) return false
      }

      for (const column of pieLegendMetricColumns.value) {
        if (!matchesLegendMetricFilter(column.key, row.values[column.key] || 0)) return false
      }
      return true
    })

  let field = legendSortField.value
  if (!showPieLegendNameColumn.value && field === 'name') field = pieLegendMetricColumns.value[0]?.key || 'name'
  if ((field === 'max' || field === 'mean' || field === 'last' || field === 'increase' || field.startsWith('pie:')) && !metricKeys.has(field)) {
    field = pieLegendMetricColumns.value[0]?.key || 'name'
  }
  const order = legendSortOrder.value
  return rows.sort((a, b) => comparePieLegendRows(a, b, field) * order)
})

function createLegendFilterQuery(field: LegendSortField): FieldQuery {
  return {
    field,
    query: '',
    isRegex: false,
    isExact: false,
    isNegate: false,
    isArray: false,
    isPattern: false,
    isDisabled: false,
    patternFields: []
  }
}

function getLegendFilterQuery(field: LegendSortField): FieldQuery {
  if (!legendFilterQueries.value[field]) {
    legendFilterQueries.value[field] = createLegendFilterQuery(field)
  }
  return legendFilterQueries.value[field]
}

const activeLegendFilterQuery = computed(() => getLegendFilterQuery(activeLegendFilterField.value))
const activeLegendFilterText = computed({
  get: () => {
    const query = activeLegendFilterQuery.value
    if (query.jsExpression) return query.jsExpression === 'true' ? '' : query.jsExpression
    return query.query || ''
  },
  set: (value: string) => {
    const query = activeLegendFilterQuery.value
    if (query.jsExpression) {
      query.jsExpression = value || 'true'
      query.query = ''
    } else {
      query.query = value
    }
  }
})
const activeLegendFilterIsJs = computed({
  get: () => !!activeLegendFilterQuery.value.jsExpression,
  set: (value: boolean) => {
    const query = activeLegendFilterQuery.value
    if (value) {
      query.jsExpression = query.query || 'true'
      query.query = ''
      query.isRegex = false
      query.isExact = false
      query.isNegate = false
      query.isArray = false
    } else {
      query.query = query.jsExpression === 'true' ? '' : query.jsExpression || query.query || ''
      query.jsExpression = undefined
    }
  }
})

function matchesLegendFilter(field: LegendSortField, value: string): boolean {
  return matchesLegendFilterValue(field, value, value)
}

function matchesLegendFilterValue(field: LegendSortField, displayValue: string, rawValue: unknown): boolean {
  const query = getLegendFilterQuery(field)
  if (query.isDisabled) return true

  if (query.jsExpression) {
    if (query.jsExpression === 'true') return true
    try {
      const filterFn = new Function('$', `return ${query.jsExpression}`) as (value: unknown) => boolean
      return !!filterFn(rawValue)
    } catch {
      return true
    }
  }

  if (!query.query) return true
  return matchFieldQuery(displayValue, query)
}

function matchesLegendMetricFilter(field: LegendSortField, value: number): boolean {
  return matchesLegendFilterValue(field, `${formatMetric(value)} ${String(value)}`, value)
}

function compareLegendRows(a: LegendRow, b: LegendRow, field: LegendSortField): number {
  if (field === 'max' || field === 'mean' || field === 'last' || field === 'increase') {
    const diff = a.series[field] - b.series[field]
    return diff === 0 ? a.originalIndex - b.originalIndex : diff
  }

  const aValue = field === 'name'
    ? a.series.name
    : a.series.groupParts[Number(field.split(':')[1])] || ''
  const bValue = field === 'name'
    ? b.series.name
    : b.series.groupParts[Number(field.split(':')[1])] || ''
  const diff = aValue.localeCompare(bValue, undefined, { numeric: true, sensitivity: 'base' })
  return diff === 0 ? a.originalIndex - b.originalIndex : diff
}

function comparePieLegendRows(a: PieLegendTableRow, b: PieLegendTableRow, field: LegendSortField): number {
  if (field.startsWith('pie:')) {
    const diff = (a.row.values[field] || 0) - (b.row.values[field] || 0)
    return diff === 0 ? a.originalIndex - b.originalIndex : diff
  }
  if (field === 'max') {
    const diff = (a.row.values[field] || 0) - (b.row.values[field] || 0)
    return diff === 0 ? a.originalIndex - b.originalIndex : diff
  }
  if (field === 'mean') {
    const diff = (a.row.values[field] || 0) - (b.row.values[field] || 0)
    return diff === 0 ? a.originalIndex - b.originalIndex : diff
  }

  const aValue = field === 'name'
    ? a.row.label
    : a.row.groupParts[Number(field.split(':')[1])] || ''
  const bValue = field === 'name'
    ? b.row.label
    : b.row.groupParts[Number(field.split(':')[1])] || ''
  const diff = aValue.localeCompare(bValue, undefined, { numeric: true, sensitivity: 'base' })
  return diff === 0 ? a.originalIndex - b.originalIndex : diff
}

function setLegendSort(field: LegendSortField) {
  scheduleChartAction(() => {
    if (legendSortField.value === field) {
      legendSortOrder.value = legendSortOrder.value === 1 ? -1 : 1
    } else {
      legendSortField.value = field
      legendSortOrder.value = field === 'max' || field === 'mean' || field === 'last' || field === 'increase' || field.startsWith('pie:') ? -1 : 1
    }
  })
}

function getLegendSortIcon(field: LegendSortField): string {
  if (legendSortField.value !== field) return 'pi pi-sort-alt'
  return legendSortOrder.value === 1 ? 'pi pi-sort-amount-up-alt' : 'pi pi-sort-amount-down'
}

function clearLegendFilters() {
  legendFilterQueries.value = {}
}

function isLegendFilterActive(field: LegendSortField): boolean {
  const query = legendFilterQueries.value[field]
  return (!!query?.query?.trim() || (!!query?.jsExpression && query.jsExpression !== 'true')) && !query.isDisabled
}

function hasLegendFilter(field: LegendSortField): boolean {
  const query = legendFilterQueries.value[field]
  return !!query?.query?.trim() || (!!query?.jsExpression && query.jsExpression !== 'true')
}

function isLegendFilterDisabled(field: LegendSortField): boolean {
  const query = legendFilterQueries.value[field]
  return (!!query?.query?.trim() || (!!query?.jsExpression && query.jsExpression !== 'true')) && !!query.isDisabled
}

function clearLegendFilter(field: LegendSortField) {
  legendFilterQueries.value[field] = createLegendFilterQuery(field)
}

function clearActiveLegendFilter() {
  clearLegendFilter(activeLegendFilterField.value)
}

function showLegendFilterPopover(event: Event, field: LegendSortField, title: string) {
  cancelLegendFilterHover()
  legendFilterPopoverRef.value?.hide()
  activeLegendFilterField.value = field
  activeLegendFilterTitle.value = title
  nextTick(() => {
    legendFilterPopoverRef.value?.show(event)
  })
}

function onLegendHeaderMouseEnter(event: MouseEvent, field: LegendSortField, title: string) {
  const targetElement = event.currentTarget as HTMLElement
  cancelLegendFilterHover()
  legendFilterHoverTimer = setTimeout(() => {
    const fakeEvent = {
      currentTarget: targetElement,
      target: targetElement,
      preventDefault: () => {},
      stopPropagation: () => {}
    }
    showLegendFilterPopover(fakeEvent as unknown as Event, field, title)
  }, 500)
}

function cancelLegendFilterHover() {
  if (legendFilterHoverTimer) {
    clearTimeout(legendFilterHoverTimer)
    legendFilterHoverTimer = null
  }
}

function onLegendFilterKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    legendFilterPopoverRef.value?.hide()
  }
}

function toggleMaximizedChart() {
  scheduleChartAction(() => {
    if (isMaximized.value) {
      isMaximized.value = false
      emit('update:showStatus', 'normal')
      emit('update:chartHeight', previousChartHeight.value ?? 250)
      previousChartHeight.value = null
      return
    }

    previousChartHeight.value = props.chartHeight ?? 250
    isMaximized.value = true
    emit('update:showStatus', 'maximized')
    emit('update:chartHeight', Math.max(400, window.innerHeight - 300))
  })
}

// Color palette for stacked bars
const colorPalette = [
  { bg: 'rgba(54, 162, 235, 0.6)', border: 'rgba(54, 162, 235, 1)' },
  { bg: 'rgba(255, 99, 132, 0.6)', border: 'rgba(255, 99, 132, 1)' },
  { bg: 'rgba(75, 192, 192, 0.6)', border: 'rgba(75, 192, 192, 1)' },
  { bg: 'rgba(255, 206, 86, 0.6)', border: 'rgba(255, 206, 86, 1)' },
  { bg: 'rgba(153, 102, 255, 0.6)', border: 'rgba(153, 102, 255, 1)' },
  { bg: 'rgba(255, 159, 64, 0.6)', border: 'rgba(255, 159, 64, 1)' },
  { bg: 'rgba(199, 199, 199, 0.6)', border: 'rgba(199, 199, 199, 1)' },
  { bg: 'rgba(83, 102, 255, 0.6)', border: 'rgba(83, 102, 255, 1)' },
  { bg: 'rgba(255, 99, 255, 0.6)', border: 'rgba(255, 99, 255, 1)' },
  { bg: 'rgba(99, 255, 132, 0.6)', border: 'rgba(99, 255, 132, 1)' },
]

type TimeUnit = ChartTimeUnit

// Get time unit for chart.js based on bucket size
function getTimeUnit(bucket: TimeBucket): TimeUnit {
  switch (bucket) {
    case 'second': return 'second'
    case 'minute': 
    case '5min':
    case '10min':
    case '30min':
      return 'minute'
    case 'hour': return 'hour'
    case 'day': return 'day'
    case 'week': return 'week'
    case 'month': return 'month'
    default: return 'minute'
  }
}

// Get step size for chart.js based on bucket size
function getStepSize(bucket: TimeBucket): number {
  switch (bucket) {
    case '5min': return 5
    case '10min': return 10
    case '30min': return 30
    default: return 1
  }
}

// Get bucket duration in milliseconds
function getBucketDuration(bucket: TimeBucket): number {
  switch (bucket) {
    case 'second': return 1000
    case 'minute': return 60 * 1000
    case '5min': return 5 * 60 * 1000
    case '10min': return 10 * 60 * 1000
    case '30min': return 30 * 60 * 1000
    case 'hour': return 60 * 60 * 1000
    case 'day': return 24 * 60 * 60 * 1000
    case 'week': return 7 * 24 * 60 * 60 * 1000
    case 'month': return 30 * 24 * 60 * 60 * 1000
    default: return 60 * 1000
  }
}

function getUnitDuration(unit: TimeUnit): number {
  switch (unit) {
    case 'second': return 1000
    case 'minute': return 60 * 1000
    case 'hour': return 60 * 60 * 1000
    case 'day': return 24 * 60 * 60 * 1000
    case 'week': return 7 * 24 * 60 * 60 * 1000
    case 'month': return 30 * 24 * 60 * 60 * 1000
  }
}

function getSeriesColor(series: SeriesSummary) {
  const groupIndex = paletteGroupKeys.value.get(getGroupKey(series.groupParts)) ?? 0
  const columnIndex = Math.max(0, effectiveValueColumns.value.indexOf(series.valueColumn || ''))
  const index = columnIndex * paletteGroupKeys.value.size + groupIndex
  return customizedColor(series.key, colorPalette[(index + 2) % colorPalette.length])
}

function getPieGroupColor(label: string) {
  const index = paletteGroupKeys.value.get(label) ?? 0
  return customizedColor(`pie:${label}`, colorPalette[index % colorPalette.length])
}

function setSeriesColor(key: string, color: string) {
  emit('update:seriesColors', { ...props.seriesColors, [key]: color })
}

function setThresholdColor(threshold: ChartThreshold, color: string) {
  emit('update:thresholds', (props.thresholds ?? []).map(item => item === threshold ? { ...item, color } : item))
}

function toggleThresholdVisibility(threshold: ChartThreshold) {
  emit('update:thresholds', (props.thresholds ?? []).map(item => item === threshold
    ? { ...item, visible: item.visible === false } : item))
}

function customizedColor(key: string, fallback: { bg: string; border: string }) {
  const color = props.seriesColors?.[key]
  return color ? { border: color, bg: /^#[0-9a-f]{6}$/i.test(color) ? `${color}66` : color } : fallback
}

function getPieData(title: string, valuesByLabel: Map<string, number>): ChartData<'pie'> {
  const rows = pieGroupLabels.value
    .map(label => ({ label, value: valuesByLabel.get(label) || 0 }))
    .filter(row => isPieSliceVisible(row.label) && Number.isFinite(row.value) && row.value > 0)
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }))

  return {
    labels: rows.map(row => row.label),
    datasets: [
      {
        label: title,
        data: rows.map(row => row.value),
        backgroundColor: rows.map(row => getPieGroupColor(row.label).bg),
        borderColor: rows.map(row => getPieGroupColor(row.label).border),
        borderWidth: 1
      }
    ]
  }
}

const pieChartConfigs = computed<PieChartConfig[]>(() => {
  const charts: PieChartConfig[] = []

  for (const source of pieChartSources.value) {
    const data = getPieData(source.title, source.valuesByLabel)
    const total = (data.datasets[0]?.data || []).reduce((sum, value) => sum + Number(value || 0), 0)
    if (total <= 0) continue
    charts.push({
      key: source.key,
      title: source.title,
      data,
      total,
    })
  }

  return charts
})

const pieOptions = computed<ChartOptions<'pie'>>(() => ({
  responsive: true,
  maintainAspectRatio: false,
  animation: false,
  plugins: {
    legend: {
      display: false
    },
    title: {
      display: false
    },
    tooltip: {
      backgroundColor: 'rgba(17, 24, 39, 0.82)',
      borderColor: 'rgba(255, 255, 255, 0.18)',
      borderWidth: 1,
      callbacks: {
        title: () => '',
        label: (item: any) => {
          const parts = String(item.label).split(' | ')
          const label = groupLegendColumns.value.filter(column => column.varying).map(column => parts[column.index]).join(' | ') || item.dataset.label
          const value = Number(item.raw || 0)
          const total = item.dataset.data.reduce((sum: number, next: number) => sum + Number(next || 0), 0)
          const percent = total > 0 ? ` (${((value / total) * 100).toFixed(1)}%)` : ''
          return `${label}: ${formatMetric(value)}${percent}`
        }
      }
    }
  }
}))

function getSafeTimeTickConfig(bucket: TimeBucket, range: { min?: number; max?: number }): { unit: TimeUnit; stepSize?: number } {
  const units: TimeUnit[] = ['second', 'minute', 'hour', 'day', 'week', 'month']
  const maxGeneratedTicks = 1000
  const rangeMs = range.min !== undefined && range.max !== undefined ? range.max - range.min : 0
  let unit = getTimeUnit(bucket)
  let stepSize = getStepSize(bucket)

  for (const candidate of units.slice(units.indexOf(unit))) {
    const candidateStep = candidate === unit ? stepSize : 1
    const tickCount = rangeMs / (getUnitDuration(candidate) * candidateStep)
    if (tickCount <= maxGeneratedTicks) {
      return { unit: candidate, stepSize: candidateStep }
    }
  }

  unit = 'month'
  stepSize = Math.max(1, Math.ceil(rangeMs / (getUnitDuration(unit) * maxGeneratedTicks)))
  return { unit, stepSize }
}

function getHighlightedTooltipDatasetIndex(chart: any): number | null {
  const value = chart?.$tdvHighlightedTooltipDatasetIndex
  return typeof value === 'number' ? value : null
}

function isHighlightedTooltipItem(item: any): boolean {
  const tooltipItemCount = item.chart?.tooltip?.dataPoints?.length || 0
  return tooltipItemCount > 1 && item.datasetIndex === getHighlightedTooltipDatasetIndex(item.chart)
}

function renderTimeSeriesTooltip({ chart, tooltip }: any) {
  const canvas = chart.canvas as HTMLCanvasElement | null
  if (!canvas) return

  let tooltipEl = chart.$tdvHtmlTooltip as HTMLElement | undefined
  if (!tooltipEl) {
    tooltipEl = document.createElement('div')
    tooltipEl.className = 'time-series-html-tooltip'
    document.body.appendChild(tooltipEl)
    chart.$tdvHtmlTooltip = tooltipEl
  }

  if (tooltip.opacity === 0) {
    tooltipEl.style.opacity = '0'
    return
  }

  tooltipEl.replaceChildren()

  if (tooltip.title?.length) {
    const title = document.createElement('div')
    title.className = 'time-series-tooltip-title'
    title.textContent = tooltip.title.join(' ')
    tooltipEl.appendChild(title)
  }

  const tooltipTimestamp = tooltip.dataPoints?.[0]?.parsed?.x
  if (typeof tooltipTimestamp === 'number' && Number.isFinite(tooltipTimestamp)) {
    const localTime = document.createElement('div')
    localTime.className = 'time-series-tooltip-local-time'
    localTime.textContent = formatLocalTooltipDateTime(tooltipTimestamp)
    tooltipEl.appendChild(localTime)
  }

  const body = document.createElement('div')
  body.className = 'time-series-tooltip-body'
  tooltip.dataPoints.forEach((item: any, index: number) => {
    const highlighted = isHighlightedTooltipItem(item)
    const row = document.createElement('div')
    row.className = 'time-series-tooltip-row'
    if (highlighted) row.classList.add('highlighted')

    const color = tooltip.labelColors?.[index]
    const swatch = document.createElement('span')
    swatch.className = 'time-series-tooltip-swatch'
    if (typeof color?.backgroundColor === 'string') swatch.style.backgroundColor = color.backgroundColor
    if (typeof color?.borderColor === 'string') swatch.style.borderColor = color.borderColor

    const label = document.createElement('span')
    label.className = 'time-series-tooltip-label'
    label.textContent = `${highlighted ? '▶ ' : ''}${getTooltipDatasetLabel(item.dataset)}`

    const value = document.createElement('strong')
    value.className = 'time-series-tooltip-value'
    value.textContent = item.formattedValue

    row.append(swatch, label, value)
    body.appendChild(row)
  })
  tooltipEl.appendChild(body)
  tooltipEl.style.opacity = '1'

  // caretX/caretY point to the active data element, which can be far from the
  // mouse vertically. Chart.js retains the actual event position separately.
  const pointer = tooltip._eventPosition
  const canvasBounds = canvas.getBoundingClientRect()
  const position = getHtmlTooltipPosition(
    { width: window.innerWidth, height: window.innerHeight },
    {
      x: canvasBounds.left + (pointer?.x ?? tooltip.caretX),
      y: canvasBounds.top + (pointer?.y ?? tooltip.caretY),
    },
    { width: tooltipEl.offsetWidth, height: tooltipEl.offsetHeight },
  )
  if (!position) return
  tooltipEl.style.left = `${position.left}px`
  tooltipEl.style.top = `${position.top}px`
}

// Calculate time range with padding to include edge data points
const timeRange = computed(() => {
  if (chartBuckets.value.length === 0) return { min: undefined, max: undefined }
  
  const times = chartBuckets.value.map(d => d.time.getTime())
  const minTime = Math.min(...times)
  const maxTime = Math.max(...times)
  const bucketDuration = getBucketDuration(bucketSize.value)
  
  return {
    min: minTime - bucketDuration,
    max: maxTime + bucketDuration
  }
})

const effectiveTimeRange = computed(() => {
  if (timeSelectionStart.value == null || timeSelectionEnd.value == null) {
    return timeRange.value
  }
  const start = Math.min(timeSelectionStart.value, timeSelectionEnd.value)
  const end = Math.max(timeSelectionStart.value, timeSelectionEnd.value)
  return {
    min: start,
    max: end
  }
})

// Chart.js data
const chartJsData = computed<ChartData<'bar'>>(() => {
  const datasets: any[] = []
  
  if (showCount.value) {
    if (groupedCountEnabled.value) {
      visibleCountGroupKeys.value.forEach((group, index) => {
        const color = colorPalette[(paletteGroupKeys.value.get(group) ?? 0) % colorPalette.length]
        const key = `count:${group}`
        datasets.push({
          label: group,
          tooltipLabel: groupLegendColumns.value.filter(column => column.varying).map(column => group.split(' | ')[column.index]).join(' | ') || 'Row Count',
          data: chartBuckets.value.map(d => ({ x: d.time.getTime(), y: d.countGroups[group] || 0 })),
          backgroundColor: color.bg,
          borderColor: color.border,
          borderWidth: 1,
          yAxisID: 'y',
          stack: 'stack0',
          seriesKey: key
        })
      })
    } else {
      datasets.push({
        label: 'Row Count',
        data: chartBuckets.value.map(d => ({ x: d.time.getTime(), y: d.count })),
        backgroundColor: 'rgba(54, 162, 235, 0.6)',
        borderColor: 'rgba(54, 162, 235, 1)',
        borderWidth: 1,
        yAxisID: 'y',
        seriesKey: 'count:All'
      })
    }    
  }
  
  visibleValueSeries.value.forEach((series, index) => {
    const color = getSeriesColor(series)
    datasets.push({
      label: `${valueAgg.value.toUpperCase()} ${series.name}`,
      tooltipLabel: seriesTooltipLabel(series),
      data: chartBuckets.value.map(bucket => {
        if (barChart.value && !stacked.value && !unstackedBarSeriesKeysByBucket.value.get(bucket.time.getTime())?.has(series.key)) {
          return { x: bucket.time.getTime(), y: null }
        }
        const groupKey = getGroupKey(series.groupParts)
        const value = getValueForStats(bucket.valueGroups[series.valueColumn!]?.[groupKey])
        return { x: bucket.time.getTime(), y: value }
      }),
      type: barChart.value ? 'bar' as const : 'line' as const,
      // Connect observations across missing buckets without filling their values.
      spanGaps: true,
      borderColor: color.border,
      backgroundColor: color.bg,
      hoverBackgroundColor: color.bg,
      hoverBorderColor: color.border,
      borderWidth: 2,
      pointRadius: 2,
      pointBackgroundColor: color.border,
      pointBorderColor: color.border,
      pointHoverBackgroundColor: color.border,
      pointHoverBorderColor: color.border,
      yAxisID: 'y1',
      seriesKey: series.key,
      seriesKind: 'value',
      tension: 0.1,
      fill: stacked.value,
      stack: stacked.value ? 'value-stack' : undefined,
      // Let Chart.js fill available category space; skipNull keeps sparse groups wide.
      categoryPercentage: barChart.value ? 0.9 : undefined,
      barPercentage: barChart.value ? 0.95 : undefined,
      skipNull: barChart.value && !stacked.value
    })
  })

  if (showValueSum.value && visibleValueSeries.value.length > 0) {
    datasets.push({
      label: `SUM visible ${valueAgg.value.toUpperCase()}`,
      tooltipLabel: 'SUM visible',
      data: chartBuckets.value.map(bucket => {
        let sum = 0
        let count = 0
        for (const series of visibleValueSeries.value) {
          const groupKey = getGroupKey(series.groupParts)
          const value = getValueForStats(bucket.valueGroups[series.valueColumn!]?.[groupKey])
          if (value === null || !Number.isFinite(value)) continue
          sum += value
          count++
        }
        return { x: bucket.time.getTime(), y: count > 0 ? sum : null }
      }),
      type: 'line' as const,
      spanGaps: true,
      borderColor: 'rgba(17, 24, 39, 1)',
      backgroundColor: 'rgba(17, 24, 39, 0.14)',
      borderWidth: 3,
      pointRadius: 0,
      yAxisID: 'y1',
      seriesKey: 'value-sum:visible',
      seriesKind: 'value-sum',
      tension: 0.1
    })
  }
  
  return { datasets }
})

// Chart.js options
const chartOptions = computed<ChartOptions<'bar'>>(() => {
  const isStacked = !!(showCount.value && groupedCountEnabled.value && visibleCountGroupKeys.value.length > 0)
  const isValueStacked = stacked.value && visibleValueSeries.value.length > 0
  const tickConfig = getSafeTimeTickConfig(bucketSize.value, effectiveTimeRange.value)
  const themeColors = chartThemeColors.value
  
  const options: ChartOptions<'bar'> = {
    responsive: true,
    maintainAspectRatio: false,
    // Normal updates refresh Chart.js shared point/bar styles; animation stays off.
    animation: false,
    parsing: false,
    normalized: true,
    interaction: {
      mode: totalSeriesCount.value > TOOLTIP_SINGLE_SERIES_THRESHOLD ? 'nearest' : 'index',
      intersect: false
    },
    transitions: {
      active: {
        animation: {
          duration: 0
        }
      },
      resize: {
        animation: {
          duration: 0
        }
      },
      show: {
        animations: {
          x: { duration: 0 },
          y: { duration: 0 }
        }
      },
      hide: {
        animations: {
          x: { duration: 0 },
          y: { duration: 0 }
        }
      }
    },
    onHover: (event: any, _elements: any[], chart: any) => {
      const nativeEvent = event?.native
      const nearest = nativeEvent
        ? chart.getElementsAtEventForMode(nativeEvent, 'nearest', { intersect: false }, false)
        : []
      const nextDatasetIndex = nearest[0]?.datasetIndex ?? null

      if (chart.$tdvHighlightedTooltipDatasetIndex !== nextDatasetIndex) {
        chart.$tdvHighlightedTooltipDatasetIndex = nextDatasetIndex
        chart.update()
      }
    },
    plugins: {
      legend: {
        display: false,
        position: 'top',
        labels: {
          filter: (item: any, data: any) => {
            const dataset = data.datasets[item.datasetIndex] as any
            return dataset?.seriesKind !== 'value' && dataset?.seriesKind !== 'value-sum'
          }
        }
      },
      title: {
        display: false
      },
      tooltip: {
        enabled: false,
        external: renderTimeSeriesTooltip,
        backgroundColor: 'rgba(17, 24, 39, 0.6)',
        borderColor: 'rgba(255, 255, 255, 0.18)',
        borderWidth: 1,
        callbacks: {
          title: (items: any[]) => {
            const x = items[0]?.parsed?.x
            if (typeof x !== 'number') return ''
            return formatDateLikeOriginal(new Date(x), timeColumnFormat.value)
          },
          label: (item: any) => {
            const datasetLabel = getTooltipDatasetLabel(item.dataset)
            const label = datasetLabel ? `${datasetLabel}: ` : ''
            const marker = isHighlightedTooltipItem(item) ? '▶ ' : ''
            return `${marker}${label}${item.formattedValue}`
          },
          labelTextColor: (item: any) => {
            return isHighlightedTooltipItem(item) ? '#ffffff' : 'rgba(255, 255, 255, 0.72)'
          },
          labelColor: (item: any) => {
            const dataset = item.dataset || {}
            const highlighted = isHighlightedTooltipItem(item)
            return {
              borderColor: highlighted ? '#ffffff' : dataset.borderColor,
              backgroundColor: dataset.backgroundColor || dataset.borderColor,
              borderWidth: highlighted ? 3 : 1,
              borderRadius: 2
            }
          }
        }
      }
    },
    scales: {
      x: {
        type: 'time',
        offset: false,
        stacked: isStacked || isValueStacked,
        min: effectiveTimeRange.value.min,
        max: effectiveTimeRange.value.max,
        time: {
          unit: tickConfig.unit,
          displayFormats: {
            second: 'HH:mm:ss',
            minute: 'HH:mm',
            hour: 'MMM d HH:mm',
            day: 'MMM d',
            week: 'MMM d',
            month: 'MMM yyyy'
          }
        },
        ticks: {
          color: themeColors.text,
          source: 'auto',
          autoSkip: true,
          major: {
            enabled: isTimeUnitFinerThanDay(tickConfig.unit)
          },
          maxRotation: 45,
          stepSize: tickConfig.stepSize
        },
        grid: {
          offset: false,
          color: (context: ScriptableScaleContext) => {
            return isTimeUnitFinerThanDay(tickConfig.unit) && context.tick?.major
              ? themeColors.dayGrid
              : themeColors.grid
          }
        },
        border: {
          color: themeColors.axisBorder
        },
        afterBuildTicks: (axis) => {
          if (!isTimeUnitFinerThanDay(tickConfig.unit)) return
          if (typeof axis.min !== 'number' || typeof axis.max !== 'number') return
          const timeScale = axis as TimeScale & { _adapter: ChartCalendarAdapter }
          const ticks = getAdapterGridTicks(axis.min, axis.max, tickConfig.unit, tickConfig.stepSize ?? 1, timeScale._adapter)
          if (ticks.length > 0) axis.ticks = ticks
        }
      },
    }
  }

  if (showCount.value) {
    ;(options.scales as any).y = {
        type: 'linear',
        display: true,
        position: 'left',
        title: {
          display: true,
          text: 'Row Count',
          color: themeColors.text
        },
        ticks: {
          color: themeColors.text
        },
        beginAtZero: true,
        stacked: isStacked,
        grid: {
          color: themeColors.grid
        },
        border: {
          color: themeColors.axisBorder
        }
    }
  }
  
  if (effectiveValueColumns.value.length > 0) {
    const hasCustomMin = typeof valueAxisMin.value === 'number' && Number.isFinite(valueAxisMin.value)
    const hasCustomMax = typeof valueAxisMax.value === 'number' && Number.isFinite(valueAxisMax.value)
    ;(options.scales as any).y1 = {
      beginAtZero: isValueStacked,
      min: hasCustomMin ? valueAxisMin.value : undefined,
      max: hasCustomMax ? valueAxisMax.value : undefined,
      suggestedMax: hasCustomMax
        ? undefined
        : activeThresholds.value.length
          ? Math.max(...activeThresholds.value.map(t => t.value + Math.abs(t.value) * 0.05 + 1))
          : undefined,
      suggestedMin: hasCustomMin
        ? undefined
        : activeThresholds.value.length
          ? Math.min(...activeThresholds.value.map(t => t.value))
          : undefined,
      type: 'linear',
      display: true,
      position: 'right',
      title: {
        display: true,
        text: valueAgg.value.toUpperCase(),
        color: themeColors.text
      },
      ticks: {
        color: themeColors.text
      },
      grid: {
        drawOnChartArea: !showCount.value,
        color: themeColors.grid
      },
      border: {
        color: themeColors.axisBorder
      },
      stacked: isValueStacked
    }
  }
  
  return options
})

// Bucket options for dropdown
const bucketOptions = [
  { label: 'Second', value: 'second' },
  { label: 'Minute', value: 'minute' },
  { label: '5 Minutes', value: '5min' },
  { label: '10 Minutes', value: '10min' },
  { label: '30 Minutes', value: '30min' },
  { label: 'Hour', value: 'hour' },
  { label: 'Day', value: 'day' },
  { label: 'Week', value: 'week' },
  { label: 'Month', value: 'month' }
]

const valueAggOptions: { label: string; value: ValueAggregation }[] = [
  { label: 'Sum', value: 'sum' },
  { label: 'Avg', value: 'avg' },
  { label: 'Max', value: 'max' }
]

const pieChartsPerRowOptions = [
  { label: '1', value: 1 },
  { label: '2', value: 2 },
  { label: '3', value: 3 },
  { label: '4', value: 4 },
  { label: '5', value: 5 },
  { label: '6', value: 6 },
]

function updateTimeColumn(value: string | null) {
  scheduleChartAction(() => {
    timeColumn.value = value ?? ''
  })
}

function updateBucketSize(value: TimeBucket) {
  scheduleChartAction(() => {
    autoDetectBucket.value = false
    bucketSize.value = value
  })
}

function updateGroupColumns(value: string[] | null) {
  scheduleChartAction(() => {
    groupColumns.value = value ? [...value] : []
  })
}

function updateValueColumns(value: string[] | null) {
  autoDetectValueColumn.value = false
  scheduleChartAction(() => {
    valueColumns.value = value ? [...value] : []
  })
}

function updateValueAggregation(value: ValueAggregation) {
  scheduleChartAction(() => {
    valueAgg.value = value
  })
}

function updateBooleanChartOption(target: 'count' | 'sum' | 'stack' | 'bar' | 'pie', value: boolean) {
  scheduleChartAction(() => {
    if (target === 'count') showCount.value = value
    else if (target === 'sum') showValueSum.value = value
    else if (target === 'stack') stacked.value = value
    else if (target === 'bar') barChart.value = value
    else pieChartsControl.value = value
  })
}

function updatePieChartsPerRow(value: number) {
  scheduleChartAction(() => {
    pieChartsPerRow.value = value
  })
}

function formatMetric(value: number): string {
  if (!Number.isFinite(value)) return ''
  return Math.abs(value) >= 1000 ? value.toLocaleString(undefined, { maximumFractionDigits: 1 }) : value.toLocaleString(undefined, { maximumFractionDigits: 3 })
}

function toggleSeriesVisibility(series: SeriesSummary, index: number) {
  scheduleChartAction(() => {
    const next = new Set(hiddenGroups.value)
    const nextExplicitlyShown = new Set(explicitlyShownValueSeries.value)

    if (isValueSeriesVisible(series, index)) {
      next.add(series.key)
      nextExplicitlyShown.delete(series.key)
    } else {
      next.delete(series.key)
      if (index >= MAX_RENDERED_SERIES) nextExplicitlyShown.add(series.key)
    }

    hiddenGroups.value = next
    explicitlyShownValueSeries.value = nextExplicitlyShown
  })
}

function toggleAllValueSeries() {
  scheduleChartAction(() => {
    const next = new Set(hiddenGroups.value)
    const nextExplicitlyShown = new Set<string>()

    if (allValueSeriesHidden.value) {
      filteredLegendRows.value.forEach(({ series, originalIndex }) => {
        next.delete(series.key)
        if (originalIndex >= MAX_RENDERED_SERIES) nextExplicitlyShown.add(series.key)
      })
    } else {
      for (const series of valueSeriesSummaries.value) next.add(series.key)
    }

    hiddenGroups.value = next
    explicitlyShownValueSeries.value = nextExplicitlyShown
  })
}

function togglePieSliceVisibility(label: string) {
  scheduleChartAction(() => {
    const next = new Set(hiddenGroups.value)
    const key = getPieHiddenKey(label)

    if (next.has(key)) {
      next.delete(key)
    } else {
      next.add(key)
    }

    hiddenGroups.value = next
  })
}

function toggleAllPieSlices() {
  scheduleChartAction(() => {
    const next = new Set(hiddenGroups.value)

    if (allPieSlicesHidden.value) {
      for (const row of pieLegendRows.value) next.delete(getPieHiddenKey(row.label))
    } else {
      for (const row of pieLegendRows.value) next.add(getPieHiddenKey(row.label))
    }

    hiddenGroups.value = next
  })
}

function startLegendResize(event: MouseEvent) {
  const dividerRect = (event.currentTarget as HTMLElement | null)?.getBoundingClientRect()
  const chartRect = chartRef.value?.chart?.canvas?.getBoundingClientRect()
  const dividerRight = dividerRect?.right ?? chartRect?.right
  if (dividerRight == null) return
  legendResizeRight.value = dividerRight + legendWidth.value
  isResizingLegend.value = true
  window.addEventListener('mousemove', updateLegendResize)
  window.addEventListener('mouseup', stopLegendResize)
  event.preventDefault()
}

function updateLegendResize(event: MouseEvent) {
  if (!isResizingLegend.value) return
  pendingResizeClientX = event.clientX
  if (resizeTimer) return
  resizeTimer = setTimeout(() => {
    resizeTimer = null
    if (pendingResizeClientX == null) return
    legendWidth.value = Math.max(220, legendResizeRight.value - pendingResizeClientX)
  }, 32)
}

function stopLegendResize() {
  if (pendingResizeClientX != null) {
    legendWidth.value = Math.max(220, legendResizeRight.value - pendingResizeClientX)
    pendingResizeClientX = null
  }
  if (resizeTimer) {
    clearTimeout(resizeTimer)
    resizeTimer = null
  }
  isResizingLegend.value = false
  window.removeEventListener('mousemove', updateLegendResize)
  window.removeEventListener('mouseup', stopLegendResize)
}

function startLegendColumnResize(event: MouseEvent, key: LegendColumnKey) {
  resizingLegendColumnKey = key
  legendColumnResizeStartX = event.clientX
  legendColumnResizeStartWidth = getLegendColumnWidth(key)
  window.addEventListener('mousemove', updateLegendColumnResize)
  window.addEventListener('mouseup', stopLegendColumnResize)
  event.preventDefault()
  event.stopPropagation()
}

function updateLegendColumnResize(event: MouseEvent) {
  if (!resizingLegendColumnKey) return
  const minWidth = getLegendColumnMinWidth(resizingLegendColumnKey)
  const width = Math.max(minWidth, legendColumnResizeStartWidth + event.clientX - legendColumnResizeStartX)
  legendColumnWidths.value = {
    ...legendColumnWidths.value,
    [resizingLegendColumnKey]: Math.round(width),
  }
}

function stopLegendColumnResize() {
  resizingLegendColumnKey = null
  window.removeEventListener('mousemove', updateLegendColumnResize)
  window.removeEventListener('mouseup', stopLegendColumnResize)
}

function getChartTimeFromClientX(clientX: number): number | null {
  const chart = chartRef.value?.chart
  const xScale = chart?.scales?.x
  const canvas: HTMLCanvasElement | undefined = chart?.canvas
  if (!xScale || !canvas) return null

  const rect = canvas.getBoundingClientRect()
  const pixelInCanvas = clientX - rect.left
  const clampedPixel = Math.max(xScale.left, Math.min(xScale.right, pixelInCanvas))
  const value = xScale.getValueForPixel(clampedPixel)
  if (typeof value === 'number' && !Number.isNaN(value)) return value
  if (value instanceof Date) return value.getTime()
  return null
}

function resetTimeSelection() {
  timeSelectionStart.value = null
  timeSelectionEnd.value = null
}

const hasTimeSelection = computed(() => timeSelectionStart.value != null && timeSelectionEnd.value != null)

const originalTimeExtent = computed(() => {
  if (!timeColumn.value) return null
  const rows = props.originalData ?? props.data
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const row of rows) {
    const date = tryParseDate(getCellAnyValue(row, timeColumn.value))
    if (!date) continue
    const time = date.getTime()
    min = Math.min(min, time)
    max = Math.max(max, time)
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null
})

function pageTimeSelection(direction: -1 | 1) {
  if (timeSelectionStart.value == null || timeSelectionEnd.value == null) return
  const start = Math.min(timeSelectionStart.value, timeSelectionEnd.value)
  const end = Math.max(timeSelectionStart.value, timeSelectionEnd.value)
  const duration = end - start
  if (duration <= 0) return

  let nextStart = start + direction * duration / 2
  let nextEnd = end + direction * duration / 2
  const extent = originalTimeExtent.value
  if (extent) {
    if (nextStart < extent.min) {
      nextEnd += extent.min - nextStart
      nextStart = extent.min
    }
    if (nextEnd > extent.max) {
      nextStart -= nextEnd - extent.max
      nextEnd = extent.max
    }
    nextStart = Math.max(extent.min, nextStart)
    nextEnd = Math.min(extent.max, nextEnd)
  }
  if (!hasOriginalDataInRange(nextStart, nextEnd)) return
  timeSelectionStart.value = nextStart
  timeSelectionEnd.value = nextEnd
}

function onTimeSelectionKeydown(event: KeyboardEvent) {
  if (!hasTimeSelection.value || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return

  if (event.key === 'Escape') {
    scheduleChartAction(resetTimeSelection)
  } else if (event.key === 'ArrowLeft') {
    scheduleChartAction(() => pageTimeSelection(-1))
  } else if (event.key === 'ArrowRight') {
    scheduleChartAction(() => pageTimeSelection(1))
  } else {
    return
  }

  event.preventDefault()
  event.stopPropagation()
}

function hasOriginalDataInRange(startMs: number, endMs: number): boolean {
  if (!timeColumn.value) return false
  const rows = props.originalData ?? props.data
  return rows.some(row => {
    const date = tryParseDate(getCellAnyValue(row, timeColumn.value))
    if (!date) return false
    const time = date.getTime()
    return time >= startMs && time <= endMs
  })
}

const dragOverlayStyle = computed(() => {
  if (!isDraggingSelection.value) return { display: 'none' }
  const left = Math.min(dragStartClientX.value, dragCurrentClientX.value)
  const width = Math.abs(dragCurrentClientX.value - dragStartClientX.value)
  return {
    left: `${left}px`,
    width: `${width}px`
  }
})

const persistentSelectionStyle = computed(() => {
  // Keep the selection out of the Y-axis while retaining the same vertical
  // coverage used during drag selection, including the X-axis area.
  if (!hasTimeSelection.value) return { display: 'none' }
  chartAreaVersion.value
  const area = chartRef.value?.chart?.chartArea
  const canvas = chartRef.value?.chart?.canvas as HTMLCanvasElement | undefined
  const container = chartContainerRef.value
  if (!area || !canvas || !container) return {}
  const canvasRect = canvas.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  const canvasOffsetLeft = canvasRect.left - containerRect.left
  return {
    left: `${canvasOffsetLeft + area.left}px`,
    width: `${area.right - area.left}px`,
  }
})

function startTimeSelectionDrag(event: MouseEvent) {
  if (event.target instanceof HTMLElement && event.target.closest('.selection-actions')) return
  if (event.button !== 0 || !timeColumn.value || chartBuckets.value.length === 0) return
  const chart = chartRef.value?.chart
  const canvas: HTMLCanvasElement | undefined = chart?.canvas
  const chartArea = chart?.chartArea
  if (!canvas || !chartArea) return

  const rect = canvas.getBoundingClientRect()
  const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left))
  const y = Math.max(0, Math.min(rect.height, event.clientY - rect.top))

  // Only start drag inside the plot area; legend/title clicks should be ignored.
  if (x < chartArea.left || x > chartArea.right || y < chartArea.top || y > chartArea.bottom) {
    return
  }

  dragStartClientX.value = x
  dragCurrentClientX.value = dragStartClientX.value
  isDraggingSelection.value = true

  window.addEventListener('mousemove', updateTimeSelectionDrag)
  window.addEventListener('mouseup', endTimeSelectionDrag)
  event.preventDefault()
}

function updateTimeSelectionDrag(event: MouseEvent) {
  if (!isDraggingSelection.value) return
  const chart = chartRef.value?.chart
  const canvas: HTMLCanvasElement | undefined = chart?.canvas
  if (!canvas) return

  const rect = canvas.getBoundingClientRect()
  dragCurrentClientX.value = Math.max(0, Math.min(rect.width, event.clientX - rect.left))
}

function endTimeSelectionDrag() {
  if (!isDraggingSelection.value) return
  isDraggingSelection.value = false

  window.removeEventListener('mousemove', updateTimeSelectionDrag)
  window.removeEventListener('mouseup', endTimeSelectionDrag)

  const rectLeft = chartRef.value?.chart?.canvas?.getBoundingClientRect().left
  if (rectLeft == null) return

  const startMs = getChartTimeFromClientX(dragStartClientX.value + rectLeft)
  const endMs = getChartTimeFromClientX(dragCurrentClientX.value + rectLeft)

  if (startMs == null || endMs == null || startMs === endMs) return
  if (!hasOriginalDataInRange(Math.min(startMs, endMs), Math.max(startMs, endMs))) return
  timeSelectionStart.value = Math.min(startMs, endMs)
  timeSelectionEnd.value = Math.max(startMs, endMs)
  nextTick(() => chartContainerRef.value?.focus({ preventScroll: true }))
}

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
  if (resizeTimer) clearTimeout(resizeTimer)
  if (legendFilterHoverTimer) clearTimeout(legendFilterHoverTimer)
  for (const timer of chartProcessingTimers) clearTimeout(timer)
  for (const frameId of chartActionFrameIds) cancelAnimationFrame(frameId)
  if (selectionOverlaySyncFrame != null) cancelAnimationFrame(selectionOverlaySyncFrame)
  chartProcessingTimers.clear()
  chartActionFrameIds.clear()
  pendingChartActions = []
  window.removeEventListener('mousemove', updateTimeSelectionDrag)
  window.removeEventListener('mouseup', endTimeSelectionDrag)
  window.removeEventListener('mousemove', updateLegendResize)
  window.removeEventListener('mouseup', stopLegendResize)
  window.removeEventListener('mousemove', updateLegendColumnResize)
  window.removeEventListener('mouseup', stopLegendColumnResize)
  chartRef.value?.chart?.$tdvHtmlTooltip?.remove()
  chartResizeObserver?.disconnect()
})

onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || !chartContainerRef.value) return
  chartResizeObserver = new ResizeObserver(() => {
    scheduleSelectionOverlaySync()
  })
  chartResizeObserver.observe(chartContainerRef.value)
})
</script>

<template>
  <div class="time-series-chart">
    <div class="chart-controls">
      <div class="control-group">
        <label>Time Column:</label>
        <Select
          :model-value="timeColumn"
          @update:model-value="updateTimeColumn"
          :options="timeColumns"
          placeholder="Select time column"
          class="control-select"
          showClear
        />
      </div>
      
      <div class="control-group">
        <label>Aggregation:</label>
        <Select
          :model-value="bucketSize"
          @update:model-value="updateBucketSize"
          :options="bucketOptions"
          optionLabel="label"
          optionValue="value"
          scrollHeight="22rem"
          class="control-select"
        />
      </div>
      
      <div class="control-group">
        <label>Group By:</label>
        <MultiSelect
          :model-value="groupColumns"
          @update:model-value="updateGroupColumns"
          :options="groupMultiSelectOptions"
          optionLabel="label"
          optionValue="value"
          placeholder="None"
          class="control-select multi-control"
          display="chip"
          :maxSelectedLabels="2"
        />
      </div>
      
      <div class="control-group">
        <label>Values:</label>
        <MultiSelect
          :model-value="valueColumns"
          @update:model-value="updateValueColumns"
          :options="numericColumns"
          placeholder="None"
          class="control-select multi-control"
          display="chip"
          :maxSelectedLabels="2"
        />
      </div>

      <div class="control-group">
        <label>Value Agg:</label>
        <Select
          :model-value="valueAgg"
          @update:model-value="updateValueAggregation"
          :options="valueAggOptions"
          optionLabel="label"
          optionValue="value"
          class="control-select agg-select"
        />
      </div>

      <label class="control-group toggle-control">
        <span>Count</span>
        <ToggleSwitch :model-value="showCount" @update:model-value="updateBooleanChartOption('count', $event)" aria-label="Toggle count" />
      </label>

      <label class="control-group toggle-control">
        <span>Sum</span>
        <ToggleSwitch :model-value="showValueSum" @update:model-value="updateBooleanChartOption('sum', $event)" :disabled="valueColumns.length === 0 || stacked" aria-label="Toggle sum" />
      </label>

      <label class="control-group toggle-control">
        <span>Stack</span>
        <ToggleSwitch :model-value="stacked" @update:model-value="updateBooleanChartOption('stack', $event)" :disabled="valueColumns.length === 0" aria-label="Toggle stacked chart" />
      </label>

      <label class="control-group toggle-control">
        <span>Bar</span>
        <ToggleSwitch :model-value="barChart" @update:model-value="updateBooleanChartOption('bar', $event)" :disabled="valueColumns.length === 0" aria-label="Toggle bar chart" />
      </label>

      <label class="control-group toggle-control">
        <span>Pie</span>
        <ToggleSwitch :model-value="pieChartsControl" @update:model-value="updateBooleanChartOption('pie', $event)" :disabled="!hasUsableTimeSeriesAxis" aria-label="Toggle pie charts" />
      </label>

      <div v-if="renderPieCharts" class="control-group">
        <label>Per Row:</label>
        <Select
          :model-value="pieChartsPerRow"
          @update:model-value="updatePieChartsPerRow"
          :options="pieChartsPerRowOptions"
          optionLabel="label"
          optionValue="value"
          class="control-select per-row-select"
        />
      </div>

      <div class="chart-actions">
        <ChartSettings :columns="legendColumnOptions" :selected-columns="selectedLegendColumns"
          :thresholds="props.thresholds ?? []" :value-axis-min="valueAxisMin" :value-axis-max="valueAxisMax"
          @update:columns="selectedLegendColumns = $event"
          @update:thresholds="emit('update:thresholds', $event)"
          @update:value-axis-min="valueAxisMin = $event"
          @update:value-axis-max="valueAxisMax = $event" />
        <Button
          :icon="isMaximized ? 'pi pi-window-minimize' : 'pi pi-window-maximize'"
          text
          severity="secondary"
          @click="toggleMaximizedChart"
          v-tooltip.top="isMaximized ? 'Minimize chart' : 'Maximize chart'"
        />
        <Button
          icon="pi pi-times"
          text
          severity="secondary"
          @click="emit('close')"
          v-tooltip.top="'Close chart'"
        />
      </div>
    </div>
    
    <div
      class="chart-layout"
      :class="{ maximized: isMaximized, 'with-pie': renderPieCharts, 'with-time-series': renderTimeSeriesChart }"
      :style="chartLayoutStyle"
      v-if="chartHasData"
    >
      <div v-if="renderTimeSeriesChart" class="time-series-row">
        <div
          ref="chartContainerRef"
          class="chart-container"
          tabindex="0"
          aria-label="Time series chart"
          :aria-busy="isChartProcessing"
          @mousedown.capture="startTimeSelectionDrag"
          @keydown="onTimeSelectionKeydown"
        >
          <Bar
            ref="chartRef"
            :data="chartJsData"
            :options="chartOptions"
            :plugins="[timeGridPlugin, thresholdPlugin, crosshairPlugin, selectionOverlaySyncPlugin]"
            dataset-id-key="seriesKey"
          />
          <div v-if="isDraggingSelection" class="selection-overlay" :style="dragOverlayStyle" />
          <div v-else-if="hasTimeSelection" class="selection-overlay persistent-selection" :style="persistentSelectionStyle">
            <div v-show="!isChartProcessing" class="selection-actions" @mousedown.stop>
              <Button
                icon="pi pi-angle-double-left"
                rounded
                outlined
                severity="secondary"
                @click.stop="scheduleChartAction(() => pageTimeSelection(-1))"
                v-tooltip.top="'Page left by half a page'"
                aria-label="Page selection left"
              />
              <Button
                icon="pi pi-times"
                rounded
                outlined
                severity="secondary"
                @click.stop="scheduleChartAction(resetTimeSelection)"
                v-tooltip.top="'Cancel selection'"
                aria-label="Cancel selection"
              />
              <Button
                icon="pi pi-angle-double-right"
                rounded
                outlined
                severity="secondary"
                @click.stop="scheduleChartAction(() => pageTimeSelection(1))"
                v-tooltip.top="'Page right by half a page'"
                aria-label="Page selection right"
              />
            </div>
          </div>
          <div
            v-if="isChartProcessing"
            class="chart-processing-indicator"
            role="status"
            aria-label="Rendering chart"
          >
            <i class="pi pi-spinner pi-spin" aria-hidden="true" />
          </div>
        </div>

        <div
          v-if="valueColumns.length > 0"
          class="legend-divider"
          :class="{ resizing: isResizingLegend }"
          @mousedown="startLegendResize"
        />

        <aside
          v-if="valueColumns.length > 0"
          class="value-legend"
          :style="{ width: `${legendWidth}px` }"
        >
          <div class="legend-series-scroll">
          <table :style="{ minWidth: `${legendTableWidth}px` }">
            <colgroup>
              <col :style="{ width: `${LEGEND_VISIBILITY_COL_WIDTH}px` }" />
              <col :style="{ width: `${LEGEND_COLOR_COL_WIDTH}px` }" />
              <col v-if="showLegendNameColumn" :style="{ width: `${getLegendColumnWidth('name')}px` }" />
              <col
                v-for="{ index: groupIndex } in visibleLegendGroups"
                :key="`group-col:${groupIndex}`"
                :style="{ width: `${getLegendColumnWidth(`group:${groupIndex}`)}px` }"
              />
              <col v-for="column in visibleLegendMetrics" :key="column.key" :style="{ width: `${getLegendColumnWidth(column.key)}px` }" />
            </colgroup>
            <thead>
              <tr>
                <th class="visibility-col">
                  <Button
                    :icon="allValueSeriesHidden ? 'pi pi-eye' : 'pi pi-eye-slash'"
                    text
                    size="small"
                    severity="secondary"
                    @click="toggleAllValueSeries"
                    v-tooltip.top="allValueSeriesHidden ? 'Show matching value series' : 'Hide all value series'"
                  />
                </th>
                <th class="color-col"></th>
                <th
                  v-if="showLegendNameColumn"
                  class="legend-filterable-header legend-resizable-header"
                  @mouseenter="onLegendHeaderMouseEnter($event, 'name', 'Name')"
                  @mouseleave="cancelLegendFilterHover"
                >
                  <div class="legend-header-content">
                    <button
                      type="button"
                      class="legend-sort-button"
                      :class="{ 'has-filter': isLegendFilterActive('name'), 'has-disabled-filter': isLegendFilterDisabled('name') }"
                      @click="setLegendSort('name')"
                    >
                      <span>Name</span>
                      <i :class="getLegendSortIcon('name')"></i>
                    </button>
                    <i
                      class="pi pi-filter legend-filter-indicator"
                      :class="{ active: isLegendFilterActive('name'), 'filter-disabled': isLegendFilterDisabled('name') }"
                      @click.stop="showLegendFilterPopover($event, 'name', 'Name')"
                    ></i>
                  </div>
                  <span
                    class="legend-column-resize-handle"
                    @mousedown="startLegendColumnResize($event, 'name')"
                  />
                </th>
                <th
                  v-for="{ title: groupColumnName, index: groupIndex } in visibleLegendGroups"
                  :key="groupColumnName"
                  class="legend-filterable-header legend-resizable-header"
                  @mouseenter="onLegendHeaderMouseEnter($event, `group:${groupIndex}`, groupColumnName)"
                  @mouseleave="cancelLegendFilterHover"
                >
                  <div class="legend-header-content">
                    <button
                      type="button"
                      class="legend-sort-button"
                      :class="{ 'has-filter': isLegendFilterActive(`group:${groupIndex}`), 'has-disabled-filter': isLegendFilterDisabled(`group:${groupIndex}`) }"
                      @click="setLegendSort(`group:${groupIndex}`)"
                    >
                      <span>{{ groupColumnName }}</span>
                      <i :class="getLegendSortIcon(`group:${groupIndex}`)"></i>
                    </button>
                    <i
                      class="pi pi-filter legend-filter-indicator"
                      :class="{ active: isLegendFilterActive(`group:${groupIndex}`), 'filter-disabled': isLegendFilterDisabled(`group:${groupIndex}`) }"
                      @click.stop="showLegendFilterPopover($event, `group:${groupIndex}`, groupColumnName)"
                    ></i>
                  </div>
                  <span
                    class="legend-column-resize-handle"
                    @mousedown="startLegendColumnResize($event, `group:${groupIndex}`)"
                  />
                </th>
                <th v-for="column in visibleLegendMetrics" :key="column.key"
                  class="numeric-col legend-filterable-header legend-resizable-header"
                  @mouseenter="onLegendHeaderMouseEnter($event, column.key, column.title)"
                  @mouseleave="cancelLegendFilterHover"
                >
                  <div class="legend-header-content">
                    <button
                      type="button"
                      class="legend-sort-button numeric-sort"
                      :class="{ 'has-filter': isLegendFilterActive(column.key), 'has-disabled-filter': isLegendFilterDisabled(column.key) }"
                      @click="setLegendSort(column.key)"
                    >
                      <span>{{ column.title }}</span>
                      <i :class="getLegendSortIcon(column.key)"></i>
                    </button>
                    <i
                      class="pi pi-filter legend-filter-indicator"
                      :class="{ active: isLegendFilterActive(column.key), 'filter-disabled': isLegendFilterDisabled(column.key) }"
                      @click.stop="showLegendFilterPopover($event, column.key, column.title)"
                    ></i>
                  </div>
                  <span
                    class="legend-column-resize-handle"
                    @mousedown="startLegendColumnResize($event, column.key)"
                  />
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="filteredLegendRows.length === 0">
                <td class="legend-empty" :colspan="legendResizableColumnKeys.length + 2">
                  No series match the legend filters
                </td>
              </tr>
              <template v-else>
                <tr
                  v-for="{ series, originalIndex } in filteredLegendRows"
                  :key="series.key"
                  :class="{ hidden: !isValueSeriesVisible(series, originalIndex) }"
                >
                  <td class="visibility-col">
                    <Button
                      :icon="isValueSeriesVisible(series, originalIndex) ? 'pi pi-eye' : 'pi pi-eye-slash'"
                      text
                      size="small"
                      severity="secondary"
                      @click="toggleSeriesVisibility(series, originalIndex)"
                      v-tooltip.top="isValueSeriesVisible(series, originalIndex) ? 'Hide series' : 'Show series'"
                    />
                  </td>
                  <td class="color-col">
                    <ChartColorPicker :color="getSeriesColor(series).border" :label="series.name"
                      @change="setSeriesColor(series.key, $event)" />
                  </td>
                  <td v-if="showLegendNameColumn" class="series-name" :title="series.name">{{ series.valueColumn }}</td>
                  <td
                    v-for="{ index } in visibleLegendGroups"
                    :key="`${series.key}:${index}`"
                    :title="series.groupParts[index] || ''"
                  >
                    {{ series.groupParts[index] || '' }}
                  </td>
                  <td v-for="column in visibleLegendMetrics" :key="column.key" class="numeric-col">{{ formatMetric(series[column.key]) }}</td>
                </tr>
              </template>
            </tbody>
          </table>
          </div>
          <table v-if="applicableThresholds.length" class="threshold-legend" aria-label="Thresholds">
            <caption>Thresholds</caption>
            <thead><tr><th class="visibility-col"></th><th>Color</th><th>Name</th><th class="numeric-col">Value</th></tr></thead>
            <tbody><tr v-for="(threshold, index) in applicableThresholds" :key="index" :class="{ hidden: threshold.visible === false }">
              <td class="visibility-col"><Button :icon="threshold.visible === false ? 'pi pi-eye-slash' : 'pi pi-eye'"
                text size="small" severity="secondary" :aria-label="`${threshold.visible === false ? 'Show' : 'Hide'} threshold ${threshold.name}`"
                :aria-pressed="threshold.visible !== false" v-tooltip.top="threshold.visible === false ? 'Show threshold' : 'Hide threshold'"
                @click="toggleThresholdVisibility(threshold)" /></td>
              <td><ChartColorPicker :color="threshold.color" :label="threshold.name" @change="setThresholdColor(threshold, $event)" /></td>
              <td :title="threshold.name">{{ threshold.name }}</td>
              <td class="numeric-col">{{ formatMetric(threshold.value) }}</td>
            </tr></tbody>
          </table>
        </aside>
      </div>

      <div v-if="renderPieCharts" class="pie-chart-row">
        <div v-if="pieChartConfigs.length > 0" class="pie-chart-grid" :style="pieGridStyle">
          <section
            v-for="pieChart in pieChartConfigs"
            :key="pieChart.key"
            class="pie-chart-panel"
          >
            <header class="pie-chart-header">
              <span class="pie-chart-title">{{ pieChart.title }}</span>
              <span class="pie-chart-total">{{ formatMetric(pieChart.total) }}</span>
            </header>
            <div class="pie-chart-container">
              <Pie
                :data="pieChart.data"
                :options="pieOptions"
                dataset-id-key="label"
              />
            </div>
          </section>
        </div>

        <div v-else class="pie-chart-empty">
          <i class="pi pi-eye-slash"></i>
          <span>All pie slices are hidden</span>
        </div>

        <div
          v-if="pieLegendRows.length > 0"
          class="legend-divider"
          :class="{ resizing: isResizingLegend }"
          @mousedown="startLegendResize"
        />

        <aside
          v-if="pieLegendRows.length > 0"
          class="value-legend pie-legend"
          :style="{ width: `${legendWidth}px` }"
        >
          <table :style="{ minWidth: `${pieLegendTableWidth}px` }">
            <colgroup>
              <col :style="{ width: `${LEGEND_VISIBILITY_COL_WIDTH}px` }" />
              <col :style="{ width: `${LEGEND_COLOR_COL_WIDTH}px` }" />
              <col
                v-for="{ index: groupIndex } in visibleLegendGroups"
                :key="`pie-group-col:${groupIndex}`"
                :style="{ width: `${getLegendColumnWidth(`group:${groupIndex}`)}px` }"
              />
              <col v-if="showPieLegendNameColumn" :style="{ width: `${getLegendColumnWidth('name')}px` }" />
              <col
                v-for="metricColumn in pieLegendMetricColumns"
                :key="`pie-metric-col:${metricColumn.key}`"
                :style="{ width: `${getLegendColumnWidth(metricColumn.key)}px` }"
              />
            </colgroup>
            <thead>
              <tr>
                <th class="visibility-col">
                  <Button
                    :icon="allPieSlicesHidden ? 'pi pi-eye' : 'pi pi-eye-slash'"
                    text
                    size="small"
                    severity="secondary"
                    @click="toggleAllPieSlices"
                    v-tooltip.top="allPieSlicesHidden ? 'Show all pie slices' : 'Hide all pie slices'"
                  />
                </th>
                <th class="color-col"></th>
                <th
                  v-for="{ title: groupColumnName, index: groupIndex } in visibleLegendGroups"
                  :key="`pie-header:${groupColumnName}`"
                  class="legend-filterable-header legend-resizable-header"
                  @mouseenter="onLegendHeaderMouseEnter($event, `group:${groupIndex}`, groupColumnName)"
                  @mouseleave="cancelLegendFilterHover"
                >
                  <div class="legend-header-content">
                    <button
                      type="button"
                      class="legend-sort-button"
                      :class="{ 'has-filter': isLegendFilterActive(`group:${groupIndex}`), 'has-disabled-filter': isLegendFilterDisabled(`group:${groupIndex}`) }"
                      @click="setLegendSort(`group:${groupIndex}`)"
                    >
                      <span>{{ groupColumnName }}</span>
                      <i :class="getLegendSortIcon(`group:${groupIndex}`)"></i>
                    </button>
                    <i
                      class="pi pi-filter legend-filter-indicator"
                      :class="{ active: isLegendFilterActive(`group:${groupIndex}`), 'filter-disabled': isLegendFilterDisabled(`group:${groupIndex}`) }"
                      @click.stop="showLegendFilterPopover($event, `group:${groupIndex}`, groupColumnName)"
                    ></i>
                  </div>
                  <span
                    class="legend-column-resize-handle"
                    @mousedown="startLegendColumnResize($event, `group:${groupIndex}`)"
                  />
                </th>
                <th
                  v-if="showPieLegendNameColumn"
                  class="legend-filterable-header legend-resizable-header"
                  @mouseenter="onLegendHeaderMouseEnter($event, 'name', 'Name')"
                  @mouseleave="cancelLegendFilterHover"
                >
                  <div class="legend-header-content">
                    <button
                      type="button"
                      class="legend-sort-button"
                      :class="{ 'has-filter': isLegendFilterActive('name'), 'has-disabled-filter': isLegendFilterDisabled('name') }"
                      @click="setLegendSort('name')"
                    >
                      <span>Name</span>
                      <i :class="getLegendSortIcon('name')"></i>
                    </button>
                    <i
                      class="pi pi-filter legend-filter-indicator"
                      :class="{ active: isLegendFilterActive('name'), 'filter-disabled': isLegendFilterDisabled('name') }"
                      @click.stop="showLegendFilterPopover($event, 'name', 'Name')"
                    ></i>
                  </div>
                  <span
                    class="legend-column-resize-handle"
                    @mousedown="startLegendColumnResize($event, 'name')"
                  />
                </th>
                <th
                  v-for="metricColumn in pieLegendMetricColumns"
                  :key="`pie-metric-header:${metricColumn.key}`"
                  class="numeric-col legend-filterable-header legend-resizable-header"
                  @mouseenter="onLegendHeaderMouseEnter($event, metricColumn.key, metricColumn.title)"
                  @mouseleave="cancelLegendFilterHover"
                >
                  <div class="legend-header-content">
                    <button
                      type="button"
                      class="legend-sort-button numeric-sort"
                      :class="{ 'has-filter': isLegendFilterActive(metricColumn.key), 'has-disabled-filter': isLegendFilterDisabled(metricColumn.key) }"
                      @click="setLegendSort(metricColumn.key)"
                    >
                      <span>{{ metricColumn.title }}</span>
                      <i :class="getLegendSortIcon(metricColumn.key)"></i>
                    </button>
                    <i
                      class="pi pi-filter legend-filter-indicator"
                      :class="{ active: isLegendFilterActive(metricColumn.key), 'filter-disabled': isLegendFilterDisabled(metricColumn.key) }"
                      @click.stop="showLegendFilterPopover($event, metricColumn.key, metricColumn.title)"
                    ></i>
                  </div>
                  <span
                    class="legend-column-resize-handle"
                    @mousedown="startLegendColumnResize($event, metricColumn.key)"
                  />
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="filteredPieLegendRows.length === 0">
                <td class="legend-empty" :colspan="pieLegendColumnCount">
                  No slices match the legend filters
                </td>
              </tr>
              <tr
                v-for="{ row } in filteredPieLegendRows"
                :key="row.label"
                :class="{ hidden: !isPieSliceVisible(row.label) }"
              >
                <td class="visibility-col">
                  <Button
                    :icon="isPieSliceVisible(row.label) ? 'pi pi-eye' : 'pi pi-eye-slash'"
                    text
                    size="small"
                    severity="secondary"
                    @click="togglePieSliceVisibility(row.label)"
                    v-tooltip.top="isPieSliceVisible(row.label) ? 'Hide slice' : 'Show slice'"
                  />
                </td>
                <td class="color-col">
                  <ChartColorPicker :color="getPieGroupColor(row.label).border" :label="row.label"
                    @change="setSeriesColor(`pie:${row.label}`, $event)" />
                </td>
                <td
                  v-for="{ index } in visibleLegendGroups"
                  :key="`${row.label}:${index}`"
                  :title="row.groupParts[index] || ''"
                >
                  {{ row.groupParts[index] || '' }}
                </td>
                <td v-if="showPieLegendNameColumn" :title="row.label">{{ row.label }}</td>
                <td
                  v-for="metricColumn in pieLegendMetricColumns"
                  :key="`${row.label}:${metricColumn.key}`"
                  class="numeric-col"
                >
                  {{ formatMetric(row.values[metricColumn.key] || 0) }}
                </td>
              </tr>
            </tbody>
          </table>
        </aside>
      </div>
    </div>

    <div class="no-data" v-else-if="props.data.length === 0">
      <i class="pi pi-info-circle"></i>
      <span>No rows to display</span>
    </div>

    <div class="no-data" v-else-if="showCount || valueColumns.length > 0 || showValueSum">
      <i class="pi pi-info-circle"></i>
      <span>Enable count or select value columns to display the chart</span>
    </div>
    
    <div class="no-data" v-else>
      <i class="pi pi-info-circle"></i>
      <span>Enable count or select value columns to display the chart</span>
    </div>

    <BasicColumnFilterPopover
      ref="legendFilterPopoverRef"
      v-model:query="activeLegendFilterText"
      v-model:is-regex="activeLegendFilterQuery.isRegex"
      v-model:is-exact="activeLegendFilterQuery.isExact"
      v-model:is-negate="activeLegendFilterQuery.isNegate"
      v-model:is-array="activeLegendFilterQuery.isArray"
      v-model:is-disabled="activeLegendFilterQuery.isDisabled"
      v-model:is-js="activeLegendFilterIsJs"
      :field="activeLegendFilterTitle"
      :show-js="true"
      :show-hide-column="true"
      @hide-column="hideLegendColumn"
      popover-class="legend-filter-popover"
      :width="320"
      @clear="clearActiveLegendFilter"
      @keydown="onLegendFilterKeydown"
    />
  </div>
</template>

<style scoped>
.legend-series-scroll { overflow-x: auto; }
.threshold-legend td:nth-child(3) { white-space: normal; overflow-wrap: anywhere; }
.threshold-legend { margin-top: 12px; }
.threshold-legend caption { text-align: left; padding: 4px; font-size: 0.75rem; font-weight: 600; }
.threshold-legend th:first-child { width: 26px; }
.threshold-legend th:nth-child(2) { width: 36px; }
.threshold-legend th:last-child { width: 80px; }
.time-series-chart {
  display: flex;
  flex-direction: column;
  background: var(--tdv-surface);
  border: 1px solid var(--tdv-surface-border);
  border-radius: var(--tdv-radius);
  margin-bottom: 8px;
}

.chart-controls {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--tdv-surface-border);
  flex-wrap: wrap;
}

.control-group {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* Put dropdown labels above their controls to keep the chart toolbar compact. */
.chart-controls > .control-group:not(.checkbox-control):not(.icon-control) {
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}

.control-group label,
.toggle-control > span {
  font-size: 0.75rem;
  line-height: 1rem;
  font-weight: 500;
  color: var(--tdv-text-muted);
  white-space: nowrap;
}

.control-select {
  min-width: 120px;
}

:deep(.control-select .p-select-label),
:deep(.control-select .p-multiselect-label),
:global(.time-series-chart .p-select-option),
:global(.time-series-chart .p-multiselect-option) {
  font-size: 0.78rem;
}

.multi-control {
  min-width: 180px;
  max-width: 280px;
}

.agg-select {
  min-width: 90px;
}

.per-row-select {
  min-width: 68px;
}

.checkbox-control {
  cursor: pointer;
  user-select: none;
}

.toggle-control {
  cursor: pointer;
  user-select: none;
  min-width: 42px;
}

:deep(.toggle-control .p-toggleswitch) {
  margin-block: 6px;
}

.chart-actions {
  margin-left: auto;
  display: flex;
  gap: 4px;
}

.chart-layout {
  display: flex;
  flex-direction: column;
  min-height: 250px;
  height: 250px;
  overflow: auto;
  transition: height 0.2s ease;
}

.time-series-row {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
}

.chart-layout.with-time-series.with-pie .time-series-row {
  min-height: 220px;
  border-bottom: 1px solid var(--tdv-surface-border);
}

.pie-chart-row {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
}

.chart-container {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  padding: 12px;
}

:global(.time-series-html-tooltip) {
  position: fixed;
  z-index: 10000;
  max-width: min(520px, calc(100vw - 24px));
  padding: 8px;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 6px;
  background: rgba(17, 24, 39, 0.82);
  color: #fff;
  font: 12px/1.2 Arial, sans-serif;
  pointer-events: none;
  opacity: 0;
}

:global(.time-series-tooltip-title) {
  font-weight: 600;
}

:global(.time-series-tooltip-local-time) {
  margin-top: 2px;
  margin-bottom: 5px;
  color: rgba(255, 255, 255, 0.72);
  font-size: 11px;
  white-space: nowrap;
}

:global(.time-series-tooltip-body) {
  display: grid;
  gap: 3px;
}

:global(.time-series-tooltip-row) {
  display: grid;
  grid-template-columns: 12px minmax(0, 1fr) auto;
  align-items: center;
  gap: 5px;
  min-width: 0;
  margin: 0 -4px;
  padding: 1px 4px;
  border-radius: 3px;
}

:global(.time-series-tooltip-row.highlighted) {
  background: rgba(255, 255, 255, 0.2);
  box-shadow: inset 2px 0 0 #fff;
}

:global(.time-series-tooltip-swatch) {
  width: 10px;
  height: 10px;
  border: 1px solid transparent;
  border-radius: 2px;
}

:global(.time-series-tooltip-label) {
  min-width: 0;
  overflow: hidden;
  color: rgba(255, 255, 255, 0.76);
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.time-series-tooltip-row.highlighted .time-series-tooltip-label) {
  color: #fff;
  font-weight: 700;
}

:global(.time-series-tooltip-value) {
  justify-self: end;
  padding-left: 12px;
  color: #fff;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  text-align: right;
  white-space: nowrap;
}

.pie-chart-grid {
  display: grid;
  flex: 1 1 auto;
  gap: 10px;
  min-width: 0;
  padding: 10px;
  overflow: auto;
}

.chart-layout.with-time-series.with-pie .pie-chart-grid {
  min-height: 220px;
}

.pie-chart-empty {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 0;
  padding: 24px;
  color: var(--tdv-text-muted);
  font-size: 0.9rem;
}

.pie-chart-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 210px;
  border: 1px solid var(--tdv-surface-border);
  border-radius: var(--tdv-radius);
  background: var(--tdv-surface);
}

.pie-chart-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--tdv-surface-border);
  font-size: 0.8rem;
}

.pie-chart-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.pie-chart-total {
  flex: 0 0 auto;
  color: var(--tdv-text-muted);
  font-variant-numeric: tabular-nums;
}

.pie-chart-container {
  position: relative;
  flex: 1 1 auto;
  min-height: 170px;
  padding: 8px;
}

.selection-overlay {
  position: absolute;
  top: 12px;
  bottom: 12px;
  background: rgba(37, 99, 235, 0.2);
  border: 1px solid rgba(37, 99, 235, 0.6);
  z-index: 3;
  pointer-events: none;
}

.persistent-selection {
  right: auto;
  pointer-events: none;
}

.selection-actions {
  position: absolute;
  top: 8px;
  right: 8px;
  display: flex;
  gap: 6px;
  opacity: 0;
  pointer-events: auto;
  transition: opacity 120ms ease;
}

.chart-container:hover .selection-actions,
.selection-actions:focus-within {
  opacity: 1;
}

.chart-processing-indicator {
  position: absolute;
  top: 20px;
  right: 20px;
  z-index: 6;
  display: grid;
  width: 2.25rem;
  height: 2.25rem;
  place-items: center;
  color: var(--tdv-primary-color);
  background: color-mix(in srgb, var(--tdv-surface) 72%, transparent);
  border: 1px solid var(--tdv-surface-border);
  border-radius: 50%;
  pointer-events: none;
}

:deep(.selection-actions .p-button) {
  width: 2.25rem;
  height: 2.25rem;
  padding: 0;
  background: color-mix(in srgb, var(--tdv-surface) 50%, transparent);
  backdrop-filter: none;
}

:deep(.selection-actions .p-button:hover) {
  background: color-mix(in srgb, var(--tdv-surface) 70%, transparent);
}

.legend-divider {
  flex: 0 0 6px;
  cursor: col-resize;
  border-left: 1px solid var(--tdv-surface-border);
  border-right: 1px solid var(--tdv-surface-border);
  background: var(--tdv-surface-light);
}

.legend-divider:hover,
.legend-divider.resizing {
  background: var(--tdv-hover-bg);
}

.value-legend {
  flex: 0 0 auto;
  min-width: 220px;
  overflow: auto;
  border-left: 1px solid var(--tdv-surface-border);
}

.value-legend table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 0.72rem;
  line-height: 1.15;
}

.value-legend th,
.value-legend td {
  padding: 2px 4px;
  border-bottom: 1px solid var(--tdv-surface-border);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: left;
}

.value-legend th {
  position: sticky;
  top: 0;
  z-index: 1;
  overflow: visible;
  background: var(--tdv-surface);
  color: var(--tdv-text-muted);
  font-weight: 600;
}

.legend-resizable-header {
  position: sticky;
  padding-right: 8px;
}

.legend-column-resize-handle {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 8px;
  cursor: col-resize;
  z-index: 2;
}

.legend-column-resize-handle::after {
  content: '';
  position: absolute;
  top: 4px;
  right: 0;
  bottom: 4px;
  width: 1px;
  background: var(--tdv-surface-border);
  opacity: 0;
}

.legend-resizable-header:hover .legend-column-resize-handle::after {
  opacity: 1;
}

.legend-header-content {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 2px;
}

.legend-sort-button {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  gap: 2px;
  width: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.legend-sort-button span {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.legend-sort-button i {
  flex: 0 0 auto;
  font-size: 0.62rem;
  opacity: 0.75;
}

.legend-sort-button.has-filter {
  color: var(--tdv-success);
}

.legend-sort-button.has-disabled-filter {
  color: var(--tdv-warning, #f59e0b);
  font-style: italic;
}

.numeric-sort {
  justify-content: flex-end;
}

.legend-filter-indicator {
  flex: 0 0 auto;
  font-size: 0.6rem;
  opacity: 0;
}

.legend-filterable-header:hover .legend-filter-indicator,
.legend-filterable-header:focus-within .legend-filter-indicator,
.legend-filter-indicator.active {
  opacity: 0.8;
}

.legend-filter-indicator.active {
  color: var(--tdv-primary);
}

.legend-filter-indicator.filter-disabled {
  color: var(--tdv-warning, #f59e0b);
}

:global(.legend-filter-popover.p-popover) {
  max-width: 360px;
}

:global(.legend-filter-popover .p-popover-content) {
  padding: 8px;
}

.legend-filter-popover-content {
  width: 320px;
}

.legend-empty {
  padding: 10px 6px !important;
  color: var(--tdv-text-muted);
  text-align: center !important;
}

.value-legend tr.hidden {
  opacity: 0.5;
}

.pie-legend {
  border-left: 1px solid var(--tdv-surface-border);
}

.visibility-col {
  width: 26px;
  text-align: center;
}

.color-col {
  width: 16px;
  text-align: center;
}

.value-legend .visibility-col :deep(.p-button) {
  width: 20px;
  height: 20px;
  padding: 0;
}

.value-legend .visibility-col :deep(.p-button-icon) {
  font-size: 0.72rem;
}

.series-color {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  vertical-align: middle;
}

.series-name {
  font-weight: 600;
}

.numeric-col {
  text-align: right !important;
}

.no-data {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px;
  color: var(--tdv-text-muted);
  font-size: 0.9rem;
}

.no-data i {
  font-size: 1.2rem;
}
</style>
