export type StockRow = Record<string, string>

export type BoardKind = "lxsz" | "zt" | "jjzt"

export type AppPage = BoardKind | "strategy" | "watch"

export type Snapshot = {
  rows: StockRow[]
  updatedAt: string | null
  count: number
  maxDays: number
  quoteAt: string | null
  industries: string[]
}

export type RefreshSnapshot = {
  sessionId: number
  phase: "idle" | "running" | "done" | "error" | "cancelled" | string
  progress: string
  error: string | null
  seq: number
  board?: BoardKind
}

export type RefreshEvent = {
  sessionId: number
  phase: string
  progress: string
  error: string | null
  board?: BoardKind
}

export type SettingsView = {
  found: boolean
  builtin: boolean
  maxPages: number
  cachePath: string
  version: string
  hasDeepseekKey: boolean
  deepseekApiKey: string
  deepseekApiKeyMasked?: string
  deepseekBaseUrl: string
  deepseekModel: string
  analysisPrompt: string
  scorePrompt: string
  ztAnalysisPrompt?: string
  ztScorePrompt?: string
  jjztAnalysisPrompt?: string
  jjztScorePrompt?: string
  stockPickPrompt?: string
}

export type SettingsPatch = {
  maxPages?: number
  deepseekApiKey?: string
  deepseekBaseUrl?: string
  deepseekModel?: string
  analysisPrompt?: string
  scorePrompt?: string
  ztAnalysisPrompt?: string
  ztScorePrompt?: string
  jjztAnalysisPrompt?: string
  jjztScorePrompt?: string
  stockPickPrompt?: string
}

export type StockPickRequest = {
  rows: StockRow[]
  scene: BoardKind
  quoteAt: string | null
  updatedAt: string | null
}

export type StockPick = {
  code: string
  name: string
  score: number
  reason: string
  risk: string
  watch: string
}

export type StockPickResult = {
  picks: StockPick[]
  summary: string
  candidateCount: number
  scene: BoardKind
  quoteAt: string | null
  updatedAt: string | null
  createdAt: string
  model: string
}

export type AnalyzeRequest = {
  code: string
  name: string
  facts: StockRow
  scene?: BoardKind
}

export type AnalyzeResult = {
  code: string
  name: string
  analysis: string
  score: number | null
  scoreLabel: string | null
  scoreReason: string | null
  model: string
}

export type ExportResult = {
  path: string
  selectedPath: string
  count: number
  selected: number
  format: string
}

export type AppLogEntry = {
  ts: number
  level: string
  source: string
  message: string
}

export type UpdateCheck = {
  currentVersion: string
  latestVersion: string
  available: boolean
  name: string
  notes: string
  htmlUrl: string
  assetName: string
  assetUrl: string
  assetDigest?: string
  repo: string
}

export type ReleaseInfo = {
  version: string
  name: string
  notes: string
  publishedAt: string
  htmlUrl: string
  prerelease: boolean
  current: boolean
  latest: boolean
}

export type DailyQuote = {
  code: string
  name: string
  open: number | null
  high: number | null
  low: number | null
  close: number | null
  prevClose: number | null
  change: number | null
  changePct: number | null
  volume: number | null
  amount: number | null
  turnover: number | null
  pe: number | null
}

export type DailyQuotes = {
  date: string
  count: number
  source: string
  missingOhlc: number
  rows: DailyQuote[]
}

export type KlineBar = {
  date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  changePct: number | null
  turnover: number | null
}

export type StockKlineView = {
  code: string
  name: string
  source: string
  bars: KlineBar[]
}

export type HighlightRule = {
  retailMax: number
  todayTurnoverMax: number
  avgPctMin: number
}

export type ViewMode = "cards" | "list"

export type SortKey =
  | "days"
  | "strategyScore"
  | "profitRatio"
  | "firstSeal"
  | "openGainPct"
  | "trendPct"
  | "pct"
  | "todayPct"
  | "bodyPct"
  | "avgPct"
  | "avgTurnover"
  | "todayTurnover"
  | "volumeRatio"
  | "retail"
  | "price"
  | "close"

export type SortDir = "desc" | "asc"

export type FilterState = {
  keyword: string
  industry: string
  pctRange: string
  turnoverRange: string
  volumeRatioMin: number | null
  volumeRatioMax: number | null
  pctTotalMin: number | null
  pctTotalMax: number | null
  todayPctMin: number | null
  todayPctMax: number | null
  dailyPctDays: number | null
  dailyPctMin: number | null
  dailyPctMax: number | null
  recentUptrend: boolean
  uptrendWithPullback: boolean
  priceRange: string
  priceMin: number | null
  priceMax: number | null
  turnTotalMin: number | null
  turnTotalMax: number | null
  retailRange: string
  retailMin: number | null
  retailMax: number | null
  minDays: number
  exactDay: number | null
  sort: SortKey
  excludeSt: boolean
  onlyHighlight: boolean
  nearDayHigh: boolean
  viewMode: ViewMode
}

export const DEFAULT_HIGHLIGHT: HighlightRule = {
  retailMax: -5,
  todayTurnoverMax: 10,
  avgPctMin: 1,
}

export const DEFAULT_FILTERS: FilterState = {
  keyword: "",
  industry: "all",
  pctRange: "all",
  turnoverRange: "all",
  volumeRatioMin: null,
  volumeRatioMax: null,
  pctTotalMin: null,
  pctTotalMax: null,
  todayPctMin: null,
  todayPctMax: null,
  dailyPctDays: 3,
  dailyPctMin: 0,
  dailyPctMax: 2,
  recentUptrend: false,
  uptrendWithPullback: false,
  priceRange: "all",
  priceMin: null,
  priceMax: null,
  turnTotalMin: null,
  turnTotalMax: null,
  retailRange: "all",
  retailMin: null,
  retailMax: null,
  minDays: 0,
  exactDay: null,
  sort: "days",
  excludeSt: true,
  onlyHighlight: true,
  nearDayHigh: false,
  viewMode: "cards",
}

export const ZT_FILTERS: FilterState = {
  ...DEFAULT_FILTERS,
  onlyHighlight: false,
  dailyPctDays: null,
  dailyPctMin: null,
  dailyPctMax: null,
}

/** 彻底清空全部附加筛选条件（保留排除 ST），用于“清空筛选看全市场”而不误回落到默认精选过滤。 */
export const CLEAR_FILTERS: FilterState = { ...ZT_FILTERS }

export const STRATEGY_FILTERS: FilterState = {
  ...ZT_FILTERS,
  sort: "strategyScore",
}

export const EMPTY_SNAPSHOT: Snapshot = {
  rows: [],
  updatedAt: null,
  count: 0,
  maxDays: 0,
  quoteAt: null,
  industries: [],
}
