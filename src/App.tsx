import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { listen } from '@tauri-apps/api/event'
import { open, save as saveDialog } from '@tauri-apps/plugin-dialog'
import {
  ChevronDown,
  ChevronRight,
  Database,
  Download,
  Eraser,
  EyeOff,
  FileText,
  Flame,
  FlipHorizontal,
  FolderOpen,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Maximize2,
  Mic2,
  Music,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  Settings,
  Trash2,
  Video,
  Volume2,
  Wand2,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { ChangeEvent, ClipboardEvent, DragEvent, FocusEvent, FormEvent, Fragment, MouseEvent, ReactNode, memo, useEffect, useMemo, useRef, useState } from 'react'
import { AngleHelper } from './AngleHelper'

const APP_ICON_URL = '/app-icon.png'
const APP_BOOT_STARTED_AT = typeof performance !== 'undefined' ? performance.now() : 0
const MIN_STARTUP_SPLASH_MS = 700
const DEFAULT_AGENT_CONTROL_PORT = 9876

type ModeId = 'image' | 'edit' | 'video' | 'music' | 'sfx' | 'voice' | 'transcribe' | 'models' | 'settings'
type ModelKind = 'image' | 'edit' | 'video' | 'music' | 'sfx' | 'voice' | 'transcribe'
type ThemeId = 'eva-dark' | 'pearl-white' | 'abyss-teal' | 'ember' | 'mosswood' | 'rose-noir'

function normalizeAgentControlPort(value: string) {
  const port = Number(value)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
}

type ModelRecord = {
  id: string
  name: string
  kind: ModelKind
  modes: string[]
  controls: Record<string, unknown>
  raw?: unknown
}

type DurationBounds = {
  min: number
  max: number
  defaultValue: number
}

type ModelCache = {
  lastFetched: string
  imageModels: ModelRecord[]
  editModels: ModelRecord[]
  videoModels: ModelRecord[]
  musicModels: ModelRecord[]
  sfxModels: ModelRecord[]
  voiceModels: ModelRecord[]
  transcribeModels: ModelRecord[]
}

type AppSettings = {
  theme: ThemeId
  outputDir: string
  writeMetadataSidecars: boolean
  privateSession: boolean
  genericFilenames: boolean
  showDiemBalance: boolean
  enableAgentControl: boolean
  agentControlPort: number
  agentControlBindAll: boolean
  agentControlToken?: string
  selectedModels?: Partial<Record<ModelKind, string>>
}

type AppState = {
  settings: AppSettings
  keyConfigured: boolean
  models: ModelCache
  buildVersion: string
  agentControlAddress: string
  startupTimings?: BackendStartupTimings
  outputError?: string | null
}

type StartupTimingEntry = {
  name: string
  ms: number
}

type BackendStartupTimings = {
  setupSections: StartupTimingEntry[]
  appStateSections: StartupTimingEntry[]
  appStateTotalMs: number
}

type StartupTimingSummary = {
  frontendTotalMs: number
  appStateRequestMs: number
  backend?: BackendStartupTimings
}

type UpdateAsset = {
  name: string
  url: string
  size?: number
}

type UpdateTarget = 'windowsSetup' | 'windowsPortable' | 'releasePage'

type UpdateCheckResult = {
  checkedAt: string
  currentVersion: string
  latestVersion: string
  updateAvailable: boolean
  releaseName: string
  releaseUrl: string
  setupAsset?: UpdateAsset
  portableAsset?: UpdateAsset
  recommendedAsset?: UpdateAsset
  updateTarget: UpdateTarget
}

type MediaResult = {
  id: string
  kind: string
  name: string
  mimeType: string
  dataUrl: string
  filePath: string
  text?: string
  metadata?: unknown
}

type ResultGroup = {
  id: string
  kind: string
  title: string
  results: MediaResult[]
}

type AgentResultGroupPayload = {
  title: string
  results: MediaResult[]
}

type AgentNavigatePayload = {
  mode: ModeId
  status?: string
}

type AgentQueuePayload = {
  kind: 'video' | 'music' | 'sfx'
  queueId: string
  status: string
  progressLabel: string
  // Set when the job ended in an error (e.g. Venice's content moderation blocked it).
  error?: string
}

type AgentRemoveResultPathsPayload = {
  paths: string[]
  status?: string
}

type QueueResult = {
  queueId: string
  status: string
  progressLabel: string
  downloadUrl: string
  raw: unknown
}

type RetrieveResult = {
  status: string
  progressLabel: string
  result?: MediaResult | null
  raw: unknown
}

type BurnFolderStats = {
  fileCount: number
  totalBytes: number
  burnDir: string
}

type DiemBalanceSnapshot = {
  success: boolean
  diemBalance?: number | string | null
  usdBalance?: number | string | null
  diemEpochAllocation?: number | string | null
  percentRemaining?: number | string | null
  consumptionCurrency?: string | null
  canConsume?: boolean | null
  source?: string
  timestamp?: string
  warning?: string
  error?: string
}

type JobKind = 'image' | 'edit' | 'video' | 'music' | 'sfx' | 'voice' | 'transcribe'

type JobConcurrency = Record<JobKind, number>

type JobStats = Record<JobKind, {
  running: number
  queued: number
  completed: number
  failed: number
  lastMs: number | null
  oldestStartedAt: number | null
}>

type LocalJob = {
  id: string
  kind: JobKind
  label: string
  run: () => Promise<void>
}

type RemoteQueueJob = {
  id: string
  kind: 'video' | 'music' | 'sfx'
  queueId: string
  status: string
  progressLabel: string
  startedAt: number
}

class QueueCancelledError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QueueCancelledError'
  }
}

type Overrides = {
  hidden: Partial<Record<ModelKind, string[]>>
  custom: Partial<Record<ModelKind, ModelRecord[]>>
}

type RecentModels = Partial<Record<ModelKind, string[]>>
type UpscaleScale = 2 | 4
type VideoUpscaleFactor = 1 | 2 | 4

type MediaControlPreferences = {
  image: {
    aspectRatio: string
    resolution: string
    format: string
    variants: number
    steps: number
    cfgScale: number
    seed: string
    lockSeed: boolean
    randomSeed: boolean
    hideWatermark: boolean
  }
  edit: {
    aspectRatio: string
    resolution: string
    upscaleScale: UpscaleScale
  }
  video: {
    duration: string
    resolution: string
    aspectRatio: string
    variants: number
    upscaleFactor: VideoUpscaleFactor
  }
}

const STORAGE_OVERRIDES = 'veniceMediaLocal:modelOverrides:v1'
const STORAGE_CONCURRENCY = 'veniceMediaLocal:concurrency:v1'
const STORAGE_RECENT_MODELS = 'veniceMediaLocal:recentModels:v1'
const STORAGE_LAST_SAVE_DIR = 'veniceMediaLocal:lastSaveDir:v1'
const STORAGE_THEME = 'veniceMediaLocal:theme:v1'
const STORAGE_MUSIC_DURATION = 'veniceMediaLocal:musicDurationSeconds:v1'
const STORAGE_SFX_DURATION = 'veniceMediaLocal:sfxDurationSeconds:v1'
const STORAGE_MEDIA_CONTROLS = 'veniceMediaLocal:mediaControls:v1'
const EDIT_SOURCE_LIMIT = 3
// Conservative upper bounds for the reference-to-video (R2V) slot arrays. The
// actual per-model cap is read from controls.maxReference* and the arrays are
// resized when the selected model changes; these are just the initial sizes.
const VIDEO_REFERENCE_IMAGE_LIMIT = 9
const VIDEO_REFERENCE_VIDEO_LIMIT = 3
const VIDEO_REFERENCE_AUDIO_LIMIT = 3
const MAX_RECENT_MODELS = 5
const DIEM_POLL_MS = 3 * 60 * 1000
const IMAGE_ASPECT_OPTIONS = ['1:1', '4:3', '3:4', '16:9', '9:16']
const VIDEO_DURATION_OPTIONS = ['5s', '10s']
const VIDEO_RESOLUTION_OPTIONS = ['480p', '720p', '1080p']
const VIDEO_ASPECT_OPTIONS = ['16:9', '9:16', '1:1']
const VOICE_OPTIONS = ['am_eric', 'af_bella', 'af_nova']
const EMPTY_OPTIONS: string[] = []
const DEFAULT_MUSIC_DURATION_SECONDS = 30
const DEFAULT_SFX_DURATION_SECONDS = 2
const MAX_IMAGE_SEED = 999_999_999
const MAX_VIDEO_VARIANTS = 8
const DEFAULT_MEDIA_CONTROLS: MediaControlPreferences = {
  image: {
    aspectRatio: '1:1',
    resolution: '',
    format: 'webp',
    variants: 1,
    steps: 28,
    cfgScale: 7.5,
    seed: '',
    lockSeed: false,
    randomSeed: true,
    hideWatermark: true,
  },
  edit: {
    aspectRatio: '1:1',
    resolution: '',
    upscaleScale: 2,
  },
  video: {
    duration: '5s',
    resolution: '720p',
    aspectRatio: '16:9',
    variants: 1,
    upscaleFactor: 2,
  },
}
const TRANSCRIBE_FILE_ACCEPT = 'audio/*,video/*,.mp3,.m4a,.wav,.webm,.flac,.ogg,.aac,.mp4,.mpeg,.mpg'
const TRANSCRIBE_FILE_EXTENSION = /\.(mp3|m4a|wav|webm|flac|ogg|aac|mp4|mpeg|mpg)$/i
const JOB_KINDS: JobKind[] = ['image', 'edit', 'video', 'music', 'sfx', 'voice', 'transcribe']
const DEFAULT_CONCURRENCY: JobConcurrency = {
  image: 4,
  edit: 2,
  video: 2,
  music: 2,
  sfx: 2,
  voice: 4,
  transcribe: 2,
}
const JOB_LABELS: Record<JobKind, string> = {
  image: 'Image',
  edit: 'Edit',
  video: 'Video',
  music: 'Music',
  sfx: 'SFX',
  voice: 'Voice',
  transcribe: 'Speech -> Text',
}
const ACTIVE_QUEUE_STATUSES = new Set(['queued', 'pending', 'processing', 'running', 'in_progress', 'created', 'submitted'])
const BURN_SEED_MASK = (1n << 64n) - 1n
const BURN_SEED_VISIBLE_REFRESH_MS = 5000

const fallbackModels: ModelCache = {
  lastFetched: '',
  imageModels: [
    baseModel('gpt-image-2', 'GPT Image 2', 'image', { resolutionOptions: ['1K', '2K', '4K'] }),
    baseModel('flux-2-max', 'Flux 2 Max', 'image'),
    baseModel('qwen-image-2', 'Qwen Image 2', 'image'),
  ],
  editModels: [
    baseModel('gpt-image-2-edit', 'GPT Image 2 Edit', 'edit'),
    baseModel('qwen-image-2-edit', 'Qwen Image 2 Edit', 'edit'),
  ],
  videoModels: [
    baseModel('seedance-2-0-image-to-video', 'Seedance 2.0 (I2V)', 'video'),
    baseModel('seedance-2-0-text-to-video', 'Seedance 2.0 (T2V)', 'video'),
    baseModel('wan-2-7-image-to-video', 'Wan 2.7 (I2V)', 'video'),
    baseModel('topaz-video-upscale', 'Topaz Video Upscale', 'video', {
      modelType: 'video',
      supportsSourceVideo: true,
      resolutionOptions: ['2x', '4x'],
      durationOptions: ['Auto'],
    }),
  ],
  musicModels: [
    baseModel('elevenlabs-music', 'ElevenLabs Music', 'music'),
    baseModel('stable-audio-25', 'Stable Audio 2.5', 'music'),
  ],
  sfxModels: [baseModel('elevenlabs-sound-effects-v2', 'ElevenLabs Sound Effects', 'sfx')],
  voiceModels: [
    baseModel('tts-kokoro', 'Kokoro TTS', 'voice'),
    baseModel('tts-chatterbox-hd', 'Chatterbox HD', 'voice'),
    baseModel('tts-xai-v1', 'xAI TTS', 'voice'),
  ],
  transcribeModels: [
    baseModel('fal-ai/wizper', 'fal.ai Wizper', 'transcribe', transcribeControls(true, true)),
    baseModel('nvidia/parakeet-tdt-0.6b-v3', 'NVIDIA Parakeet TDT 0.6B v3', 'transcribe', transcribeControls(false, true)),
    baseModel('openai/whisper-large-v3', 'Whisper Large v3', 'transcribe', transcribeControls(true, true)),
    baseModel('stt-xai-v1', 'xAI STT v1', 'transcribe', transcribeControls(true, true)),
    baseModel('elevenlabs/scribe-v2', 'ElevenLabs Scribe v2', 'transcribe', transcribeControls(true, true)),
  ],
}

function baseModel(id: string, name: string, kind: ModelKind, controls: Record<string, unknown> = {}): ModelRecord {
  return { id, name, kind, modes: [kind], controls }
}

function transcribeControls(supportsLanguage: boolean, supportsTimestamps: boolean): Record<string, unknown> {
  return {
    supportsLanguage,
    supportsTimestamps,
    responseFormats: ['json', 'text'],
    defaultResponseFormat: 'json',
  }
}

const modes = [
  { id: 'image', label: 'Image', icon: ImageIcon, kind: 'image' },
  { id: 'edit', label: 'Edit', icon: Scissors, kind: 'edit' },
  { id: 'video', label: 'Video', icon: Video, kind: 'video' },
  { id: 'music', label: 'Music', icon: Music, kind: 'music' },
  { id: 'sfx', label: 'SFX', icon: Volume2, kind: 'sfx' },
  { id: 'voice', label: 'Voice', icon: Mic2, kind: 'voice' },
  { id: 'transcribe', label: 'Speech -> Text', icon: FileText, kind: 'transcribe' },
  { id: 'models', label: 'Models', icon: Database },
  { id: 'settings', label: 'Settings', icon: Settings },
] as const

const themes: Array<{ id: ThemeId; name: string; colors: string[] }> = [
  { id: 'eva-dark', name: 'EVA Dark', colors: ['#313338', '#232428', '#5865f2'] },
  { id: 'pearl-white', name: 'Pearl White', colors: ['#ffffff', '#f0f0f6', '#635bdc'] },
  { id: 'abyss-teal', name: 'Abyss Teal', colors: ['#1f2a2c', '#161d1f', '#2ec4b6'] },
  { id: 'ember', name: 'Ember Glow', colors: ['#352c24', '#241e18', '#f2a65a'] },
  { id: 'mosswood', name: 'Mosswood', colors: ['#233028', '#18201b', '#4cc38a'] },
  { id: 'rose-noir', name: 'Rose Noir', colors: ['#322629', '#21191b', '#e07383'] },
]

const themeIds = themes.map((theme) => theme.id)

function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && themeIds.includes(value as ThemeId)
}

function readStoredTheme(): ThemeId {
  try {
    const value = localStorage.getItem(STORAGE_THEME)
    return isThemeId(value) ? value : 'eva-dark'
  } catch {
    return 'eva-dark'
  }
}

function writeStoredTheme(theme: ThemeId) {
  localStorage.setItem(STORAGE_THEME, theme)
}

function applyTheme(theme: ThemeId) {
  const classes = themeIds.map((id) => `theme-${id}`)
  document.documentElement.classList.remove(...classes)
  document.documentElement.classList.add(`theme-${theme}`)
  if (document.body) {
    document.body.classList.remove(...classes)
    document.body.classList.add(`theme-${theme}`)
  }
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(value))
}

function slowestStartupSection(summary: StartupTimingSummary): StartupTimingEntry | null {
  const sections = [
    ...(summary.backend?.setupSections ?? []).map((entry) => ({ ...entry, name: `setup:${entry.name}` })),
    ...(summary.backend?.appStateSections ?? []).map((entry) => ({ ...entry, name: `state:${entry.name}` })),
    { name: 'frontend:get_app_state request', ms: summary.appStateRequestMs },
  ]
  return sections.reduce<StartupTimingEntry | null>((slowest, entry) => (
    !slowest || entry.ms > slowest.ms ? entry : slowest
  ), null)
}

function formatStartupTimingStatus(summary: StartupTimingSummary): string {
  const slowest = slowestStartupSection(summary)
  const backendMs = summary.backend?.appStateTotalMs ?? 0
  const slowestLabel = slowest ? ` · slowest ${slowest.name} ${roundMs(slowest.ms)}ms` : ''
  return `Ready · startup ${roundMs(summary.frontendTotalMs)}ms · backend ${roundMs(backendMs)}ms${slowestLabel}`
}

function logStartupTimings(summary: StartupTimingSummary) {
  const rows = [
    { section: 'frontend:total until UI ready', ms: roundMs(summary.frontendTotalMs) },
    { section: 'frontend:get_app_state request', ms: roundMs(summary.appStateRequestMs) },
    ...(summary.backend?.setupSections ?? []).map((entry) => ({ section: `setup:${entry.name}`, ms: roundMs(entry.ms) })),
    ...(summary.backend?.appStateSections ?? []).map((entry) => ({ section: `state:${entry.name}`, ms: roundMs(entry.ms) })),
    { section: 'state:backend total', ms: roundMs(summary.backend?.appStateTotalMs ?? 0) },
  ]
  console.table(rows)
}

function startupTimingRows(summary: StartupTimingSummary | null): Array<{ section: string; ms: number }> {
  if (!summary) return []
  return [
    { section: 'Total until UI ready', ms: roundMs(summary.frontendTotalMs) },
    { section: 'Frontend app-state request', ms: roundMs(summary.appStateRequestMs) },
    ...(summary.backend?.setupSections ?? []).map((entry) => ({ section: `Setup: ${entry.name}`, ms: roundMs(entry.ms) })),
    ...(summary.backend?.appStateSections ?? []).map((entry) => ({ section: `State: ${entry.name}`, ms: roundMs(entry.ms) })),
    { section: 'Backend app-state total', ms: roundMs(summary.backend?.appStateTotalMs ?? 0) },
  ]
}

type ModelCacheListKey = Exclude<keyof ModelCache, 'lastFetched'>

const kindToCacheKey: Record<ModelKind, ModelCacheListKey> = {
  image: 'imageModels',
  edit: 'editModels',
  video: 'videoModels',
  music: 'musicModels',
  sfx: 'sfxModels',
  voice: 'voiceModels',
  transcribe: 'transcribeModels',
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error('Tauri runtime is not active')
  }
  return invoke<T>(command, args)
}

function readOverrides(): Overrides {
  try {
    const raw = localStorage.getItem(STORAGE_OVERRIDES)
    return raw ? (JSON.parse(raw) as Overrides) : { hidden: {}, custom: {} }
  } catch {
    return { hidden: {}, custom: {} }
  }
}

function writeOverrides(value: Overrides) {
  localStorage.setItem(STORAGE_OVERRIDES, JSON.stringify(value))
}

function clampConcurrency(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(12, Math.max(1, Math.trunc(value)))
}

function clampVariantCount(value: number, max: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(max, Math.max(1, Math.trunc(value)))
}

function readConcurrency(): JobConcurrency {
  try {
    const raw = localStorage.getItem(STORAGE_CONCURRENCY)
    const parsed = raw ? JSON.parse(raw) as Partial<JobConcurrency> : {}
    return JOB_KINDS.reduce((next, kind) => {
      next[kind] = clampConcurrency(parsed[kind] ?? DEFAULT_CONCURRENCY[kind])
      return next
    }, { ...DEFAULT_CONCURRENCY })
  } catch {
    return { ...DEFAULT_CONCURRENCY }
  }
}

function writeConcurrency(value: JobConcurrency) {
  localStorage.setItem(STORAGE_CONCURRENCY, JSON.stringify(value))
}

function queueKindSummary(kind: JobKind, stats: JobStats[JobKind], limit: number): string {
  return `${JOB_LABELS[kind]} ${stats.running}/${limit} slots, ${stats.queued} waiting`
}

function normalizeRecentModelIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const ids: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const id = entry.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
    if (ids.length >= MAX_RECENT_MODELS) break
  }
  return ids
}

function normalizeRecentModels(value: unknown): RecentModels {
  if (!value || typeof value !== 'object') return {}
  const raw = value as Record<string, unknown>
  return JOB_KINDS.reduce((recent, kind) => {
    const ids = normalizeRecentModelIds(raw[kind])
    if (ids.length > 0) recent[kind] = ids
    return recent
  }, {} as RecentModels)
}

function readRecentModels(): RecentModels {
  try {
    const raw = localStorage.getItem(STORAGE_RECENT_MODELS)
    return raw ? normalizeRecentModels(JSON.parse(raw)) : {}
  } catch {
    return {}
  }
}

function writeRecentModels(value: RecentModels) {
  localStorage.setItem(STORAGE_RECENT_MODELS, JSON.stringify(normalizeRecentModels(value)))
}

function readLastSaveDir(): string {
  try {
    return localStorage.getItem(STORAGE_LAST_SAVE_DIR) ?? ''
  } catch {
    return ''
  }
}

function writeLastSaveDir(value: string) {
  localStorage.setItem(STORAGE_LAST_SAVE_DIR, value)
}

function readStoredDuration(key: string, fallback: number): string {
  try {
    const value = localStorage.getItem(key)?.trim() ?? ''
    return value && Number.isFinite(Number(value)) ? value : String(fallback)
  } catch {
    return String(fallback)
  }
}

function writeStoredDuration(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Local storage can be unavailable in preview or restricted environments.
  }
}

function storedString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function storedBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function storedNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback
}

function normalizeMediaControlPreferences(value: unknown): MediaControlPreferences {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const image = record.image && typeof record.image === 'object' ? record.image as Record<string, unknown> : {}
  const edit = record.edit && typeof record.edit === 'object' ? record.edit as Record<string, unknown> : {}
  const video = record.video && typeof record.video === 'object' ? record.video as Record<string, unknown> : {}
  const lockSeed = storedBoolean(image.lockSeed, DEFAULT_MEDIA_CONTROLS.image.lockSeed)
  const randomSeed = lockSeed ? false : storedBoolean(image.randomSeed, DEFAULT_MEDIA_CONTROLS.image.randomSeed)

  return {
    image: {
      aspectRatio: storedString(image.aspectRatio, DEFAULT_MEDIA_CONTROLS.image.aspectRatio),
      resolution: storedString(image.resolution, DEFAULT_MEDIA_CONTROLS.image.resolution),
      format: storedString(image.format, DEFAULT_MEDIA_CONTROLS.image.format),
      variants: storedNumber(image.variants, DEFAULT_MEDIA_CONTROLS.image.variants, 1, 4),
      steps: storedNumber(image.steps, DEFAULT_MEDIA_CONTROLS.image.steps, 1, 80),
      cfgScale: storedNumber(image.cfgScale, DEFAULT_MEDIA_CONTROLS.image.cfgScale, 1, 20),
      seed: storedString(image.seed, DEFAULT_MEDIA_CONTROLS.image.seed),
      lockSeed,
      randomSeed,
      hideWatermark: storedBoolean(image.hideWatermark, DEFAULT_MEDIA_CONTROLS.image.hideWatermark),
    },
    edit: {
      aspectRatio: storedString(edit.aspectRatio, DEFAULT_MEDIA_CONTROLS.edit.aspectRatio),
      resolution: storedString(edit.resolution, DEFAULT_MEDIA_CONTROLS.edit.resolution),
      upscaleScale: edit.upscaleScale === 4 ? 4 : 2,
    },
    video: {
      duration: storedString(video.duration, DEFAULT_MEDIA_CONTROLS.video.duration),
      resolution: storedString(video.resolution, DEFAULT_MEDIA_CONTROLS.video.resolution),
      aspectRatio: storedString(video.aspectRatio, DEFAULT_MEDIA_CONTROLS.video.aspectRatio),
      variants: storedNumber(video.variants, DEFAULT_MEDIA_CONTROLS.video.variants, 1, MAX_VIDEO_VARIANTS),
      upscaleFactor: video.upscaleFactor === 1 || video.upscaleFactor === 4 ? video.upscaleFactor : 2,
    },
  }
}

let cachedMediaControlPreferences: MediaControlPreferences | undefined

function readMediaControlPreferences(): MediaControlPreferences {
  if (cachedMediaControlPreferences) return cachedMediaControlPreferences
  try {
    const raw = localStorage.getItem(STORAGE_MEDIA_CONTROLS)
    cachedMediaControlPreferences = normalizeMediaControlPreferences(raw ? JSON.parse(raw) : null)
  } catch {
    cachedMediaControlPreferences = normalizeMediaControlPreferences(null)
  }
  return cachedMediaControlPreferences
}

function writeMediaControlPreferences(value: MediaControlPreferences) {
  cachedMediaControlPreferences = value
  try {
    localStorage.setItem(STORAGE_MEDIA_CONTROLS, JSON.stringify(value))
  } catch {
    // Local storage can be unavailable in preview or restricted environments.
  }
}

function pathFileName(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return slash >= 0 ? path.slice(slash + 1) : path
}

function pathDirectory(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  if (slash < 0) return ''
  if (slash === 0) return path.slice(0, 1)
  if (/^[a-zA-Z]:[\\/]?$/.test(path.slice(0, slash + 1))) return path.slice(0, slash + 1)
  return path.slice(0, slash)
}

function joinPath(directory: string, fileName: string): string {
  if (!directory) return fileName
  if (!fileName) return directory
  if (/[\\/]$/.test(directory)) return `${directory}${fileName}`
  // Windows paths use backslashes (or a drive letter); POSIX paths use '/'.
  const separator = directory.includes('\\') || /^[a-zA-Z]:/.test(directory) ? '\\' : '/'
  return `${directory}${separator}${fileName}`
}

function defaultSavePath(preferredPath: string, lastSaveDir: string): string {
  if (!lastSaveDir) return preferredPath
  const fileName = pathFileName(preferredPath)
  return joinPath(lastSaveDir, fileName || preferredPath)
}

function promoteRecentModel(value: RecentModels, kind: ModelKind, modelId: string): RecentModels {
  const id = modelId.trim()
  if (!id) return value
  return {
    ...value,
    [kind]: [id, ...(value[kind] ?? []).filter((existing) => existing !== id)].slice(0, MAX_RECENT_MODELS),
  }
}

function createJobStats(): JobStats {
  return JOB_KINDS.reduce((stats, kind) => {
    stats[kind] = { running: 0, queued: 0, completed: 0, failed: 0, lastMs: null, oldestStartedAt: null }
    return stats
  }, {} as JobStats)
}

function createJobQueues(): Record<JobKind, LocalJob[]> {
  return JOB_KINDS.reduce((queues, kind) => {
    queues[kind] = []
    return queues
  }, {} as Record<JobKind, LocalJob[]>)
}

function createJobStartQueues(): Record<JobKind, number[]> {
  return JOB_KINDS.reduce((queues, kind) => {
    queues[kind] = []
    return queues
  }, {} as Record<JobKind, number[]>)
}

function createJobCounts(value = 0): Record<JobKind, number> {
  return JOB_KINDS.reduce((counts, kind) => {
    counts[kind] = value
    return counts
  }, {} as Record<JobKind, number>)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function waitForNextFrame(): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())))
}

function formatDate(value: string): string {
  if (!value) return 'Never'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return 'Unknown'
  return parsed.toLocaleString()
}

function videoModeSuffix(model: ModelRecord | undefined): string {
  if (!model || model.kind !== 'video') return ''
  const controls = model.controls ?? {}
  const haystack = [
    model.id,
    typeof controls.modelType === 'string' ? controls.modelType : '',
  ].join(' ').toLowerCase()
  if (haystack.includes('video-to-video')) return 'V2V'
  if (haystack.includes('image-to-video')) return 'I2V'
  if (haystack.includes('text-to-video')) return 'T2V'
  if (controls.supportsSourceVideo === true) return 'V2V'
  if (controls.supportsSourceImage === true) return 'I2V'
  if (controls.supportsTextToVideo === true) return 'T2V'
  return ''
}

function modelDisplayName(model: ModelRecord): string {
  const name = (model.name || model.id).trim()
  const suffix = videoModeSuffix(model)
  if (!suffix || new RegExp(`\\(${suffix}\\)`, 'i').test(name)) return name
  return `${name} (${suffix})`
}

function modelList(cache: ModelCache, overrides: Overrides, kind: ModelKind): ModelRecord[] {
  const hidden = new Set(overrides.hidden[kind] ?? [])
  const stock = cache[kindToCacheKey[kind]] ?? []
  const custom = overrides.custom[kind] ?? []
  const byId = new Map<string, ModelRecord>()
  // Catalog entries from "Get latest from Venice" win over a custom entry with
  // the same id: they carry the live controls (aspect ratios, resolutions, ...).
  for (const model of [...custom, ...stock]) {
    if (!hidden.has(model.id)) byId.set(model.id, model)
  }
  return Array.from(byId.values()).sort((a, b) => modelDisplayName(a).localeCompare(modelDisplayName(b)))
}

function sortModelsByRecent(models: ModelRecord[], recentIds: string[] = []): ModelRecord[] {
  if (recentIds.length === 0) return models
  const byId = new Map(models.map((model) => [model.id, model]))
  const used = new Set<string>()
  const recent = recentIds.flatMap((id) => {
    const model = byId.get(id)
    if (!model) return []
    used.add(id)
    return [model]
  })
  return [...recent, ...models.filter((model) => !used.has(model.id))]
}

function firstModelId(models: ModelRecord[]): string {
  return models[0]?.id ?? ''
}

function selectedOrFirstModelId(
  models: ModelRecord[],
  selectedModels: Partial<Record<ModelKind, string>> | undefined,
  kind: ModelKind,
): string {
  const selected = selectedModels?.[kind]?.trim() ?? ''
  return selected && models.some((model) => model.id === selected)
    ? selected
    : firstModelId(models)
}

// Venice pairs a generation model with an edit sibling: "seedream-v5-5" and
// "seedream-v5-5-edit". When a selection holds the id from the wrong side of the
// pair, return the sibling that belongs in this list.
function pairedModelId(models: ModelRecord[], id: string, kind: 'image' | 'edit'): string {
  if (!id || models.some((model) => model.id === id)) return ''
  const sibling = kind === 'edit' ? `${id}-edit` : id.replace(/-edit$/, '')
  return sibling !== id && models.some((model) => model.id === sibling) ? sibling : ''
}

// Venice image inputs take PNG or JPEG. Anything else (WebP, GIF, AVIF, ...) is converted to PNG.
async function normalizeImageDataUrl(dataUrl: string): Promise<string> {
  if (!dataUrl.startsWith('data:') || /^data:image\/(png|jpeg);/i.test(dataUrl)) return dataUrl
  return convertImageDataUrl(dataUrl, 'image/png')
}

async function imageFileToDataUrl(file: File): Promise<string> {
  let dataUrl = await fileToDataUrl(file)
  if (!dataUrl.startsWith('data:image/')) {
    const mimeType = imageMimeFromName(file.name) || 'image/png'
    dataUrl = dataUrl.replace(/^data:[^;,]*/, `data:${mimeType}`)
  }
  return normalizeImageDataUrl(dataUrl)
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('File read failed'))
    reader.readAsDataURL(file)
  })
}

function dataUrlToImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Failed to load image data'))
    image.src = dataUrl
  })
}

function canvasToDataUrl(canvas: HTMLCanvasElement, mimeType: string): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error(`Failed to convert image to ${mimeType}`))
        return
      }
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(reader.error ?? new Error('Image conversion failed'))
      reader.readAsDataURL(blob)
    }, mimeType)
  })
}

async function convertImageDataUrl(dataUrl: string, mimeType: string): Promise<string> {
  const image = await dataUrlToImage(dataUrl)
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth || image.width
  canvas.height = image.naturalHeight || image.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Image conversion is not available')
  context.drawImage(image, 0, 0)
  return canvasToDataUrl(canvas, mimeType)
}

async function flipImageDataUrlHorizontal(dataUrl: string): Promise<string> {
  const image = await dataUrlToImage(dataUrl)
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth || image.width
  canvas.height = image.naturalHeight || image.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Image flip is not available')
  context.translate(canvas.width, 0)
  context.scale(-1, 1)
  context.drawImage(image, 0, 0)
  const mimeType = dataUrl.match(/^data:([^;,]+)/)?.[1] || 'image/png'
  return canvasToDataUrl(canvas, mimeType)
}

function rawControlArray(model: ModelRecord | undefined, key: string): string[] {
  const value = model?.controls?.[key]
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? value : []
}

function controlArray(model: ModelRecord | undefined, key: string, fallback: string[]): string[] {
  const value = rawControlArray(model, key)
  return value.length > 0 ? value : fallback
}

function supportedControlArray(model: ModelRecord | undefined, key: string, fallback: string[]): string[] {
  if (!model) return fallback
  if (!Object.prototype.hasOwnProperty.call(model.controls ?? {}, key)) return fallback
  return rawControlArray(model, key)
}

function controlString(model: ModelRecord | undefined, key: string): string {
  const value = model?.controls?.[key]
  return typeof value === 'string' ? value : ''
}

function selectedControlOption(options: string[], current: string, preferred = ''): string {
  if (options.includes(current)) return current
  if (preferred && options.includes(preferred)) return preferred
  return options[0] ?? ''
}

function controlBool(model: ModelRecord | undefined, key: string, fallback: boolean): boolean {
  const value = model?.controls?.[key]
  return typeof value === 'boolean' ? value : fallback
}

function controlNumber(model: ModelRecord | undefined, key: string, fallback: number): number {
  const value = numberFromValue(model?.controls?.[key])
  return value === null ? fallback : value
}

function durationControlNumber(model: ModelRecord | undefined, key: string, fallback: number): number {
  const duration = model?.controls?.durationSeconds
  const value = duration && typeof duration === 'object'
    ? numberFromValue((duration as Record<string, unknown>)[key])
    : null
  return value === null ? fallback : value
}

function durationBounds(model: ModelRecord | undefined, fallback: DurationBounds): DurationBounds {
  const min = durationControlNumber(model, 'min', fallback.min)
  const max = durationControlNumber(model, 'max', fallback.max)
  const defaultValue = durationControlNumber(model, 'default', fallback.defaultValue)
  return {
    min,
    max: Math.max(min, max),
    defaultValue: Math.min(Math.max(defaultValue, min), Math.max(min, max)),
  }
}

function formatDurationInput(value: number): string {
  return String(value)
}

function normalizeDurationInput(value: string, bounds: DurationBounds): string {
  const parsed = Number(value)
  const candidate = Number.isFinite(parsed) ? parsed : bounds.defaultValue
  return formatDurationInput(Math.min(bounds.max, Math.max(bounds.min, candidate)))
}

function validateDurationInput(value: string, bounds: DurationBounds, model: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) throw new Error('Duration seconds must be a number')
  if (parsed < bounds.min) throw new Error(`Duration seconds must be at least ${formatDurationInput(bounds.min)} for ${model}`)
  if (parsed > bounds.max) throw new Error(`Duration seconds must be ${formatDurationInput(bounds.max)} or less for ${model}`)
  return formatDurationInput(parsed)
}

function formatFileSize(bytes: number): string {
  return formatByteCount(bytes)
}

function formatByteCount(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString()} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function updateTargetLabel(target?: UpdateTarget): string {
  switch (target) {
    case 'windowsSetup':
      return 'Installed Windows app'
    case 'windowsPortable':
      return 'Portable Windows app'
    case 'releasePage':
      return 'GitHub release page'
    default:
      return 'Update source'
  }
}

function updateDownloadLabel(result: UpdateCheckResult): string {
  if (!result.recommendedAsset) return 'Release'
  if (result.updateTarget === 'windowsSetup') return 'Download setup'
  if (result.updateTarget === 'windowsPortable') return 'Download portable'
  return 'Download'
}

function updateRunLabel(result: UpdateCheckResult): string {
  if (result.updateTarget === 'windowsSetup') return 'Run setup'
  if (result.updateTarget === 'windowsPortable') return 'Open portable'
  return 'Open update'
}

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, ms / 1000)
  if (seconds < 60) {
    return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`
  }

  const wholeSeconds = Math.round(seconds)
  const minutes = Math.floor(wholeSeconds / 60)
  const remainingSeconds = String(wholeSeconds % 60).padStart(2, '0')
  return `${minutes}m ${remainingSeconds}s`
}

function metadataValue(metadata: unknown, path: string[]): unknown {
  let current = metadata
  for (const key of path) {
    if (!current || typeof current !== 'object' || !(key in current)) return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

function metadataText(metadata: unknown, paths: string[][]): string {
  for (const path of paths) {
    const value = metadataValue(metadata, path)
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function mediaDownloadUrl(raw: unknown): string {
  return metadataText(raw, [
    ['download_url'],
    ['downloadUrl'],
    ['url'],
    ['data', 'download_url'],
    ['data', 'downloadUrl'],
    ['data', 'url'],
  ])
}

function resultModelLabel(result: MediaResult): string {
  return metadataText(result.metadata, [
    ['model'],
    ['request', 'model'],
    ['raw', 'model'],
    ['raw', 'request', 'model'],
    ['raw', 'data', 'model'],
  ])
}

function isTranscribableFile(file: File): boolean {
  if (file.type.startsWith('audio/') || file.type.startsWith('video/')) return true
  return TRANSCRIBE_FILE_EXTENSION.test(file.name)
}

const IMAGE_EXTENSION_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
}

const IS_LINUX_DESKTOP = typeof navigator !== 'undefined' && /Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent)

function imageMimeFromName(name: string): string {
  return IMAGE_EXTENSION_MIME[name.toLowerCase().split('.').pop() ?? ''] ?? ''
}

// Some Linux file managers drop files without a MIME type, so the file name counts too.
function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || (!file.type && imageMimeFromName(file.name) !== '')
}

// Local image files named in a drop's `text/uri-list` (how some Linux drops arrive instead of file objects).
// A local path as a file:// URL, each segment escaped (spaces, #, ? and non-ASCII names).
function fileUrlForPath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const rooted = normalized.startsWith('/') ? normalized : `/${normalized}`
  return `file://${rooted.split('/').map((segment, index) => (index === 1 && /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment))).join('/')}`
}

function droppedImagePaths(dataTransfer: DataTransfer): string[] {
  const text = dataTransfer.getData('text/uri-list') || dataTransfer.getData('text/plain')
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('file://'))
    .map((line) => {
      try {
        return decodeURIComponent(new URL(line).pathname)
      } catch {
        return ''
      }
    })
    .filter((path) => imageMimeFromName(path) !== '')
}

// What a native (Linux) window drop hands over: a local path for files from a file manager,
// an asset.localhost or data: URL for a result dragged inside the app, or a web address for an
// image dragged out of a browser. Resolves it to an image data URL.
async function loadNativeDropImage(paths: string[]): Promise<string | null> {
  for (const raw of paths) {
    const entry = raw.trim()
    if (!entry) continue
    if (entry.startsWith('data:image/')) return entry
    const asset = entry.match(/^(?:https?:\/\/)?asset\.localhost\/(.+)$/i) ?? entry.match(/^asset:\/\/localhost\/(.+)$/i)
    if (asset) {
      let path = asset[1].split(/[?#]/)[0]
      if (/%[0-9a-f]{2}/i.test(path)) {
        try {
          path = decodeURIComponent(path)
        } catch {
          // keep it as is
        }
      }
      return invoke<string>('read_dropped_image', { path: path.startsWith('/') ? path : `/${path}` })
    }
    if (/^https?:\/\//i.test(entry)) return invoke<string>('read_dropped_image_url', { url: entry })
    if (entry.startsWith('/') && imageMimeFromName(entry.split(/[?#]/)[0]) !== '') {
      return invoke<string>('read_dropped_image', { path: entry })
    }
  }
  return null
}

const VIDEO_UPSCALE_MAX_SECONDS = 300

// A video file's length in seconds, read from its metadata (0 when the webview cannot tell).
function videoFileSeconds(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    let settled = false
    const finish = (seconds: number) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      URL.revokeObjectURL(url)
      video.removeAttribute('src')
      resolve(Number.isFinite(seconds) && seconds > 0 ? seconds : 0)
    }
    const timer = window.setTimeout(() => finish(0), 10000)
    video.preload = 'metadata'
    video.muted = true
    video.onloadedmetadata = () => finish(video.duration)
    video.onerror = () => finish(0)
    video.src = url
  })
}

const MEDIA_EXTENSION_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  flac: 'audio/flac',
}

// A local path from a native (Linux) drop, out of a plain path or a file:// address.
function nativeDropLocalPath(raw: string): string {
  const entry = raw.trim()
  if (entry.startsWith('/')) return entry.split(/[?#]/)[0]
  if (entry.startsWith('file://')) {
    try {
      return decodeURIComponent(new URL(entry).pathname)
    } catch {
      return ''
    }
  }
  return ''
}

// The first dropped video/audio file that a media slot's `accept` list takes, read natively into a File.
async function loadNativeDropMedia(paths: string[], accept: string): Promise<File | null> {
  for (const raw of paths) {
    const path = nativeDropLocalPath(raw)
    if (!path) continue
    const name = path.split('/').pop() ?? path
    const type = MEDIA_EXTENSION_MIME[name.toLowerCase().split('.').pop() ?? ''] ?? ''
    if (!type) continue
    const probe = new File([], name, { type })
    if (!fileMatchesAccept(probe, accept)) continue
    const bytes = await invoke<ArrayBuffer>('read_dropped_media', { path })
    return new File([bytes], name, { type })
  }
  return null
}

function nativeDropHasMedia(paths: string[]): boolean {
  return paths.some((raw) => {
    const path = nativeDropLocalPath(raw)
    return path !== '' && (MEDIA_EXTENSION_MIME[path.toLowerCase().split('.').pop() ?? ''] ?? '') !== ''
  })
}

function fileMatchesAccept(file: File, accept: string): boolean {
  const fileName = file.name.toLowerCase()
  const fileType = file.type.toLowerCase()

  return accept
    .split(',')
    .map((rule) => rule.trim().toLowerCase())
    .filter(Boolean)
    .some((rule) => {
      if (rule.startsWith('.')) return fileName.endsWith(rule)
      if (rule.endsWith('/*')) return fileType.startsWith(rule.slice(0, -1))
      return fileType === rule
    })
}

function clipboardFile(items: DataTransferItemList): File | null {
  for (const item of Array.from(items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      return item.getAsFile()
    }
  }
  return null
}

function tooltipElement(target: EventTarget | null): HTMLElement | null {
  return target instanceof HTMLElement ? target.closest<HTMLElement>('[data-tooltip], [title], [aria-label]') : null
}

function tooltipText(element: HTMLElement): string {
  const text = element.dataset.tooltip || element.getAttribute('title') || element.getAttribute('aria-label') || ''
  if (element.hasAttribute('title')) {
    element.dataset.tooltip = text
    if (!element.hasAttribute('aria-label')) {
      element.setAttribute('aria-label', text)
    }
    element.removeAttribute('title')
  }
  return text.trim()
}

function classNames(...items: Array<string | false | null | undefined>): string {
  return items.filter(Boolean).join(' ')
}

function createResultGroup(results: MediaResult[], title: string): ResultGroup {
  const kind = results[0]?.kind ?? 'media'
  return {
    id: `${kind}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    kind,
    title,
    results,
  }
}

function mediaResultWithMetadata(result: MediaResult, metadata: Record<string, unknown>): MediaResult {
  const existingMetadata = result.metadata && typeof result.metadata === 'object' && !Array.isArray(result.metadata)
    ? result.metadata as Record<string, unknown>
    : {}
  return {
    ...result,
    metadata: {
      ...existingMetadata,
      ...metadata,
    },
  }
}

function resultVariantIndex(result: MediaResult): number {
  const metadata = result.metadata && typeof result.metadata === 'object' && !Array.isArray(result.metadata)
    ? result.metadata as Record<string, unknown>
    : {}
  const value = metadata.variantIndex
  return typeof value === 'number' && Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER
}

function formatBuildVersion(version: string): string {
  const trimmed = version.trim()
  const match = trimmed.match(/^(\d{4})\.(\d{1,2})\.(\d{7,8})(?:\+(g[0-9a-f]+(?:\.dirty)?))?$/i)
  if (!match) return trimmed ? `ver ${trimmed}` : 'ver dev'

  const [, year, month, patch, commit] = match
  const day = patch.slice(0, -6).padStart(2, '0')
  const builtDate = `${year}-${month.padStart(2, '0')}-${day}`
  return commit ? `ver ${builtDate} · ${commit}` : `ver ${builtDate}`
}

function numberFromValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function formatDiemBalance(value: unknown): string {
  const numericValue = numberFromValue(value)
  if (numericValue === null) return ''
  return numericValue.toLocaleString(undefined, {
    maximumFractionDigits: numericValue >= 10 ? 1 : 3,
  })
}

function formatDiemPercent(snapshot: DiemBalanceSnapshot | null): string {
  if (!snapshot) return ''
  const reportedPercent = numberFromValue(snapshot.percentRemaining)
  const balance = numberFromValue(snapshot.diemBalance)
  const allocation = numberFromValue(snapshot.diemEpochAllocation)
  const derivedPercent = reportedPercent ?? (
    balance !== null && allocation !== null && allocation > 0
      ? (balance / allocation) * 100
      : null
  )
  if (derivedPercent === null || !Number.isFinite(derivedPercent)) return ''
  const clamped = Math.max(0, Math.min(100, derivedPercent))
  return `${Math.round(clamped).toLocaleString()}%`
}

function diemRailLabel(
  snapshot: DiemBalanceSnapshot | null,
  refreshing: boolean,
  keyConfigured: boolean,
): string {
  if (!keyConfigured) return 'DIEM key needed'
  if (!snapshot) return refreshing ? 'DIEM checking...' : 'DIEM --'
  if (snapshot.error) return 'DIEM ERR'
  const percent = formatDiemPercent(snapshot)
  if (percent) return `${percent} DIEM left`
  const balance = formatDiemBalance(snapshot.diemBalance)
  return balance ? `${balance} DIEM` : 'DIEM --'
}

function diemRailTitle(
  snapshot: DiemBalanceSnapshot | null,
  keyConfigured: boolean,
): string {
  if (!keyConfigured) return 'Save a Venice API key to check DIEM left.'
  if (!snapshot) return 'DIEM left checks every 3 minutes when enabled.'
  if (snapshot.error) return snapshot.error
  if (snapshot.warning) return snapshot.warning
  return snapshot.percentRemaining !== null && snapshot.percentRemaining !== undefined
    ? 'DIEM percentage left. Refreshes every 3 minutes.'
    : 'DIEM percentage unavailable; showing balance fallback.'
}

function mixBurnSeed64(value: bigint): bigint {
  let mixed = value & BURN_SEED_MASK
  mixed = ((mixed ^ (mixed >> 30n)) * 0xbf58476d1ce4e5b9n) & BURN_SEED_MASK
  mixed = ((mixed ^ (mixed >> 27n)) * 0x94d049bb133111ebn) & BURN_SEED_MASK
  return (mixed ^ (mixed >> 31n)) & BURN_SEED_MASK
}

function cryptoSeed64(): bigint {
  try {
    const values = new Uint32Array(2)
    window.crypto?.getRandomValues(values)
    return ((BigInt(values[0]) << 32n) ^ BigInt(values[1])) & BURN_SEED_MASK
  } catch {
    return 0n
  }
}

function createBurnSeed(): bigint {
  const timestamp = BigInt(Date.now())
  const precisionTime = BigInt(Math.floor(performance.now() * 1000))
  return mixBurnSeed64((timestamp << 20n) ^ precisionTime ^ cryptoSeed64())
}

function formatBurnSeed(seed: bigint): string {
  return `0x${(seed & BURN_SEED_MASK).toString(16).padStart(16, '0')}`
}

function StartupSplash() {
  return (
    <div className="startup-splash" role="status" aria-live="polite">
      <div className="startup-splash-inner">
        <img src={APP_ICON_URL} alt="" decoding="sync" loading="eager" />
        <strong>Venice Media Local</strong>
        <span>
          <Loader2 className="spin" size={14} />
          Loading...
        </span>
      </div>
    </div>
  )
}

function AgentControlBusyModal({ message }: { message: string }) {
  return (
    <div className="busy-modal-backdrop" role="status" aria-live="polite" aria-label={message}>
      <div className="busy-modal">
        <Loader2 className="spin" size={28} />
        <strong>{message}</strong>
        <span>This can take a moment.</span>
      </div>
    </div>
  )
}

export function App() {
  const [mode, setMode] = useState<ModeId>('image')
  const [models, setModels] = useState<ModelCache>(fallbackModels)
  const [settings, setSettings] = useState<AppSettings>({ theme: readStoredTheme(), outputDir: '', writeMetadataSidecars: true, privateSession: false, genericFilenames: false, showDiemBalance: false, enableAgentControl: false, agentControlPort: DEFAULT_AGENT_CONTROL_PORT, agentControlBindAll: false, agentControlToken: undefined, selectedModels: {} })
  const [agentControlPortDraft, setAgentControlPortDraft] = useState(String(DEFAULT_AGENT_CONTROL_PORT))
  const [startupReady, setStartupReady] = useState(false)
  const [startupTimingSummary, setStartupTimingSummary] = useState<StartupTimingSummary | null>(null)
  const [showStartupTimingDetails, setShowStartupTimingDetails] = useState(false)
  const updateCheckStartedRef = useRef(false)
  const [updateCheck, setUpdateCheck] = useState<UpdateCheckResult | null>(null)
  const [updateChecking, setUpdateChecking] = useState(false)
  const [updateError, setUpdateError] = useState('')
  const [downloadedInstallerPath, setDownloadedInstallerPath] = useState('')
  const [keyConfigured, setKeyConfigured] = useState(false)
  const [buildVersion, setBuildVersion] = useState('')
  const [agentControlAddress, setAgentControlAddress] = useState('')
  const burnSeedRef = useRef(createBurnSeed())
  const modeRef = useRef<ModeId>('image')
  const [burnSeed, setBurnSeed] = useState(() => formatBurnSeed(burnSeedRef.current))
  const [apiKey, setApiKey] = useState('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [tooltip, setTooltip] = useState('')
  const [loading, setLoading] = useState(false)
  const [agentControlBusyMessage, setAgentControlBusyMessage] = useState('')
  const [actionStartedAt, setActionStartedAt] = useState<number | null>(null)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [lastActionMs, setLastActionMs] = useState<number | null>(null)
  const [overrides, setOverrides] = useState<Overrides>(() => readOverrides())
  const [recentModels, setRecentModels] = useState<RecentModels>(() => readRecentModels())
  const [lastSaveDir, setLastSaveDir] = useState(() => readLastSaveDir())
  const [concurrency, setConcurrency] = useState<JobConcurrency>(() => readConcurrency())
  const [jobStats, setJobStats] = useState<JobStats>(() => createJobStats())
  const [remoteQueues, setRemoteQueues] = useState<RemoteQueueJob[]>([])
  const [diemSnapshot, setDiemSnapshot] = useState<DiemBalanceSnapshot | null>(null)
  const [diemRefreshing, setDiemRefreshing] = useState(false)
  const [jobClock, setJobClock] = useState(0)
  const [resultGroups, setResultGroups] = useState<ResultGroup[]>([])
  const jobQueuesRef = useRef<Record<JobKind, LocalJob[]>>(createJobQueues())
  const runningJobsRef = useRef<Record<JobKind, number>>(createJobCounts())
  const runningJobStartsRef = useRef<Record<JobKind, number[]>>(createJobStartQueues())
  const cancelledRemoteQueueIdsRef = useRef(new Set<string>())
  const concurrencyRef = useRef<JobConcurrency>(concurrency)
  const selectedModelsRef = useRef<Partial<Record<ModelKind, string>>>({})
  const pointerSeedRef = useRef(0n)
  const pointerFrameRef = useRef<number | null>(null)

  const rawImageModels = useMemo(() => modelList(models, overrides, 'image'), [models, overrides])
  const rawEditModels = useMemo(() => modelList(models, overrides, 'edit'), [models, overrides])
  const rawVideoModels = useMemo(() => modelList(models, overrides, 'video'), [models, overrides])
  const rawMusicModels = useMemo(() => modelList(models, overrides, 'music'), [models, overrides])
  const rawSfxModels = useMemo(() => modelList(models, overrides, 'sfx'), [models, overrides])
  const rawVoiceModels = useMemo(() => modelList(models, overrides, 'voice'), [models, overrides])
  const rawTranscribeModels = useMemo(() => modelList(models, overrides, 'transcribe'), [models, overrides])
  const imageModels = useMemo(() => sortModelsByRecent(rawImageModels, recentModels.image), [rawImageModels, recentModels.image])
  const editModels = useMemo(() => sortModelsByRecent(rawEditModels, recentModels.edit), [rawEditModels, recentModels.edit])
  const videoModels = useMemo(() => sortModelsByRecent(rawVideoModels, recentModels.video), [rawVideoModels, recentModels.video])
  const musicModels = useMemo(() => sortModelsByRecent(rawMusicModels, recentModels.music), [rawMusicModels, recentModels.music])
  const sfxModels = useMemo(() => sortModelsByRecent(rawSfxModels, recentModels.sfx), [rawSfxModels, recentModels.sfx])
  const voiceModels = useMemo(() => sortModelsByRecent(rawVoiceModels, recentModels.voice), [rawVoiceModels, recentModels.voice])
  const transcribeModels = useMemo(() => sortModelsByRecent(rawTranscribeModels, recentModels.transcribe), [rawTranscribeModels, recentModels.transcribe])

  const [imageModel, setImageModel] = useState('')
  const [editModel, setEditModel] = useState('')
  const [videoModel, setVideoModel] = useState('')
  const [musicModel, setMusicModel] = useState('')
  const [sfxModel, setSfxModel] = useState('')
  const [voiceModel, setVoiceModel] = useState('')
  const [transcribeModel, setTranscribeModel] = useState('')

  const [imageTitle, setImageTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [negativePrompt, setNegativePrompt] = useState('')
  const [aspectRatio, setAspectRatio] = useState(() => readMediaControlPreferences().image.aspectRatio)
  const [imageResolution, setImageResolution] = useState(() => readMediaControlPreferences().image.resolution)
  const [imageFormat, setImageFormat] = useState(() => readMediaControlPreferences().image.format)
  const [variants, setVariants] = useState(() => readMediaControlPreferences().image.variants)
  const [steps, setSteps] = useState(() => readMediaControlPreferences().image.steps)
  const [cfgScale, setCfgScale] = useState(() => readMediaControlPreferences().image.cfgScale)
  const [seed, setSeed] = useState(() => readMediaControlPreferences().image.seed)
  const [lockSeed, setLockSeed] = useState(() => readMediaControlPreferences().image.lockSeed)
  const [randomSeed, setRandomSeed] = useState(() => readMediaControlPreferences().image.randomSeed)
  const [hideWatermark, setHideWatermark] = useState(() => readMediaControlPreferences().image.hideWatermark)

  const [sourceImage, setSourceImage] = useState('')
  const [sourceVideo, setSourceVideo] = useState('')
  // Length of the loaded source video and how many seconds of it to upscale (Topaz takes at most 300).
  const [sourceVideoSeconds, setSourceVideoSeconds] = useState(0)
  const [upscaleSeconds, setUpscaleSeconds] = useState(VIDEO_UPSCALE_MAX_SECONDS)
  const [endImage, setEndImage] = useState('')
  const [sourceAudio, setSourceAudio] = useState('')
  // Reference-to-video (R2V) multimodal inputs. Order maps to the <Image N>,
  // <Video N>, <Audio N> prompt tokens consumed by seedance-2-0-reference-to-video
  // and the other *-reference-to-video models.
  const [referenceImages, setReferenceImages] = useState<string[]>(() => Array(VIDEO_REFERENCE_IMAGE_LIMIT).fill(''))
  const [referenceVideos, setReferenceVideos] = useState<string[]>(() => Array(VIDEO_REFERENCE_VIDEO_LIMIT).fill(''))
  const [referenceAudios, setReferenceAudios] = useState<string[]>(() => Array(VIDEO_REFERENCE_AUDIO_LIMIT).fill(''))
  const [editSourceImages, setEditSourceImages] = useState<string[]>(() => Array(EDIT_SOURCE_LIMIT).fill(''))
  const [editAspectRatio, setEditAspectRatio] = useState(() => readMediaControlPreferences().edit.aspectRatio)
  const [editResolution, setEditResolution] = useState(() => readMediaControlPreferences().edit.resolution)
  const [upscaleScale, setUpscaleScale] = useState<UpscaleScale>(() => readMediaControlPreferences().edit.upscaleScale)
  const [videoDuration, setVideoDuration] = useState(() => readMediaControlPreferences().video.duration)
  const [videoResolution, setVideoResolution] = useState(() => readMediaControlPreferences().video.resolution)
  const [videoAspectRatio, setVideoAspectRatio] = useState(() => readMediaControlPreferences().video.aspectRatio)
  const [videoVariants, setVideoVariants] = useState(() => readMediaControlPreferences().video.variants)
  const [videoUpscaleFactor, setVideoUpscaleFactor] = useState<VideoUpscaleFactor>(() => readMediaControlPreferences().video.upscaleFactor)

  const [lyrics, setLyrics] = useState('')
  const [musicDuration, setMusicDuration] = useState(() => readStoredDuration(STORAGE_MUSIC_DURATION, DEFAULT_MUSIC_DURATION_SECONDS))
  const [sfxDuration, setSfxDuration] = useState(() => readStoredDuration(STORAGE_SFX_DURATION, DEFAULT_SFX_DURATION_SECONDS))
  const [instrumental, setInstrumental] = useState(false)
  const [lyricsOptimizer, setLyricsOptimizer] = useState(false)

  const [voiceText, setVoiceText] = useState('The quick brown fox jumps over the lazy dog.')
  const [voiceName, setVoiceName] = useState('')
  const [voiceSpeed, setVoiceSpeed] = useState(1)
  const [voiceFormat, setVoiceFormat] = useState('mp3')
  const [voiceStyle, setVoiceStyle] = useState('')

  const [transcribeAudio, setTranscribeAudio] = useState('')
  const [transcribeFileName, setTranscribeFileName] = useState('')
  const [transcribeMimeType, setTranscribeMimeType] = useState('')
  const [transcribeFileSize, setTranscribeFileSize] = useState(0)
  const [transcribeLanguage, setTranscribeLanguage] = useState('')
  const [transcribeResponseFormat, setTranscribeResponseFormat] = useState('json')
  const [transcribeTimestamps, setTranscribeTimestamps] = useState(false)

  const [managerKind, setManagerKind] = useState<ModelKind>('image')
  const [customModelId, setCustomModelId] = useState('')
  const [customModelName, setCustomModelName] = useState('')

  function updateBurnSeed(extra: bigint, publish = modeRef.current === 'settings') {
    const next = mixBurnSeed64(burnSeedRef.current ^ extra ^ BigInt(Date.now()))
    burnSeedRef.current = next
    if (publish) setBurnSeed(formatBurnSeed(next))
  }

  function rememberModelUse(kind: ModelKind, modelId: string) {
    if (!modelId.trim()) return
    setRecentModels((existing) => {
      const next = promoteRecentModel(existing, kind, modelId)
      writeRecentModels(next)
      return next
    })
  }

  function mixPointerBurnSeed(event: MouseEvent<HTMLDivElement>) {
    const x = BigInt(Math.max(0, Math.trunc(event.clientX)))
    const y = BigInt(Math.max(0, Math.trunc(event.clientY)))
    const movementX = BigInt(Math.max(0, Math.trunc(event.movementX + 8192)))
    const movementY = BigInt(Math.max(0, Math.trunc(event.movementY + 8192)))
    pointerSeedRef.current ^= (x << 48n) ^ (y << 32n) ^ (movementX << 16n) ^ movementY ^ BigInt(Date.now())

    if (pointerFrameRef.current !== null) return
    pointerFrameRef.current = window.requestAnimationFrame(() => {
      pointerFrameRef.current = null
      const pointerSeed = pointerSeedRef.current
      pointerSeedRef.current = 0n
      updateBurnSeed(pointerSeed)
    })
  }

  // Linux: the webview does not deliver file drops to the page (it opens the file instead), so the
  // window takes them natively (tauri.linux.conf.json) and hands the path to the picker under the
  // pointer, or to the first empty picker on screen that takes that kind of file: image pickers
  // for images, media slots (source video, audio, reference videos) for video and audio.
  // Other platforms use the HTML drop events.
  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    const DROP_TARGETS = '[data-image-drop-target], [data-media-drop-target]'
    const visibleTargets = (selector: string) =>
      Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((element) => element.offsetParent !== null)
    const pickerAt = (position: { x: number; y: number } | undefined) => {
      if (!position) return null
      for (const scale of [window.devicePixelRatio || 1, 1]) {
        const hit = document.elementFromPoint(position.x / scale, position.y / scale)?.closest<HTMLElement>(DROP_TARGETS)
        if (hit) return hit
      }
      return null
    }
    const highlight = (target: HTMLElement | null) => {
      for (const element of document.querySelectorAll('.source-input.dragging-native')) {
        if (element !== target) element.classList.remove('dragging-native', 'dragging')
      }
      target?.classList.add('dragging-native', 'dragging')
    }
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload
        if (payload.type === 'over' || payload.type === 'enter') {
          highlight(pickerAt(payload.position))
          return
        }
        highlight(null)
        if (payload.type !== 'drop') return
        if (payload.paths.length === 0) return
        const hovered = pickerAt(payload.position)
        const mediaTarget = hovered?.hasAttribute('data-media-drop-target')
          ? hovered
          : !hovered && nativeDropHasMedia(payload.paths)
            ? (() => {
                const slots = visibleTargets('[data-media-drop-target]').filter((element) =>
                  payload.paths.some((raw) => {
                    const path = nativeDropLocalPath(raw)
                    const name = path.split('/').pop() ?? ''
                    const type = MEDIA_EXTENSION_MIME[name.toLowerCase().split('.').pop() ?? ''] ?? ''
                    return type !== '' && fileMatchesAccept(new File([], name, { type }), element.dataset.mediaDropTarget ?? '')
                  }),
                )
                return slots.find((element) => !element.classList.contains('loaded')) ?? slots[0] ?? null
              })()
            : null
        if (mediaTarget) {
          loadNativeDropMedia(payload.paths, mediaTarget.dataset.mediaDropTarget ?? '')
            .then((file) => {
              if (file) mediaTarget.dispatchEvent(new CustomEvent('venice-media-drop', { detail: file }))
              else setError('That slot does not take the dropped file.')
            })
            .catch((err) => setError(`Could not load that file: ${String(err)}`))
          return
        }
        if (!hovered && nativeDropHasMedia(payload.paths)) {
          setError('Choose a video model with a video or audio slot and drop the file there.')
          return
        }
        const visible = visibleTargets('[data-image-drop-target]')
        const target = hovered ?? visible.find((element) => !element.classList.contains('loaded')) ?? visible[0]
        if (!target) {
          setError('Open Edit (or another tab with an image slot) and drop the image there.')
          return
        }
        loadNativeDropImage(payload.paths)
          .then((dataUrl) => {
            if (dataUrl) target.dispatchEvent(new CustomEvent('venice-image-drop', { detail: dataUrl }))
            else setError('That drop holds no image file.')
          })
          .catch((err) => setError(`Could not load that image: ${String(err)}`))
      })
      .then((stop) => {
        if (disposed) stop()
        else unlisten = stop
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  // Linux: WebKitGTK fires no paste event on the image slots (they are not editable) and its
  // clipboard API cannot read images, so Ctrl+V reads the clipboard natively and loads the image
  // into the focused slot, the slot under the pointer, or the first empty one on screen.
  useEffect(() => {
    if (!IS_LINUX_DESKTOP) return
    let pointer: { x: number; y: number } | null = null
    const onMove = (event: globalThis.MouseEvent) => {
      pointer = { x: event.clientX, y: event.clientY }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'v') return
      const active = document.activeElement
      if (active instanceof HTMLElement && (active.matches('input, textarea, select') || active.isContentEditable)) return
      const visible = Array.from(document.querySelectorAll<HTMLElement>('[data-image-drop-target]')).filter((element) => element.offsetParent !== null)
      if (visible.length === 0) return
      const focused = active instanceof HTMLElement ? active.closest<HTMLElement>('[data-image-drop-target]') : null
      const hovered = pointer ? document.elementFromPoint(pointer.x, pointer.y)?.closest<HTMLElement>('[data-image-drop-target]') ?? null : null
      const target = focused ?? hovered ?? visible.find((element) => !element.classList.contains('loaded')) ?? visible[0]
      event.preventDefault()
      invoke<string | null>('read_clipboard_image')
        .then((dataUrl) => {
          if (dataUrl) target.dispatchEvent(new CustomEvent('venice-image-drop', { detail: dataUrl }))
          else setStatus('The clipboard holds no image')
        })
        .catch((err) => setError(`Could not paste the image: ${String(err)}`))
    }
    window.addEventListener('mousemove', onMove, { passive: true })
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  // Keep a file dropped outside a picker from replacing the app with that file.
  useEffect(() => {
    const onOver = (event: globalThis.DragEvent) => event.preventDefault()
    const onDrop = (event: globalThis.DragEvent) => event.preventDefault()
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let readyTimer: number | null = null
    function finishStartup(endedAt: number) {
      const remainingMs = Math.max(0, MIN_STARTUP_SPLASH_MS - (endedAt - APP_BOOT_STARTED_AT))
      if (remainingMs > 0) {
        readyTimer = window.setTimeout(() => {
          if (!disposed) setStartupReady(true)
        }, remainingMs)
      } else {
        setStartupReady(true)
      }
    }

    const appStateRequestStartedAt = performance.now()
    call<AppState>('get_app_state')
      .then((state) => {
        if (disposed) return
        const appStateRequestEndedAt = performance.now()
        const theme = isThemeId(state.settings.theme) ? state.settings.theme : 'eva-dark'
        const selectedModels = state.settings.selectedModels ?? {}
        const summary: StartupTimingSummary = {
          frontendTotalMs: appStateRequestEndedAt - APP_BOOT_STARTED_AT,
          appStateRequestMs: appStateRequestEndedAt - appStateRequestStartedAt,
          backend: state.startupTimings,
        }
        selectedModelsRef.current = selectedModels
        setSettings({
          ...state.settings,
          theme,
          writeMetadataSidecars: state.settings.writeMetadataSidecars !== false,
          privateSession: Boolean(state.settings.privateSession),
          genericFilenames: Boolean(state.settings.genericFilenames || false),
          showDiemBalance: Boolean(state.settings.showDiemBalance),
          enableAgentControl: Boolean(state.settings.enableAgentControl || false),
          agentControlPort: Number(state.settings.agentControlPort || DEFAULT_AGENT_CONTROL_PORT),
          agentControlBindAll: Boolean(state.settings.agentControlBindAll || false),
          selectedModels,
        })
        setAgentControlPortDraft(String(state.settings.agentControlPort || DEFAULT_AGENT_CONTROL_PORT))
        applyTheme(theme)
        writeStoredTheme(theme)
        setModels(state.models)
        setBuildVersion(state.buildVersion)
        setAgentControlAddress(state.agentControlAddress)
        setStartupTimingSummary(summary)
        setStatus(formatStartupTimingStatus(summary))
        if (state.outputError) {
          setError(`Output folder unavailable (${state.settings.outputDir || 'default'}): ${state.outputError}. Check that the drive is mounted, or pick another folder in Settings.`)
        }
        logStartupTimings(summary)
        finishStartup(appStateRequestEndedAt)
      })
      .catch(() => {
        if (disposed) return
        const appStateRequestEndedAt = performance.now()
        const summary: StartupTimingSummary = {
          frontendTotalMs: appStateRequestEndedAt - APP_BOOT_STARTED_AT,
          appStateRequestMs: appStateRequestEndedAt - appStateRequestStartedAt,
        }
        setLastActionMs(null)
        setStatus('Preview mode')
        setStartupTimingSummary(summary)
        logStartupTimings(summary)
        finishStartup(appStateRequestEndedAt)
      })

    return () => {
      disposed = true
      if (readyTimer !== null) window.clearTimeout(readyTimer)
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let cleanupResults: (() => void) | null = null
    let cleanupModels: (() => void) | null = null
    let cleanupNavigation: (() => void) | null = null
    let cleanupQueue: (() => void) | null = null
    let cleanupClearResults: (() => void) | null = null
    let cleanupRemoveResultPaths: (() => void) | null = null

    const modeIds = new Set<ModeId>(modes.map((item) => item.id))

    listen<AgentResultGroupPayload>('agent:result-group', (event) => {
      const results = event.payload.results ?? []
      if (results.length === 0) return
      setResultGroups((existing) => [createResultGroup(results, event.payload.title || 'Remote Result'), ...existing])
      setStatus('Remote result completed')
      setLastActionMs(null)
    }).then((unlisten) => {
      if (disposed) unlisten()
      else cleanupResults = unlisten
    }).catch(() => undefined)

    listen<ModelCache>('agent:models', (event) => {
      setModels(event.payload)
      setStatus('Remote model refresh completed')
      setLastActionMs(null)
    }).then((unlisten) => {
      if (disposed) unlisten()
      else cleanupModels = unlisten
    }).catch(() => undefined)

    listen<AgentNavigatePayload>('agent:navigate', (event) => {
      if (!modeIds.has(event.payload.mode)) return
      setMode(event.payload.mode)
      setStatus(event.payload.status || `Remote opened ${event.payload.mode}`)
      setLastActionMs(null)
    }).then((unlisten) => {
      if (disposed) unlisten()
      else cleanupNavigation = unlisten
    }).catch(() => undefined)

    listen<AgentQueuePayload>('agent:queue', (event) => {
      const payload = event.payload
      const id = remoteQueueId(payload.kind, payload.queueId)
      if (!ACTIVE_QUEUE_STATUSES.has(payload.status.toLowerCase())) {
        setRemoteQueues((existing) => existing.filter((entry) => entry.id !== id))
        setStatus(`Remote ${JOB_LABELS[payload.kind]} ${payload.progressLabel || payload.status}`)
        if (payload.error) setError(payload.error)
        setLastActionMs(null)
        return
      }
      cancelledRemoteQueueIdsRef.current.delete(id)
      setRemoteQueues((existing) => {
        const existingEntry = existing.find((entry) => entry.id === id)
        return [
          {
            id,
            kind: payload.kind,
            queueId: payload.queueId,
            status: payload.status,
            progressLabel: payload.progressLabel,
            startedAt: existingEntry?.startedAt ?? Date.now(),
          },
          ...existing.filter((entry) => entry.id !== id),
        ]
      })
      setStatus(`Remote ${JOB_LABELS[payload.kind]} queued`)
      setLastActionMs(null)
    }).then((unlisten) => {
      if (disposed) unlisten()
      else cleanupQueue = unlisten
    }).catch(() => undefined)

    listen<{ status?: string }>('agent:clear-results', (event) => {
      setResultGroups([])
      setStatus(event.payload.status || 'Remote cleared results')
      setLastActionMs(null)
    }).then((unlisten) => {
      if (disposed) unlisten()
      else cleanupClearResults = unlisten
    }).catch(() => undefined)

    listen<AgentRemoveResultPathsPayload>('agent:remove-result-paths', (event) => {
      const removed = new Set(event.payload.paths ?? [])
      if (removed.size > 0) {
        setResultGroups((existing) =>
          existing
            .map((group) => ({
              ...group,
              results: group.results.filter((result) => !removed.has(result.filePath)),
            }))
            .filter((group) => group.results.length > 0),
        )
      }
      setStatus(event.payload.status || 'Remote updated results')
      setLastActionMs(null)
    }).then((unlisten) => {
      if (disposed) unlisten()
      else cleanupRemoveResultPaths = unlisten
    }).catch(() => undefined)

    return () => {
      disposed = true
      cleanupResults?.()
      cleanupModels?.()
      cleanupNavigation?.()
      cleanupQueue?.()
      cleanupClearResults?.()
      cleanupRemoveResultPaths?.()
    }
  }, [])

  useEffect(() => {
    if (!startupReady || updateCheckStartedRef.current) return
    updateCheckStartedRef.current = true
    call<boolean>('get_key_configured')
      .then(setKeyConfigured)
      .catch(() => setKeyConfigured(false))
    void checkForUpdates(false)
  }, [startupReady])

  useEffect(() => {
    modeRef.current = mode
  }, [mode])

  useEffect(() => {
    if (mode !== 'settings') return

    setBurnSeed(formatBurnSeed(burnSeedRef.current))
    const timer = window.setInterval(() => {
      updateBurnSeed(BigInt(Date.now()), true)
    }, BURN_SEED_VISIBLE_REFRESH_MS)

    return () => window.clearInterval(timer)
  }, [mode])

  useEffect(() => {
    return () => {
      if (pointerFrameRef.current !== null) {
        window.cancelAnimationFrame(pointerFrameRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!settings.showDiemBalance || !keyConfigured) {
      setDiemSnapshot(null)
      setDiemRefreshing(false)
      return
    }

    let cancelled = false

    async function refreshDiemBalance() {
      setDiemRefreshing(true)
      try {
        const snapshot = await call<DiemBalanceSnapshot>('get_diem_balance')
        if (!cancelled) setDiemSnapshot(snapshot)
      } catch (err) {
        if (!cancelled) {
          setDiemSnapshot((current) => ({
            ...(current ?? { success: false }),
            success: false,
            error: err instanceof Error ? err.message : String(err),
          }))
        }
      } finally {
        if (!cancelled) setDiemRefreshing(false)
      }
    }

    refreshDiemBalance()
    const intervalId = window.setInterval(refreshDiemBalance, DIEM_POLL_MS)

    return () => {
      cancelled = true
      window.clearInterval(intervalId)
    }
  }, [keyConfigured, settings.showDiemBalance])

  useEffect(() => {
    const selectedModels = settings.selectedModels ?? {}
    if (!imageModel && imageModels.length > 0) setImageModel(selectedOrFirstModelId(imageModels, selectedModels, 'image'))
    if (!editModel && editModels.length > 0) setEditModel(selectedOrFirstModelId(editModels, selectedModels, 'edit'))
    const pairedImageModel = pairedModelId(imageModels, imageModel, 'image')
    if (pairedImageModel) setImageModel(pairedImageModel)
    const pairedEditModel = pairedModelId(editModels, editModel, 'edit')
    if (pairedEditModel) setEditModel(pairedEditModel)
    if (!videoModel && videoModels.length > 0) setVideoModel(selectedOrFirstModelId(videoModels, selectedModels, 'video'))
    if (!musicModel && musicModels.length > 0) setMusicModel(selectedOrFirstModelId(musicModels, selectedModels, 'music'))
    if (!sfxModel && sfxModels.length > 0) setSfxModel(selectedOrFirstModelId(sfxModels, selectedModels, 'sfx'))
    if (!voiceModel && voiceModels.length > 0) setVoiceModel(selectedOrFirstModelId(voiceModels, selectedModels, 'voice'))
    if (!transcribeModel && transcribeModels.length > 0) setTranscribeModel(selectedOrFirstModelId(transcribeModels, selectedModels, 'transcribe'))
  }, [editModel, editModels, imageModel, imageModels, musicModel, musicModels, settings.selectedModels, sfxModel, sfxModels, transcribeModel, transcribeModels, videoModel, videoModels, voiceModel, voiceModels])

  useEffect(() => {
    if (!startupReady) return
    const next: Partial<Record<ModelKind, string>> = {}
    if (imageModel) next.image = imageModel
    if (editModel) next.edit = editModel
    if (videoModel) next.video = videoModel
    if (musicModel) next.music = musicModel
    if (sfxModel) next.sfx = sfxModel
    if (voiceModel) next.voice = voiceModel
    if (transcribeModel) next.transcribe = transcribeModel

    const previousJson = JSON.stringify(selectedModelsRef.current)
    const nextJson = JSON.stringify(next)
    if (previousJson === nextJson) return

    selectedModelsRef.current = next
    setSettings((current) => ({ ...current, selectedModels: next }))
    call<AppSettings>('save_settings', { request: { selectedModels: next } })
      .then((saved) => {
        selectedModelsRef.current = saved.selectedModels ?? next
        setSettings((current) => ({
          ...current,
          ...saved,
          theme: current.theme,
          selectedModels: saved.selectedModels ?? next,
        }))
      })
      .catch((err) => {
        console.warn('Failed to save selected models', err)
      })
  }, [editModel, imageModel, musicModel, sfxModel, startupReady, transcribeModel, videoModel, voiceModel])

  useEffect(() => {
    concurrencyRef.current = concurrency
    writeConcurrency(concurrency)
    for (const kind of JOB_KINDS) {
      pumpJobs(kind)
    }
  }, [concurrency])

  useEffect(() => {
    writeMediaControlPreferences({
      image: {
        aspectRatio,
        resolution: imageResolution,
        format: imageFormat,
        variants,
        steps,
        cfgScale,
        seed,
        lockSeed,
        randomSeed,
        hideWatermark,
      },
      edit: {
        aspectRatio: editAspectRatio,
        resolution: editResolution,
        upscaleScale,
      },
      video: {
        duration: videoDuration,
        resolution: videoResolution,
        aspectRatio: videoAspectRatio,
        variants: videoVariants,
        upscaleFactor: videoUpscaleFactor,
      },
    })
  }, [aspectRatio, cfgScale, editAspectRatio, editResolution, hideWatermark, imageFormat, imageResolution, lockSeed, randomSeed, seed, steps, upscaleScale, variants, videoAspectRatio, videoDuration, videoResolution, videoUpscaleFactor, videoVariants])

  useEffect(() => {
    if (actionStartedAt === null) return
    setElapsedMs(Date.now() - actionStartedAt)
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - actionStartedAt)
    }, 250)
    return () => window.clearInterval(timer)
  }, [actionStartedAt])

  const currentImageModel = imageModels.find((model) => model.id === imageModel)
  const currentEditModel = editModels.find((model) => model.id === editModel)
  const currentVideoModel = videoModels.find((model) => model.id === videoModel)
  const isVideoUpscale = currentVideoModel?.id === 'topaz-video-upscale'
  const isReferenceToVideo = controlBool(currentVideoModel, 'isReferenceToVideo', false)
  // Text-to-video models cannot accept a source image; Venice rejects them with
  // "image_url is not supported for text to video models". Detect via the same
  // suffix logic used to label the model so the picker hides for T2V models.
  const isTextToVideo = videoModeSuffix(currentVideoModel) === 'T2V'
  const maxReferenceImages = controlNumber(currentVideoModel, 'maxReferenceImages', isReferenceToVideo ? 3 : 0)
  const maxReferenceVideos = controlNumber(currentVideoModel, 'maxReferenceVideos', isReferenceToVideo ? 1 : 0)
  const maxReferenceAudios = controlNumber(currentVideoModel, 'maxReferenceAudios', 0)
  const videoModelId = currentVideoModel?.id ?? ''
  // Venice's catalog has no end-frame flag. First/last-frame models need one; Seedance
  // image-to-video takes one optionally (Venice lists end_image among its media roles).
  const requiresEndImage = /first-last-frame/.test(videoModelId)
  const supportsEndImage = requiresEndImage || /^seedance-2-[05](-fast|-mini)?-image-to-video/.test(videoModelId)
  // Video-to-video models (extend, recast, motion control, V2V) take a source video.
  const supportsVideoInput = !isVideoUpscale && controlBool(currentVideoModel, 'supportsSourceVideo', false)
  // Motion control animates a character image with the motion of the source video.
  const isMotionControl = /motion-control/.test(videoModelId)
  // Edit (V2V) models that Venice's catalog gives a reference-image rule but no reference slots
  // (Wan 2.7 Edit, Kling 4.0 Edit, HappyHorse Edit) take one guiding image as `image_url`;
  // Venice rejects reference_image_urls for them. Recast keeps its reference slots.
  const videoRawConstraints = currentVideoModel?.controls?.rawConstraints
  const takesGuideImage = supportsVideoInput && !isMotionControl && maxReferenceImages === 0
    && typeof videoRawConstraints === 'object' && videoRawConstraints !== null
    && 'reference_image_min_short_side_pixels' in videoRawConstraints
  const supportsSourceImage = !isReferenceToVideo && !isTextToVideo
    && (!supportsVideoInput || isMotionControl || takesGuideImage)
  const supportsAudioInput = !isVideoUpscale && !isReferenceToVideo && controlBool(currentVideoModel, 'supportsAudioInput', false)

  // Resize the R2V reference arrays to match the selected model's caps when the
  // model changes. Preserves in-order entries and pads/truncates to the cap.
  useEffect(() => {
    const resize = (values: string[], cap: number): string[] => {
      if (values.length === cap) return values
      const next = values.slice(0, cap)
      while (next.length < cap) next.push('')
      return next
    }
    setReferenceImages((existing) => resize(existing, maxReferenceImages))
    setReferenceVideos((existing) => resize(existing, maxReferenceVideos))
    setReferenceAudios((existing) => resize(existing, maxReferenceAudios))
  }, [maxReferenceImages, maxReferenceVideos, maxReferenceAudios])

  // Drop any carried-over source image when a text-to-video model is selected:
  // Venice rejects images on T2V models, so the image would be ignored anyway.
  useEffect(() => {
    if (isTextToVideo && sourceImage) setSourceImage('')
  }, [isTextToVideo, sourceImage])

  const currentMusicModel = musicModels.find((model) => model.id === musicModel)

  const currentSfxModel = sfxModels.find((model) => model.id === sfxModel)
  const currentVoiceModel = voiceModels.find((model) => model.id === voiceModel)
  const currentTranscribeModel = transcribeModels.find((model) => model.id === transcribeModel)
  const imageRatios = controlArray(currentImageModel, 'sizeOptions', IMAGE_ASPECT_OPTIONS)
  const imageResolutions = controlArray(currentImageModel, 'resolutionOptions', EMPTY_OPTIONS)
  const editRatios = controlArray(currentEditModel, 'aspectRatioOptions', IMAGE_ASPECT_OPTIONS)
  const editResolutions = controlArray(currentEditModel, 'resolutionOptions', EMPTY_OPTIONS)
  const selectedAspectRatio = imageRatios.includes(aspectRatio) ? aspectRatio : imageRatios[0] ?? '1:1'
  const selectedImageResolution = imageResolutions.includes(imageResolution) ? imageResolution : ''
  const selectedEditAspectRatio = editRatios.includes(editAspectRatio) ? editAspectRatio : editRatios[0] ?? '1:1'
  const selectedEditResolution = editResolutions.includes(editResolution) ? editResolution : editResolutions[0] ?? ''
  const videoDurations = supportedControlArray(currentVideoModel, 'durationOptions', VIDEO_DURATION_OPTIONS)
  const videoResolutions = supportedControlArray(currentVideoModel, 'resolutionOptions', VIDEO_RESOLUTION_OPTIONS)
  const videoRatios = supportedControlArray(currentVideoModel, 'aspectRatioOptions', VIDEO_ASPECT_OPTIONS)
  const selectedVideoDuration = selectedControlOption(videoDurations, videoDuration, controlString(currentVideoModel, 'defaultDuration'))
  // Video-to-video models whose only duration is "Auto" (Recast, Edit V2V, motion control) and
  // Topaz upscale take the source clip's length as `duration` in seconds (Venice rejects "Auto").
  // They get a Seconds field instead of the Duration select; fewer seconds trims the clip's start.
  const usesSourceVideoLength =
    isVideoUpscale || (supportsVideoInput && videoDurations.every((option) => option.trim().toLowerCase() === 'auto'))
  const selectedVideoResolution = selectedControlOption(videoResolutions, videoResolution, controlString(currentVideoModel, 'defaultResolution'))
  const selectedVideoAspectRatio = selectedControlOption(videoRatios, videoAspectRatio, controlString(currentVideoModel, 'defaultAspectRatio'))
  const supportsMusicDuration = controlBool(currentMusicModel, 'supportsDurationSeconds', true)
  const supportsMusicLyrics = controlBool(currentMusicModel, 'supportsLyrics', true)
  const supportsMusicInstrumental = controlBool(currentMusicModel, 'supportsInstrumental', true)
  const supportsMusicLyricsOptimizer = controlBool(currentMusicModel, 'supportsLyricsOptimizer', true)
  const supportsSfxDuration = controlBool(currentSfxModel, 'supportsDurationSeconds', true)
  const musicDurationBounds = durationBounds(currentMusicModel, { min: 1, max: 180, defaultValue: DEFAULT_MUSIC_DURATION_SECONDS })
  const sfxDurationBounds = durationBounds(currentSfxModel, { min: 1, max: 22, defaultValue: DEFAULT_SFX_DURATION_SECONDS })
  const voiceOptions = controlArray(currentVoiceModel, 'voices', VOICE_OPTIONS)
  const transcribeResponseFormats = controlArray(currentTranscribeModel, 'responseFormats', ['json', 'text'])
  const supportsTranscribeLanguage = controlBool(currentTranscribeModel, 'supportsLanguage', true)
  const supportsTranscribeTimestamps = controlBool(currentTranscribeModel, 'supportsTimestamps', true)
  const selectedTranscribeResponseFormat = transcribeResponseFormats.includes(transcribeResponseFormat) ? transcribeResponseFormat : transcribeResponseFormats[0] ?? 'json'
  const resultCount = resultGroups.reduce((total, group) => total + group.results.length, 0)
  const resultFilePaths = resultGroups.flatMap((group) => group.results.map((result) => result.filePath))
  const hasEditSource = editSourceImages.some(Boolean)
  const runningJobCount = JOB_KINDS.reduce((total, kind) => total + jobStats[kind].running, 0)
  const queuedJobCount = JOB_KINDS.reduce((total, kind) => total + jobStats[kind].queued, 0)
  const hasRunningJobs = runningJobCount > 0
  const activeElapsedLabel = actionStartedAt !== null ? formatElapsed(elapsedMs) : ''
  const completedElapsedLabel = actionStartedAt === null && lastActionMs !== null ? `Took ${formatElapsed(lastActionMs)}` : ''
  const jobNow = jobClock || Date.now()
  const diemLabel = diemRailLabel(diemSnapshot, diemRefreshing, keyConfigured)
  const diemTitle = diemRailTitle(diemSnapshot, keyConfigured)

  useEffect(() => {
    setMusicDuration((existing) => {
      const normalized = normalizeDurationInput(existing, musicDurationBounds)
      if (normalized !== existing) writeStoredDuration(STORAGE_MUSIC_DURATION, normalized)
      return normalized === existing ? existing : normalized
    })
  }, [
    musicDurationBounds.defaultValue,
    musicDurationBounds.max,
    musicDurationBounds.min,
  ])

  useEffect(() => {
    setSfxDuration((existing) => {
      const normalized = normalizeDurationInput(existing, sfxDurationBounds)
      if (normalized !== existing) writeStoredDuration(STORAGE_SFX_DURATION, normalized)
      return normalized === existing ? existing : normalized
    })
  }, [
    sfxDurationBounds.defaultValue,
    sfxDurationBounds.max,
    sfxDurationBounds.min,
  ])

  useEffect(() => {
    if (runningJobCount === 0 && remoteQueues.length === 0) return
    const timer = window.setInterval(() => {
      setJobClock(Date.now())
    }, 1000)
    return () => window.clearInterval(timer)
  }, [runningJobCount, remoteQueues.length])

  function refreshJobCounts() {
    setJobStats((existing) => {
      const next = { ...existing } as JobStats
      for (const kind of JOB_KINDS) {
        next[kind] = {
          ...next[kind],
          running: runningJobsRef.current[kind],
          queued: jobQueuesRef.current[kind].length,
          oldestStartedAt: runningJobStartsRef.current[kind].length > 0
            ? Math.min(...runningJobStartsRef.current[kind])
            : null,
        }
      }
      return next
    })
  }

  function updateConcurrency(kind: JobKind, value: number) {
    const nextValue = clampConcurrency(value)
    const next = { ...concurrencyRef.current, [kind]: nextValue }
    concurrencyRef.current = next
    writeConcurrency(next)
    setConcurrency(next)
    pumpJobs(kind)
  }

  function enqueueJob(kind: JobKind, label: string, run: () => Promise<void>) {
    const job: LocalJob = {
      id: `${kind}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      kind,
      label,
      run,
    }
    jobQueuesRef.current[kind].push(job)
    refreshJobCounts()
    setError('')
    setLastActionMs(null)
    setStatus(`${label} queued`)
    pumpJobs(kind)
  }

  function pumpJobs(kind: JobKind) {
    const limit = clampConcurrency(concurrencyRef.current[kind])
    const queue = jobQueuesRef.current[kind]
    while (runningJobsRef.current[kind] < limit && queue.length > 0) {
      const job = queue.shift()
      if (!job) break
      runningJobsRef.current[kind] += 1
      refreshJobCounts()
      void runQueuedJob(job)
    }
  }

  async function runQueuedJob(job: LocalJob) {
    const startedAt = Date.now()
    runningJobStartsRef.current[job.kind].push(startedAt)
    refreshJobCounts()
    setError('')
    setLastActionMs(null)
    setStatus(`${job.label} running`)
    try {
      await job.run()
      const duration = Date.now() - startedAt
      setLastActionMs(duration)
      setStatus(`${job.label} completed`)
      setJobStats((existing) => ({
        ...existing,
        [job.kind]: {
          ...existing[job.kind],
          completed: existing[job.kind].completed + 1,
          lastMs: duration,
        },
      }))
    } catch (err) {
      const duration = Date.now() - startedAt
      setLastActionMs(duration)
      if (err instanceof QueueCancelledError) {
        setStatus(`${job.label} cancelled`)
        return
      }
      setError(err instanceof Error ? err.message : String(err))
      setStatus(`${job.label} failed`)
      setJobStats((existing) => ({
        ...existing,
        [job.kind]: {
          ...existing[job.kind],
          failed: existing[job.kind].failed + 1,
          lastMs: duration,
        },
      }))
    } finally {
      runningJobsRef.current[job.kind] = Math.max(0, runningJobsRef.current[job.kind] - 1)
      runningJobStartsRef.current[job.kind] = runningJobStartsRef.current[job.kind].filter((value) => value !== startedAt)
      refreshJobCounts()
      pumpJobs(job.kind)
    }
  }

  function remoteQueueId(kind: 'video' | 'music' | 'sfx', queueId: string) {
    return `${kind}-${queueId}`
  }

  function cancelRemoteQueue(id: string) {
    cancelledRemoteQueueIdsRef.current.add(id)
    setRemoteQueues((existing) => existing.filter((entry) => entry.id !== id))
    setStatus('Venice queue closed')
    setLastActionMs(null)
  }

  async function waitForQueuedMedia(kind: 'video' | 'music' | 'sfx', queued: QueueResult, model: string): Promise<MediaResult> {
    const id = remoteQueueId(kind, queued.queueId)
    const endpoint = kind === 'video' ? 'retrieve_video' : 'retrieve_audio'
    const retrieveKind = kind === 'video' ? 'video' : kind
    cancelledRemoteQueueIdsRef.current.delete(id)
    setRemoteQueues((existing) => [
      { id, kind, queueId: queued.queueId, status: queued.status, progressLabel: queued.progressLabel, startedAt: Date.now() },
      ...existing.filter((entry) => entry.id !== id),
    ])

    let currentStatus = queued.status
    let currentProgress = queued.progressLabel
    let downloadUrl = queued.downloadUrl
    let passingFailures = 0

    // Whatever ends the wait (a result, Venice failing the job, closing it), the job leaves the
    // queue list so its timer stops.
    try {
      while (ACTIVE_QUEUE_STATUSES.has(currentStatus.toLowerCase())) {
        if (cancelledRemoteQueueIdsRef.current.has(id)) {
          cancelledRemoteQueueIdsRef.current.delete(id)
          throw new QueueCancelledError(`${JOB_LABELS[kind]} Venice queue closed`)
        }
        await sleep(7000)
        if (cancelledRemoteQueueIdsRef.current.has(id)) {
          cancelledRemoteQueueIdsRef.current.delete(id)
          throw new QueueCancelledError(`${JOB_LABELS[kind]} Venice queue closed`)
        }
        let output: RetrieveResult
        try {
          output = await call<RetrieveResult>(endpoint, {
            request: {
              queueId: queued.queueId,
              kind: retrieveKind,
              model,
              downloadUrl,
            },
          })
          passingFailures = 0
        } catch (err) {
          // Venice failing or refusing the job (moderation, 4xx) ends it; a network blip is
          // polled through a few times first.
          const message = err instanceof Error ? err.message : String(err)
          const final = message.startsWith('Venice stopped this job') || message.startsWith('Venice API returned 4')
          passingFailures += 1
          if (final || passingFailures > 3) throw err
          continue
        }
        currentStatus = output.status
        currentProgress = output.progressLabel
        downloadUrl = mediaDownloadUrl(output.raw) || downloadUrl || ''
        if (cancelledRemoteQueueIdsRef.current.has(id)) {
          cancelledRemoteQueueIdsRef.current.delete(id)
          throw new QueueCancelledError(`${JOB_LABELS[kind]} Venice queue closed`)
        }
        setRemoteQueues((existing) =>
          existing.map((entry) =>
            entry.id === id ? { ...entry, status: currentStatus, progressLabel: currentProgress } : entry,
          ),
        )
        if (output.result) return output.result
      }
      throw new Error(`${JOB_LABELS[kind]} queue ended with status ${currentStatus}`)
    } finally {
      setRemoteQueues((existing) => existing.filter((entry) => entry.id !== id))
    }
  }

  async function runAction<T>(label: string, action: () => Promise<T>): Promise<T | null> {
    const startedAt = Date.now()
    setError('')
    setStatus(label)
    setLoading(true)
    setActionStartedAt(startedAt)
    setElapsedMs(0)
    setLastActionMs(null)
    try {
      const value = await action()
      setStatus('Ready')
      return value
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setStatus('Needs attention')
      return null
    } finally {
      const duration = Date.now() - startedAt
      setElapsedMs(duration)
      setLastActionMs(duration)
      setActionStartedAt(null)
      setLoading(false)
    }
  }

  async function saveKey(event: FormEvent) {
    event.preventDefault()
    const ok = await runAction('Saving key', () => call<boolean>('save_api_key', { apiKey }))
    if (ok) {
      setApiKey('')
      setKeyConfigured(true)
    }
  }

  async function clearKey() {
    const ok = await runAction('Clearing key', () => call<boolean>('clear_api_key'))
    if (ok !== null) {
      setKeyConfigured(false)
      setDiemSnapshot(null)
    }
  }

  async function refreshModelCatalog() {
    const cache = await runAction('Refreshing models', () => call<ModelCache>('refresh_models'))
    if (cache) setModels(cache)
  }

  async function checkForUpdates(manual = false) {
    setUpdateChecking(true)
    setUpdateError('')
    try {
      const result = await call<UpdateCheckResult>('check_for_update')
      setUpdateCheck(result)
      setDownloadedInstallerPath('')
      if (result.updateAvailable) {
        setStatus(`Update ${result.latestVersion} available`)
      } else if (manual) {
        setStatus('Already up to date')
        setLastActionMs(null)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setUpdateError(message)
      if (manual) {
        setError(message)
        setStatus('Needs attention')
        setLastActionMs(null)
      }
    } finally {
      setUpdateChecking(false)
    }
  }

  async function openUpdateRelease() {
    if (!updateCheck?.releaseUrl) return
    await runAction('Opening release', () => call<boolean>('open_update_release', { url: updateCheck.releaseUrl }))
  }

  async function downloadUpdateInstaller() {
    const asset = updateCheck?.recommendedAsset ?? updateCheck?.setupAsset ?? updateCheck?.portableAsset
    if (!asset) return
    const path = await runAction('Downloading update', () => call<string>('download_update_installer', { asset }))
    if (path) {
      setDownloadedInstallerPath(path)
      setStatus('Update downloaded')
      setLastActionMs(null)
    }
  }

  async function runDownloadedInstaller() {
    if (!downloadedInstallerPath) return
    await runAction('Starting installer', () => call<boolean>('run_update_installer', { path: downloadedInstallerPath }))
  }

  async function refreshAgentControlAddress() {
    try {
      const address = await call<string>('get_agent_control_address')
      setAgentControlAddress(address)
    } catch {
      setAgentControlAddress(`127.0.0.1:${settings.agentControlPort || DEFAULT_AGENT_CONTROL_PORT}`)
    }
  }

  async function persistSettings(next: AppSettings): Promise<AppSettings | null> {
    const previous = settings
    const isAgentControlToggle = next.enableAgentControl !== previous.enableAgentControl
    if (isAgentControlToggle) {
      setAgentControlBusyMessage(next.enableAgentControl ? 'Enabling Agent Control...' : 'Disabling Agent Control...')
      await waitForNextFrame()
    }
    setSettings(next)
    const saved = await call<AppSettings>('save_settings', { request: next }).catch((err) => {
      setSettings(previous)
      setError(err instanceof Error ? err.message : String(err))
      setStatus('Needs attention')
      setLastActionMs(null)
      return null
    })
    if (saved) {
      setSettings({
        ...saved,
        writeMetadataSidecars: saved.writeMetadataSidecars !== false,
        privateSession: Boolean(saved.privateSession),
        genericFilenames: Boolean(saved.genericFilenames || false),
        showDiemBalance: Boolean(saved.showDiemBalance),
        enableAgentControl: Boolean(saved.enableAgentControl),
        agentControlPort: Number(saved.agentControlPort || DEFAULT_AGENT_CONTROL_PORT),
        agentControlBindAll: Boolean(saved.agentControlBindAll || false),
      })
      setAgentControlPortDraft(String(saved.agentControlPort || DEFAULT_AGENT_CONTROL_PORT))
      if (saved.enableAgentControl) {
        await refreshAgentControlAddress()
      }
    }
    if (isAgentControlToggle) {
      setAgentControlBusyMessage('')
    }
    return saved
  }

  async function chooseTheme(theme: ThemeId) {
    const previousTheme = settings.theme
    applyTheme(theme)
    writeStoredTheme(theme)
    const saved = await persistSettings({ ...settings, theme })
    if (!saved && isThemeId(previousTheme)) {
      applyTheme(previousTheme)
      writeStoredTheme(previousTheme)
    }
  }

  async function togglePrivateSession() {
    const enabled = !settings.privateSession
    const saved = await persistSettings({ ...settings, privateSession: enabled })
    if (saved) {
      setStatus(enabled ? 'Private session on' : 'Private session off')
    }
  }

  async function burnPrivateSession() {
    const confirmed = window.confirm('Move the entire private session folder into the burn folder? Files are staged for the burn workflow and can be corrupted/deleted from the burn folder next.')
    if (!confirmed) return
    const stats = await runAction('Moving private session to burn folder', () => call<BurnFolderStats>('move_private_session_to_burn'))
    if (stats) {
      setStatus(`Private session moved to burn folder. Burn folder has ${stats.fileCount.toLocaleString()} file${stats.fileCount === 1 ? '' : 's'}.`)
    }
  }

  function copyAgentControlValue(value: string, label: string) {
    navigator.clipboard.writeText(value)
    setStatus(`${label} copied to clipboard`)
    setTimeout(() => setStatus(''), 2000)
  }

  async function applyAgentControlPort() {
    const port = normalizeAgentControlPort(agentControlPortDraft)
    if (port === null) {
      setError('Choose an Agent Control port between 1 and 65535.')
      setStatus('Needs attention')
      setAgentControlPortDraft(String(settings.agentControlPort || DEFAULT_AGENT_CONTROL_PORT))
      return
    }
    if (port === settings.agentControlPort) return
    const saved = await persistSettings({ ...settings, agentControlPort: port })
    if (saved) {
      setStatus(`Agent Control port set to ${saved.agentControlPort || port}`)
      setLastActionMs(null)
    }
  }

  async function rotateAgentControlToken() {
    const confirmed = window.confirm('Rotate the Agent Control token? Any remote agents using the old token will need the new one.')
    if (!confirmed) return

    setAgentControlBusyMessage('Rotating Agent Control token...')
    await waitForNextFrame()
    try {
      const saved = await runAction('Rotating token', () => call<AppSettings>('rotate_agent_control_token'))
      if (saved) {
        setSettings({
          ...saved,
          genericFilenames: Boolean(saved.genericFilenames || false),
          showDiemBalance: Boolean(saved.showDiemBalance),
          enableAgentControl: Boolean(saved.enableAgentControl),
          agentControlPort: Number(saved.agentControlPort || DEFAULT_AGENT_CONTROL_PORT),
          agentControlBindAll: Boolean(saved.agentControlBindAll || false),
        })
        setAgentControlPortDraft(String(saved.agentControlPort || DEFAULT_AGENT_CONTROL_PORT))
        if (saved.enableAgentControl) {
          await refreshAgentControlAddress()
        }
        setStatus('Agent Control token rotated')
        setLastActionMs(null)
      }
    } finally {
      setAgentControlBusyMessage('')
    }
  }

  async function chooseOutputFolder() {
    const selected = await runAction('Choosing output folder', () =>
      open({
        directory: true,
        multiple: false,
        defaultPath: settings.outputDir || undefined,
        title: 'Choose output folder',
      }),
    )
    if (typeof selected === 'string') {
      await persistSettings({ ...settings, outputDir: selected })
    }
  }

  function randomImageSeed(): number {
    return Math.floor(Math.random() * (MAX_IMAGE_SEED + 1))
  }

  function seedForImageRequest(): number {
    const trimmed = seed.trim()
    if (randomSeed || !trimmed) {
      const nextSeed = randomImageSeed()
      setSeed(String(nextSeed))
      return nextSeed
    }

    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) {
      throw new Error('Seed must be a number')
    }

    const normalized = Math.trunc(parsed)
    if (normalized < 0 || normalized > MAX_IMAGE_SEED) {
      throw new Error(`Seed must be between 0 and ${MAX_IMAGE_SEED}`)
    }

    if (String(normalized) !== trimmed) {
      setSeed(String(normalized))
    }
    return normalized
  }

  function generateImage(event: FormEvent) {
    event.preventDefault()
    let requestSeed: number
    try {
      requestSeed = seedForImageRequest()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setLastActionMs(null)
      setStatus('Needs attention')
      return
    }

    const request = {
      model: imageModel,
      title: imageTitle.trim() || null,
      prompt,
      negativePrompt,
      aspectRatio: selectedAspectRatio,
      resolution: selectedImageResolution || null,
      variants,
      steps,
      cfgScale,
      seed: requestSeed,
      hideWatermark,
      format: imageFormat,
    }

    const seedLabel = `seed ${requestSeed}`
    const titleLabel = request.title ? `${request.title} · ` : ''
    enqueueJob('image', `Image generation · ${titleLabel}${seedLabel}`, async () => {
      const startedAt = Date.now()
      const output = await call<MediaResult[]>('generate_image', { request })
      rememberModelUse('image', request.model)
      setResultGroups((existing) => [createResultGroup(output, `Images · ${titleLabel}${seedLabel} · ${formatElapsed(Date.now() - startedAt)}`), ...existing])
    })
  }

  function editImage() {
    const images = editSourceImages.map((source) => source.trim()).filter(Boolean)
    if (images.length === 0) {
      setError('Choose at least one image first')
      setLastActionMs(null)
      setStatus('Needs attention')
      return
    }
    if (!prompt.trim()) {
      setError('Enter an edit prompt first')
      setLastActionMs(null)
      setStatus('Needs attention')
      return
    }

    const request = {
      model: editModel,
      prompt,
      images,
      aspectRatio: selectedEditAspectRatio,
      resolution: selectedEditResolution || null,
    }

    enqueueJob('edit', 'Image edit/combine', async () => {
      const startedAt = Date.now()
      const output = await call<MediaResult>('multi_edit_image', { request })
      rememberModelUse('edit', request.model)
      setResultGroups((existing) => [createResultGroup([output], `Edit / Combine · ${formatElapsed(Date.now() - startedAt)}`), ...existing])
    })
  }

  function removeBackground() {
    const backgroundSource = editSourceImages.find(Boolean) ?? ''
    if (!backgroundSource) {
      setError('Choose a source image first')
      setLastActionMs(null)
      setStatus('Needs attention')
      return
    }

    enqueueJob('edit', 'Background removal', async () => {
      const startedAt = Date.now()
      const output = await call<MediaResult>('remove_background', {
        request: {
          sourceImage: backgroundSource,
        },
      })
      rememberModelUse('edit', editModel)
      setResultGroups((existing) => [createResultGroup([output], `Background Removed · ${formatElapsed(Date.now() - startedAt)}`), ...existing])
    })
  }

  function upscaleImage() {
    const upscaleSource = editSourceImages.find(Boolean) ?? ''
    if (!upscaleSource) {
      setError('Choose a source image first')
      setLastActionMs(null)
      setStatus('Needs attention')
      return
    }

    enqueueJob('edit', `Image upscale ${upscaleScale}x`, async () => {
      const startedAt = Date.now()
      const output = await call<MediaResult>('upscale_image', {
        request: {
          sourceImage: upscaleSource,
          scale: upscaleScale,
        },
      })
      rememberModelUse('edit', editModel)
      setResultGroups((existing) => [createResultGroup([output], `Upscaled ${upscaleScale}x · ${formatElapsed(Date.now() - startedAt)}`), ...existing])
    })
  }

  async function moveResultFilesToBurn(paths: string[], label: string) {
    const uniquePaths = Array.from(new Set(paths.filter(Boolean)))
    if (uniquePaths.length === 0) return
    if (!window.confirm(`Move ${label} to the burn folder? This removes it from Results but does not burn it yet.`)) return

    const moved = await runAction('Moving files to burn folder', () => call<string[]>('move_media_files_to_burn', { paths: uniquePaths }))
    if (!moved) return

    const movedSet = new Set(moved)
    const burnStats = await call<BurnFolderStats>('get_burn_folder_stats').catch(() => null)
    const burnCount = burnStats?.fileCount ?? 0
    const burnCountLabel = burnStats ? ` Burn folder now has ${burnCount.toLocaleString()} file${burnCount === 1 ? '' : 's'}.` : ''
    setStatus(`Moved ${moved.length.toLocaleString()} file${moved.length === 1 ? '' : 's'} to the burn folder.${burnCountLabel}`)
    setResultGroups((existing) =>
      existing
        .map((group) => ({
          ...group,
          results: group.results.filter((result) => !movedSet.has(result.filePath)),
        }))
        .filter((group) => group.results.length > 0),
    )
  }

  async function burnFolder() {
    const stats = await runAction('Checking burn folder', () => call<BurnFolderStats>('get_burn_folder_stats'))
    if (!stats) return
    if (stats.fileCount === 0) {
      setLastActionMs(null)
      setStatus('Burn folder is empty. Use a trash button to move generated files there first.')
      return
    }

    updateBurnSeed(BigInt(Date.now()))
    const seedForBurn = formatBurnSeed(burnSeedRef.current)
    const sizeLabel = formatByteCount(stats.totalBytes) || '0 KB'
    const confirmed = window.confirm(
      `Burn ${stats.fileCount.toLocaleString()} file${stats.fileCount === 1 ? '' : 's'} (${sizeLabel}) from the burn folder?\n\nBest-effort corrupts and deletes files from the burn folder, bypassing the Recycle Bin. On SSDs or journaled filesystems, the OS or drive may retain old blocks.\n\nBurn seed: ${seedForBurn}\n${stats.burnDir}`,
    )
    if (!confirmed) {
      setLastActionMs(null)
      setStatus('Ready')
      return
    }

    const burned = await runAction('Burning files', () => call<BurnFolderStats>('burn_folder', { seed: seedForBurn }))
    if (burned) {
      setStatus(`Burned ${burned.fileCount.toLocaleString()} file${burned.fileCount === 1 ? '' : 's'}`)
    }
  }

  async function openOutputFolder() {
    const folder = await runAction('Opening output folder', () => call<string>('open_output_folder'))
    if (folder) {
      setStatus(`Opened output folder: ${folder}`)
    }
  }

  function pathWithExtension(path: string, extension: string) {
    const normalized = extension.startsWith('.') ? extension : `.${extension}`
    const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
    const dot = path.lastIndexOf('.')
    if (dot > slash) return `${path.slice(0, dot)}${normalized}`
    return `${path}${normalized}`
  }

  async function openSavedFileFolder(path: string) {
    await call<string>('open_file_folder', { path }).catch(() => undefined)
  }

  function rememberSaveLocation(path: string) {
    const directory = pathDirectory(path)
    if (!directory) return
    setLastSaveDir(directory)
    writeLastSaveDir(directory)
  }

  async function saveResultFile(result: MediaResult) {
    const preferredPath = result.filePath || result.name
    const selected = await runAction('Choosing save location', () =>
      saveDialog({
        defaultPath: defaultSavePath(preferredPath, lastSaveDir),
        filters: [fileFilterForResult(result)],
        title: `Save ${result.name}`,
      }),
    )
    if (typeof selected !== 'string' || !selected) {
      setLastActionMs(null)
      setStatus('Ready')
      return
    }

    const copiedPath = await runAction('Saving copy', () =>
      call<string>('copy_media_file', {
        sourcePath: result.filePath,
        destinationPath: selected,
      }),
    )
    if (copiedPath) {
      rememberSaveLocation(copiedPath)
      setStatus(`Saved copy: ${copiedPath}`)
      await openSavedFileFolder(copiedPath)
    }
  }

  async function saveImageResultFile(result: MediaResult, format: ImageSaveFormat) {
    const mimeType = format === 'png' ? 'image/png' : 'image/webp'
    const preferredPath = pathWithExtension(result.filePath || result.name, format)
    const selected = await runAction(`Choosing ${format.toUpperCase()} save location`, () =>
      saveDialog({
        defaultPath: defaultSavePath(preferredPath, lastSaveDir),
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
        title: `Save ${result.name} as ${format.toUpperCase()}`,
      }),
    )
    if (typeof selected !== 'string' || !selected) {
      setLastActionMs(null)
      setStatus('Ready')
      return
    }

    const destinationPath = pathWithExtension(selected, format)
    const sourceAlreadyMatches = result.mimeType.toLowerCase() === mimeType && result.filePath
    const savedPath = await runAction(`Saving ${format.toUpperCase()}`, async () => {
      if (sourceAlreadyMatches) {
        return call<string>('copy_media_file', {
          sourcePath: result.filePath,
          destinationPath,
        })
      }

      const converted = await convertImageDataUrl(result.dataUrl, mimeType)
      return call<string>('save_data_url_file', {
        request: {
          dataUrl: converted,
          destinationPath,
        },
      })
    })
    if (savedPath) {
      rememberSaveLocation(savedPath)
      setStatus(`Saved ${format.toUpperCase()}: ${savedPath}`)
    }
  }

  function clearResults() {
    setResultGroups([])
  }

  // Does not use runAction: an image can be dropped while a generation is running.
  async function loadImageInput(load: () => Promise<string>): Promise<string | null> {
    try {
      return await load()
    } catch (err) {
      setError(`Could not load that image: ${err instanceof Error ? err.message : String(err)}`)
      return null
    }
  }

  async function loadSourceImage(file: File) {
    const dataUrl = await loadImageInput(() => imageFileToDataUrl(file))
    if (dataUrl) setSourceImage(dataUrl)
  }

  async function setSourceImageFromData(value: string) {
    const dataUrl = await loadImageInput(() => normalizeImageDataUrl(value))
    if (dataUrl) setSourceImage(dataUrl)
  }

  async function loadSourceVideo(file: File) {
    const [dataUrl, seconds] = await Promise.all([fileToDataUrl(file), videoFileSeconds(file)])
    setSourceVideo(dataUrl)
    setSourceVideoSeconds(seconds)
    setUpscaleSeconds(seconds > 0 ? Math.min(VIDEO_UPSCALE_MAX_SECONDS, Math.round(seconds * 10) / 10) : VIDEO_UPSCALE_MAX_SECONDS)
  }

  function clearSourceVideo() {
    setSourceVideo('')
    setSourceVideoSeconds(0)
    setUpscaleSeconds(VIDEO_UPSCALE_MAX_SECONDS)
  }

  async function loadEndImage(file: File) {
    const dataUrl = await loadImageInput(() => imageFileToDataUrl(file))
    if (dataUrl) setEndImage(dataUrl)
  }

  async function setEndImageFromData(value: string) {
    const dataUrl = await loadImageInput(() => normalizeImageDataUrl(value))
    if (dataUrl) setEndImage(dataUrl)
  }

  async function loadSourceAudio(file: File) {
    setSourceAudio(await fileToDataUrl(file))
  }

  async function loadTranscribeFile(file: File) {
    const dataUrl = await fileToDataUrl(file)
    setTranscribeAudio(dataUrl)
    setTranscribeFileName(file.name || 'audio')
    setTranscribeMimeType(file.type || 'application/octet-stream')
    setTranscribeFileSize(file.size || 0)
  }

  function clearTranscribeFile() {
    setTranscribeAudio('')
    setTranscribeFileName('')
    setTranscribeMimeType('')
    setTranscribeFileSize(0)
  }

  async function loadEditSourceImage(index: number, file: File) {
    const dataUrl = await loadImageInput(() => imageFileToDataUrl(file))
    if (dataUrl) setEditSourceImage(index, dataUrl)
  }

  async function setEditSourceImageFromData(index: number, value: string) {
    const dataUrl = await loadImageInput(() => normalizeImageDataUrl(value))
    if (dataUrl) setEditSourceImage(index, dataUrl)
  }

  function setEditSourceImage(index: number, dataUrl: string) {
    setEditSourceImages((existing) => existing.map((source, sourceIndex) => (sourceIndex === index ? dataUrl : source)))
  }

  function clearEditSourceImage(index: number) {
    setEditSourceImages((existing) => existing.map((source, sourceIndex) => (sourceIndex === index ? '' : source)))
  }

  async function flipEditSourceImage(index: number) {
    const source = editSourceImages[index]
    if (!source) return
    if (!source.startsWith('data:image/')) {
      setError('Only loaded image data can be flipped')
      setStatus('Needs attention')
      setLastActionMs(null)
      return
    }

    const flipped = await runAction('Flipping image', () => flipImageDataUrlHorizontal(source))
    if (flipped) {
      setEditSourceImage(index, flipped)
    }
  }

  function setReferenceImage(index: number, dataUrl: string) {
    setReferenceImages((existing) => existing.map((source, sourceIndex) => (sourceIndex === index ? dataUrl : source)))
  }

  async function loadReferenceImage(index: number, file: File) {
    const dataUrl = await loadImageInput(() => imageFileToDataUrl(file))
    if (dataUrl) setReferenceImage(index, dataUrl)
  }

  async function setReferenceImageFromData(index: number, value: string) {
    const dataUrl = await loadImageInput(() => normalizeImageDataUrl(value))
    if (dataUrl) setReferenceImage(index, dataUrl)
  }

  function clearReferenceImage(index: number) {
    setReferenceImages((existing) => existing.map((source, sourceIndex) => (sourceIndex === index ? '' : source)))
  }

  async function flipReferenceImage(index: number) {
    const source = referenceImages[index]
    if (!source) return
    if (!source.startsWith('data:image/')) {
      setError('Only loaded image data can be flipped')
      setStatus('Needs attention')
      setLastActionMs(null)
      return
    }
    const flipped = await runAction('Flipping image', () => flipImageDataUrlHorizontal(source))
    if (flipped) setReferenceImage(index, flipped)
  }

  async function loadReferenceVideo(index: number, file: File) {
    const dataUrl = await fileToDataUrl(file)
    setReferenceVideos((existing) => existing.map((source, sourceIndex) => (sourceIndex === index ? dataUrl : source)))
  }

  function clearReferenceVideo(index: number) {
    setReferenceVideos((existing) => existing.map((source, sourceIndex) => (sourceIndex === index ? '' : source)))
  }

  async function loadReferenceAudio(index: number, file: File) {
    const dataUrl = await fileToDataUrl(file)
    setReferenceAudios((existing) => existing.map((source, sourceIndex) => (sourceIndex === index ? dataUrl : source)))
  }

  function clearReferenceAudio(index: number) {
    setReferenceAudios((existing) => existing.map((source, sourceIndex) => (sourceIndex === index ? '' : source)))
  }

  function sendResultToEdit(result: MediaResult) {
    setEditSourceImage(0, result.dataUrl)
    setMode('edit')
    setStatus('Image loaded into edit slot 1')
    setLastActionMs(null)
  }

  function showTooltipFromTarget(target: EventTarget | null) {
    const element = tooltipElement(target)
    const text = element ? tooltipText(element) : ''
    if (text) setTooltip(text)
  }

  function handleTooltipOut(event: MouseEvent<HTMLDivElement>) {
    const element = tooltipElement(event.target)
    const related = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
    if (element && related && element.contains(related)) return
    if (!related || !tooltipElement(related)) setTooltip('')
  }

  function handleTooltipBlur(event: FocusEvent<HTMLDivElement>) {
    const related = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
    if (!related || !tooltipElement(related)) setTooltip('')
  }

  function queueVideo(event: FormEvent) {
    event.preventDefault()
    if (isVideoUpscale && !sourceVideo) {
      setError('Add an MP4, MOV, or WebM video to upscale')
      setStatus('Needs attention')
      setLastActionMs(null)
      return
    }
    const sourceSecondsToSend = Math.min(
      VIDEO_UPSCALE_MAX_SECONDS,
      Number.isFinite(upscaleSeconds) && upscaleSeconds > 0 ? upscaleSeconds : VIDEO_UPSCALE_MAX_SECONDS,
      sourceVideoSeconds > 0 ? sourceVideoSeconds : VIDEO_UPSCALE_MAX_SECONDS,
    )

    const variantCount = isVideoUpscale ? 1 : clampVariantCount(videoVariants, MAX_VIDEO_VARIANTS)
    const batchId = `video-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const batchTitle = isVideoUpscale
      ? `Video Upscale · ${videoUpscaleFactor}x`
      : variantCount > 1 ? `Videos · ${variantCount} variants` : 'Video'

    // Reference-to-video (R2V) models take ordered reference arrays instead of a
    // single first-frame image. Plain I2V/T2V keeps the sourceImage path.
    const referenceImageUrls = referenceImages.map((value) => value.trim()).filter(Boolean)
    const referenceVideoUrls = referenceVideos.map((value) => value.trim()).filter(Boolean)
    const referenceAudioUrls = referenceAudios.map((value) => value.trim()).filter(Boolean)
    const missing = isVideoUpscale
      ? ''
      : isReferenceToVideo && referenceImageUrls.length === 0 && referenceVideoUrls.length === 0
        ? 'Add at least one reference image or video for Reference-to-Video'
        : requiresEndImage && (!sourceImage || !endImage)
          ? 'First/last-frame video needs both a first frame and a last frame'
          : supportsVideoInput && !sourceVideo
            ? 'Add a source video (MP4, MOV or WebM) for this video-to-video model'
            : /motion-control/.test(videoModelId) && !sourceImage
              ? 'Motion control needs a character image and a source video'
              : ''
    if (missing) {
      setError(missing)
      setStatus('Needs attention')
      setLastActionMs(null)
      return
    }

    const request: Record<string, unknown> = isVideoUpscale
      ? {
          model: 'topaz-video-upscale',
          prompt: '',
          sourceVideo,
          upscaleFactor: videoUpscaleFactor,
          durationSeconds: String(sourceSecondsToSend),
          sourceDurationSeconds: sourceVideoSeconds > 0 ? sourceVideoSeconds : undefined,
        }
      : {
          model: videoModel,
          prompt,
          negativePrompt,
          duration: selectedVideoDuration || undefined,
          resolution: selectedVideoResolution || undefined,
          aspectRatio: selectedVideoAspectRatio || undefined,
        }
    if (!isVideoUpscale) {
      // Reference arrays go to R2V models and to any other model with reference slots
      // (MiniMax Recast). Text-to-video models never get an image.
      if (referenceImageUrls.length > 0 && maxReferenceImages > 0) request.referenceImageUrls = referenceImageUrls.slice(0, maxReferenceImages)
      if (referenceVideoUrls.length > 0 && maxReferenceVideos > 0) request.referenceVideoUrls = referenceVideoUrls.slice(0, maxReferenceVideos)
      if (referenceAudioUrls.length > 0 && maxReferenceAudios > 0) request.referenceAudioUrls = referenceAudioUrls.slice(0, maxReferenceAudios)
      if (supportsSourceImage && sourceImage) request.sourceImage = sourceImage
      if (supportsSourceImage && supportsEndImage && endImage) request.endImage = endImage
      if (supportsVideoInput && sourceVideo) request.sourceVideo = sourceVideo
      if (usesSourceVideoLength && sourceVideo) {
        request.duration = undefined
        request.durationSeconds = String(sourceSecondsToSend)
        if (sourceVideoSeconds > 0) request.sourceDurationSeconds = sourceVideoSeconds
      }
      if (supportsAudioInput && sourceAudio) request.sourceAudio = sourceAudio
    }

    for (let variantIndex = 1; variantIndex <= variantCount; variantIndex += 1) {
      const label = isVideoUpscale
        ? `Video upscale ${videoUpscaleFactor}x`
        : variantCount > 1 ? `Video generation v${variantIndex}/${variantCount}` : 'Video generation'
      enqueueJob('video', label, async () => {
        const startedAt = Date.now()
        const queued = await call<QueueResult>('queue_video', { request })
        rememberModelUse('video', videoModel)
        const result = mediaResultWithMetadata(await waitForQueuedMedia('video', queued, videoModel), {
          variantIndex,
          variantCount,
        })
        setResultGroups((existing) => {
          const groupIndex = existing.findIndex((group) => group.id === batchId)
          const title = `${batchTitle} · ${formatElapsed(Date.now() - startedAt)}`
          if (groupIndex === -1) {
            return [{ id: batchId, kind: result.kind, title, results: [result] }, ...existing]
          }
          return existing.map((group, index) => (
            index === groupIndex
              ? { ...group, title, results: [...group.results, result].sort((a, b) => resultVariantIndex(a) - resultVariantIndex(b)) }
              : group
          ))
        })
      })
    }
  }

  function updateMusicDuration(value: string) {
    setMusicDuration(value)
    writeStoredDuration(STORAGE_MUSIC_DURATION, value)
  }

  function updateSfxDuration(value: string) {
    setSfxDuration(value)
    writeStoredDuration(STORAGE_SFX_DURATION, value)
  }

  function queueAudio(event: FormEvent, kind: 'music' | 'sfx') {
    event.preventDefault()
    const model = kind === 'music' ? musicModel : sfxModel
    const supportsDuration = kind === 'music' ? supportsMusicDuration : supportsSfxDuration
    const durationLimits = kind === 'music' ? musicDurationBounds : sfxDurationBounds
    const duration = kind === 'music' ? musicDuration : sfxDuration
    const useLyricsOptimizer = kind === 'music' && supportsMusicLyricsOptimizer && lyricsOptimizer
    const request: Record<string, string | boolean> = {
      model,
      prompt,
    }
    if (supportsDuration && duration.trim()) {
      try {
        const durationSeconds = validateDurationInput(duration, durationLimits, model)
        request.durationSeconds = durationSeconds
        if (kind === 'music') updateMusicDuration(durationSeconds)
        else updateSfxDuration(durationSeconds)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
        setStatus('Needs attention')
        setLastActionMs(null)
        return
      }
    }
    if (kind === 'music' && supportsMusicLyrics && lyrics.trim() && !useLyricsOptimizer) request.lyricsPrompt = lyrics.trim()
    if (kind === 'music' && supportsMusicInstrumental && instrumental) request.forceInstrumental = true
    if (useLyricsOptimizer) request.lyricsOptimizer = true

    enqueueJob(kind, `${JOB_LABELS[kind]} generation`, async () => {
      const startedAt = Date.now()
      const queued = await call<QueueResult>('queue_audio', { request })
      rememberModelUse(kind, model)
      const result = await waitForQueuedMedia(kind, queued, model)
      setResultGroups((existing) => [createResultGroup([result], `${JOB_LABELS[kind]} · ${formatElapsed(Date.now() - startedAt)}`), ...existing])
    })
  }

  function generateVoice(event: FormEvent) {
    event.preventDefault()
    const request = {
      model: voiceModel,
      input: voiceText,
      voice: voiceName,
      speed: voiceSpeed,
      responseFormat: voiceFormat,
      stylePrompt: voiceStyle,
    }

    enqueueJob('voice', 'Voice generation', async () => {
      const startedAt = Date.now()
      const output = await call<MediaResult>('generate_speech', { request })
      rememberModelUse('voice', request.model)
      setResultGroups((existing) => [createResultGroup([output], `Voice · ${formatElapsed(Date.now() - startedAt)}`), ...existing])
    })
  }

  function transcribeSpeech(event: FormEvent) {
    event.preventDefault()
    if (!transcribeAudio) {
      setError('Choose an audio or video file to transcribe')
      setLastActionMs(null)
      setStatus('Needs attention')
      return
    }

    const request = {
      model: transcribeModel,
      audio: transcribeAudio,
      fileName: transcribeFileName || 'audio',
      mimeType: transcribeMimeType,
      responseFormat: selectedTranscribeResponseFormat,
      timestamps: supportsTranscribeTimestamps ? transcribeTimestamps : false,
      language: supportsTranscribeLanguage ? transcribeLanguage : '',
    }

    enqueueJob('transcribe', 'Speech transcription', async () => {
      const startedAt = Date.now()
      const output = await call<MediaResult>('transcribe_audio', { request })
      rememberModelUse('transcribe', request.model)
      setResultGroups((existing) => [createResultGroup([output], `Speech -> Text · ${formatElapsed(Date.now() - startedAt)}`), ...existing])
    })
  }

  function addCustomModel(event: FormEvent) {
    event.preventDefault()
    const id = customModelId.trim()
    if (!id) return
    const record: ModelRecord = {
      id,
      name: customModelName.trim() || id,
      kind: managerKind,
      modes: [managerKind],
      controls: {},
    }
    // Adding an id that was removed earlier brings it back: the hidden list
    // filters custom entries too, so leaving it there would swallow the add.
    const next: Overrides = {
      hidden: {
        ...overrides.hidden,
        [managerKind]: (overrides.hidden[managerKind] ?? []).filter((entry) => entry !== id),
      },
      custom: {
        ...overrides.custom,
        [managerKind]: [...(overrides.custom[managerKind] ?? []).filter((entry) => entry.id !== id), record],
      },
    }
    setOverrides(next)
    writeOverrides(next)
    setCustomModelId('')
    setCustomModelName('')
  }

  function hideModel(kind: ModelKind, id: string) {
    const next: Overrides = {
      custom: {
        ...overrides.custom,
        [kind]: (overrides.custom[kind] ?? []).filter((entry) => entry.id !== id),
      },
      hidden: {
        ...overrides.hidden,
        [kind]: Array.from(new Set([...(overrides.hidden[kind] ?? []), id])),
      },
    }
    setOverrides(next)
    writeOverrides(next)
  }

  function restoreAllModels() {
    const next: Overrides = { custom: overrides.custom, hidden: {} }
    setOverrides(next)
    writeOverrides(next)
    setStatus('Restored every removed model')
  }

  function restoreModel(kind: ModelKind, id: string) {
    const next: Overrides = {
      custom: overrides.custom,
      hidden: {
        ...overrides.hidden,
        [kind]: (overrides.hidden[kind] ?? []).filter((entry) => entry !== id),
      },
    }
    setOverrides(next)
    writeOverrides(next)
  }

  if (!startupReady) {
    return <StartupSplash />
  }

  return (
    <div
      className="app-shell"
      onMouseOver={(event) => showTooltipFromTarget(event.target)}
      onMouseOut={handleTooltipOut}
      onMouseMove={mixPointerBurnSeed}
      onFocus={(event) => showTooltipFromTarget(event.target)}
      onBlur={handleTooltipBlur}
    >
      <aside className="rail">
        <nav className="mode-nav">
          {modes.map((item) => {
            const Icon = item.icon
            return (
              <Fragment key={item.id}>
                <button
                  className={classNames('mode-button', mode === item.id && (item.id !== 'video' || !isVideoUpscale) && 'active')}
                  onClick={() => setMode(item.id)}
                  type="button"
                  title={item.label}
                >
                  <Icon size={18} />
                  <span>{item.label}</span>
                </button>
                {item.id === 'video' && (
                  <button
                    className={classNames('mode-button', mode === 'video' && isVideoUpscale && 'active')}
                    onClick={() => {
                      setMode('video')
                      setVideoModel('topaz-video-upscale')
                    }}
                    type="button"
                    title="Scale Video"
                  >
                    <Maximize2 size={18} />
                    <span>Scale Video</span>
                  </button>
                )}
              </Fragment>
            )
          })}
        </nav>
        <div className="rail-footer">
          {settings.showDiemBalance && (
            <div className={classNames('diem-status', diemSnapshot?.error && 'error', diemSnapshot?.warning && 'warning')} title={diemTitle}>
              {diemLabel}
            </div>
          )}
          <div className="rail-build" title={formatBuildVersion(buildVersion)}>
            {formatBuildVersion(buildVersion)}
          </div>
        </div>
      </aside>

      <main className="workspace">
        <header className="topbar">
          <div>
            <h1>{modes.find((item) => item.id === mode)?.label}</h1>
            <p>{keyConfigured ? 'API key ready' : 'API key missing'} · Models: {formatDate(models.lastFetched)}</p>
          </div>
          <div className="topbar-actions">
            {settings.privateSession && <span className="private-badge">PRIVATE</span>}
            <button
              className={classNames('icon-button', 'private-toggle', settings.privateSession && 'active')}
              type="button"
              onClick={togglePrivateSession}
              title={settings.privateSession ? 'Private Session is on' : 'Private Session'}
            >
              <EyeOff size={18} />
            </button>
            <button
              className="icon-button danger"
              type="button"
              onClick={burnPrivateSession}
              title="Move private session to burn folder"
            >
              <Flame size={18} />
            </button>
            <button className="icon-button" type="button" onClick={() => setMode('settings')} title="Settings">
              <Settings size={18} />
            </button>
          </div>
        </header>

        {error && <div className="notice error">{error}</div>}
        <div className="notice">
          {loading || hasRunningJobs ? <Loader2 className="spin" size={16} /> : null}
          <span className="notice-message">{status || 'Ready'}</span>
          {(runningJobCount > 0 || queuedJobCount > 0) && (
            <span className="elapsed-pill">{runningJobCount} running · {queuedJobCount} queued</span>
          )}
          {activeElapsedLabel && <span className="elapsed-pill">{activeElapsedLabel}</span>}
          {completedElapsedLabel && <span className="elapsed-pill">{completedElapsedLabel}</span>}
          {tooltip && <span className="tooltip-hint">{tooltip}</span>}
        </div>

        <section className="content-grid">
          <div className="tool-surface">
            {mode === 'image' && (
              <form onSubmit={generateImage} className="tool-form">
                <ModelSelect label="Model" value={imageModel} onChange={setImageModel} models={imageModels} recentModelIds={recentModels.image} />
                <TextField label="Title" value={imageTitle} onChange={setImageTitle} />
                <PromptArea value={prompt} onChange={setPrompt} />
                <PromptArea label="Negative prompt" value={negativePrompt} onChange={setNegativePrompt} rows={3} />
                <div className="control-grid">
                  <SelectField label="Aspect" value={selectedAspectRatio} onChange={setAspectRatio} options={imageRatios} />
                  {imageResolutions.length > 0 && (
                    <label className="field compact">
                      <span>Resolution</span>
                      <select value={selectedImageResolution} onChange={(event) => setImageResolution(event.target.value)}>
                        <option value="">Auto</option>
                        {imageResolutions.map((option) => <option key={option} value={option}>{option}</option>)}
                      </select>
                    </label>
                  )}
                  <SelectField label="Format" value={imageFormat} onChange={setImageFormat} options={['webp', 'png', 'jpeg']} />
                  <NumberField label="Variants" value={variants} min={1} max={4} step={1} onChange={setVariants} />
                  <NumberField label="Steps" value={steps} min={1} max={80} step={1} onChange={setSteps} />
                  <NumberField label="CFG" value={cfgScale} min={1} max={20} step={0.5} onChange={setCfgScale} />
                  <TextField label="Seed" value={seed} onChange={setSeed} />
                  <NumberField label="Concurrent" value={concurrency.image} min={1} max={12} step={1} onChange={(value) => updateConcurrency('image', value)} />
                </div>
                <label className="toggle-row">
                  <input type="checkbox" checked={hideWatermark} onChange={(event) => setHideWatermark(event.target.checked)} />
                  <span>Hide watermark</span>
                </label>
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={lockSeed}
                    onChange={(event) => {
                      setLockSeed(event.target.checked)
                      if (event.target.checked) setRandomSeed(false)
                    }}
                  />
                  <span>Lock seed</span>
                </label>
                <label className="toggle-row">
                  <input
                    type="checkbox"
                    checked={randomSeed}
                    onChange={(event) => {
                      setRandomSeed(event.target.checked)
                      if (event.target.checked) setLockSeed(false)
                    }}
                  />
                  <span>Random seed</span>
                </label>
                <QueueSummary label="Image queue" stats={jobStats.image} limit={concurrency.image} now={jobNow} />
                <SubmitButton busy={jobStats.image.running > 0} icon={Wand2}>Generate Image</SubmitButton>
              </form>
            )}

            {mode === 'edit' && (
              <form className="tool-form">
                <ModelSelect label="Model" value={editModel} onChange={setEditModel} models={editModels} recentModelIds={recentModels.edit} />
                <div className="edit-source-layout">
                  <SourcePicker
                    className="edit-source-main"
                    label="Image 1"
                    source={editSourceImages[0]}
                    onFile={(file) => loadEditSourceImage(0, file)}
                    onSource={(value) => void setEditSourceImageFromData(0, value)}
                    onFlip={() => flipEditSourceImage(0)}
                    onClear={() => clearEditSourceImage(0)}
                  />
                  <div className="edit-source-row">
                    {[1, 2].map((index) => (
                      <SourcePicker
                        key={index}
                        label={`Ref Image ${index + 1}`}
                        source={editSourceImages[index]}
                        onFile={(file) => loadEditSourceImage(index, file)}
                        onSource={(value) => void setEditSourceImageFromData(index, value)}
                        onFlip={() => flipEditSourceImage(index)}
                        onClear={() => clearEditSourceImage(index)}
                      />
                    ))}
                  </div>
                </div>
                <PromptArea value={prompt} onChange={setPrompt} />
                <AngleHelper
                  onInsert={(instruction) =>
                    setPrompt((current) => (current.trim() ? `${current.trim()} ${instruction}` : instruction))
                  }
                />
                <div className="control-grid">
                  <SelectField label="Aspect Ratio" value={selectedEditAspectRatio} onChange={setEditAspectRatio} options={editRatios} />
                  {editResolutions.length > 0 && (
                    <SelectField label="Resolution" value={selectedEditResolution} onChange={setEditResolution} options={editResolutions} />
                  )}
                  <NumberField label="Concurrent" value={concurrency.edit} min={1} max={12} step={1} onChange={(value) => updateConcurrency('edit', value)} />
                </div>
                <div className="action-row">
                  <button className="primary-action" type="button" onClick={editImage} disabled={!hasEditSource}>
                    {jobStats.edit.running > 0 ? <Loader2 className="spin" size={18} /> : <Scissors size={18} />}
                    Edit / Combine
                  </button>
                  <div className="scale-action">
                    <div className="scale-toggle" role="group" aria-label="Upscale factor">
                      {[2, 4].map((scale) => (
                        <button
                          key={scale}
                          className={classNames('scale-option', upscaleScale === scale && 'active')}
                          type="button"
                          onClick={() => setUpscaleScale(scale as UpscaleScale)}
                        >
                          {scale}x
                        </button>
                      ))}
                    </div>
                    <button className="secondary-action" type="button" onClick={upscaleImage} disabled={!hasEditSource}>
                      {jobStats.edit.running > 0 ? <Loader2 className="spin" size={18} /> : <Maximize2 size={18} />}
                      Scale Image
                    </button>
                  </div>
                  <button className="secondary-action" type="button" onClick={removeBackground} disabled={!hasEditSource}>
                    {jobStats.edit.running > 0 ? <Loader2 className="spin" size={18} /> : <Eraser size={18} />}
                    Remove Background
                  </button>
                </div>
                <QueueSummary label="Edit queue" stats={jobStats.edit} limit={concurrency.edit} now={jobNow} />
              </form>
            )}

            {mode === 'video' && (
              <form onSubmit={queueVideo} className="tool-form">
                <ModelSelect label="Model" value={videoModel} onChange={setVideoModel} models={videoModels} recentModelIds={recentModels.video} />
                {isVideoUpscale ? (
                  <div className="reference-panel">
                    <MediaSlot
                      label="Source Video"
                      accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
                      icon={Video}
                      source={sourceVideo}
                      onFile={loadSourceVideo}
                      onClear={clearSourceVideo}
                    />
                    <div className="notice inline" role="note">
                      <Maximize2 size={16} />
                      <span className="notice-message">
                        Topaz keeps the FPS. Choose 1x for enhancement, 2x for standard upscale, or 4x for maximum upscale.
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="reference-panel">
                    {isTextToVideo && (
                      <div className="notice inline warning" role="note">
                        <Wand2 size={16} />
                        <span className="notice-message">This is a text-to-video model — images are not supported and won&apos;t be sent.</span>
                      </div>
                    )}
                    {supportsSourceImage && (supportsEndImage ? (
                      <div className="reference-section">
                        <div className="reference-section-head">
                          <span>{requiresEndImage ? 'First and last frame' : 'Frames'}</span>
                          <small className="reference-hint">
                            {requiresEndImage ? 'The video starts on the first frame and ends on the last' : 'The last frame is optional'}
                          </small>
                        </div>
                        <div className="video-frame-pair">
                          <SourcePicker
                            label="First Frame"
                            source={sourceImage}
                            onFile={loadSourceImage}
                            onSource={(value) => void setSourceImageFromData(value)}
                            onClear={() => setSourceImage('')}
                          />
                          <SourcePicker
                            label={requiresEndImage ? 'Last Frame' : 'Last Frame (optional)'}
                            source={endImage}
                            onFile={loadEndImage}
                            onSource={(value) => void setEndImageFromData(value)}
                            onClear={() => setEndImage('')}
                          />
                        </div>
                      </div>
                    ) : (
                      <SourcePicker
                        label={isMotionControl ? 'Character Image' : takesGuideImage ? 'Reference Image (optional)' : 'Source Image'}
                        source={sourceImage}
                        onFile={loadSourceImage}
                        onSource={(value) => void setSourceImageFromData(value)}
                        onClear={() => setSourceImage('')}
                      />
                    ))}
                    {supportsVideoInput && (
                      <MediaSlot
                        label="Source Video"
                        accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
                        icon={Video}
                        source={sourceVideo}
                        onFile={loadSourceVideo}
                        onClear={clearSourceVideo}
                      />
                    )}
                    {supportsAudioInput && (
                      <MediaSlot
                        label="Background Audio (optional)"
                        accept="audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav"
                        icon={Volume2}
                        source={sourceAudio}
                        onFile={loadSourceAudio}
                        onClear={() => setSourceAudio('')}
                      />
                    )}
                    {maxReferenceImages > 0 && (
                      <div className="reference-section">
                        <div className="reference-section-head">
                          <span>Reference images (up to {maxReferenceImages})</span>
                          <small className="reference-hint">Prompt tokens &lt;Image 1&gt; … &lt;Image {maxReferenceImages}&gt; match slot order</small>
                        </div>
                        <div className="edit-source-layout">
                          <SourcePicker
                            className="edit-source-main"
                            label="Image 1"
                            source={referenceImages[0] ?? ''}
                            onFile={(file) => loadReferenceImage(0, file)}
                            onSource={(value) => void setReferenceImageFromData(0, value)}
                            onFlip={() => flipReferenceImage(0)}
                            onClear={() => clearReferenceImage(0)}
                          />
                          {maxReferenceImages > 1 && (
                            <div className="edit-source-row">
                              {Array.from({ length: maxReferenceImages - 1 }, (_, offset) => offset + 1).map((index) => (
                                <SourcePicker
                                  key={index}
                                  label={`Image ${index + 1}`}
                                  source={referenceImages[index] ?? ''}
                                  onFile={(file) => loadReferenceImage(index, file)}
                                  onSource={(value) => void setReferenceImageFromData(index, value)}
                                  onFlip={() => flipReferenceImage(index)}
                                  onClear={() => clearReferenceImage(index)}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                    {maxReferenceVideos > 0 && (
                      <div className="reference-section">
                        <div className="reference-section-head">
                          <span>Reference videos (up to {maxReferenceVideos})</span>
                          <small className="reference-hint">Use &lt;Video 1&gt; … in the prompt</small>
                        </div>
                        <div className="edit-source-row">
                          {Array.from({ length: maxReferenceVideos }, (_, index) => (
                            <MediaSlot
                              key={index}
                              label={`Video ${index + 1}`}
                              accept="video/*"
                              icon={Video}
                              source={referenceVideos[index] ?? ''}
                              onFile={(file) => loadReferenceVideo(index, file)}
                              onClear={() => clearReferenceVideo(index)}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                    {maxReferenceAudios > 0 && (
                      <div className="reference-section">
                        <div className="reference-section-head">
                          <span>Reference audio (up to {maxReferenceAudios})</span>
                          <small className="reference-hint">Use &lt;Audio 1&gt; … ; audio cannot be the only reference</small>
                        </div>
                        <div className="edit-source-row">
                          {Array.from({ length: maxReferenceAudios }, (_, index) => (
                            <MediaSlot
                              key={index}
                              label={`Audio ${index + 1}`}
                              accept="audio/*"
                              icon={Volume2}
                              source={referenceAudios[index] ?? ''}
                              onFile={(file) => loadReferenceAudio(index, file)}
                              onClear={() => clearReferenceAudio(index)}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {!isVideoUpscale && <PromptArea label="Motion prompt" value={prompt} onChange={setPrompt} />}
                {!isVideoUpscale && <PromptArea label="Negative prompt" value={negativePrompt} onChange={setNegativePrompt} rows={3} />}
                <div className="control-grid">
                  {isVideoUpscale ? (
                    <>
                      <SelectField
                        label="Scale"
                        value={`${videoUpscaleFactor}x`}
                        onChange={(value) => setVideoUpscaleFactor(Number.parseInt(value, 10) as VideoUpscaleFactor)}
                        options={['1x', '2x', '4x']}
                      />
                    </>
                  ) : (
                    <>
                      {videoDurations.length > 0 && !usesSourceVideoLength && <SelectField label="Duration" value={selectedVideoDuration} onChange={setVideoDuration} options={videoDurations} />}
                      {videoResolutions.length > 0 && <SelectField label="Resolution" value={selectedVideoResolution} onChange={setVideoResolution} options={videoResolutions} />}
                      {videoRatios.length > 0 && <SelectField label="Aspect" value={selectedVideoAspectRatio} onChange={setVideoAspectRatio} options={videoRatios} />}
                      <NumberField label="Variants" value={videoVariants} min={1} max={MAX_VIDEO_VARIANTS} step={1} onChange={setVideoVariants} />
                    </>
                  )}
                  {usesSourceVideoLength && (
                    <NumberField
                      label="Seconds"
                      value={upscaleSeconds}
                      min={1}
                      max={sourceVideoSeconds > 0 ? Math.min(VIDEO_UPSCALE_MAX_SECONDS, Math.round(sourceVideoSeconds * 10) / 10) : VIDEO_UPSCALE_MAX_SECONDS}
                      step={1}
                      onChange={setUpscaleSeconds}
                    />
                  )}
                  <NumberField label="Concurrent" value={concurrency.video} min={1} max={12} step={1} onChange={(value) => updateConcurrency('video', value)} />
                </div>
                {usesSourceVideoLength && (
                  <small className="reference-hint">
                    Uses up to {VIDEO_UPSCALE_MAX_SECONDS} s of the source video
                    {sourceVideoSeconds > 0 ? ` (this clip is ${sourceVideoSeconds.toFixed(1)} s)` : ''}. Enter fewer seconds to send only the start. A clip longer than the model takes (MiniMax Recast: 30 s) is cut to its limit. Trimming uses ffmpeg.
                  </small>
                )}
                <QueueSummary label="Video queue" stats={jobStats.video} limit={concurrency.video} now={jobNow} />
                <SubmitButton busy={jobStats.video.running > 0} icon={isVideoUpscale ? Maximize2 : Video}>
                  {isVideoUpscale ? 'Scale Video' : 'Queue Video'}
                </SubmitButton>
              </form>
            )}

            {mode === 'music' && (
              <form onSubmit={(event) => queueAudio(event, 'music')} className="tool-form">
                <ModelSelect label="Model" value={musicModel} onChange={setMusicModel} models={musicModels} recentModelIds={recentModels.music} />
                <PromptArea value={prompt} onChange={setPrompt} />
                {supportsMusicLyrics && !supportsMusicLyricsOptimizer && <PromptArea label="Lyrics" value={lyrics} onChange={setLyrics} rows={4} />}
                {supportsMusicLyrics && supportsMusicLyricsOptimizer && !lyricsOptimizer && <PromptArea label="Lyrics" value={lyrics} onChange={setLyrics} rows={4} />}
                <div className="control-grid">
                  {supportsMusicDuration && (
                    <TextField
                      label="Duration seconds"
                      value={musicDuration}
                      onChange={updateMusicDuration}
                      type="number"
                      min={musicDurationBounds.min}
                      max={musicDurationBounds.max}
                      step={1}
                    />
                  )}
                  <NumberField label="Concurrent" value={concurrency.music} min={1} max={12} step={1} onChange={(value) => updateConcurrency('music', value)} />
                </div>
                {supportsMusicInstrumental && (
                  <label className="toggle-row">
                    <input type="checkbox" checked={instrumental} onChange={(event) => setInstrumental(event.target.checked)} />
                    <span>Instrumental</span>
                  </label>
                )}
                {supportsMusicLyricsOptimizer && (
                  <label className="toggle-row">
                    <input type="checkbox" checked={lyricsOptimizer} onChange={(event) => setLyricsOptimizer(event.target.checked)} />
                    <span>Auto lyrics</span>
                  </label>
                )}
                <QueueSummary label="Music queue" stats={jobStats.music} limit={concurrency.music} now={jobNow} />
                <SubmitButton busy={jobStats.music.running > 0} icon={Music}>Queue Music</SubmitButton>
              </form>
            )}

            {mode === 'sfx' && (
              <form onSubmit={(event) => queueAudio(event, 'sfx')} className="tool-form">
                <ModelSelect label="Model" value={sfxModel} onChange={setSfxModel} models={sfxModels} recentModelIds={recentModels.sfx} />
                <PromptArea value={prompt} onChange={setPrompt} />
                <div className="control-grid">
                  {supportsSfxDuration && (
                    <TextField
                      label="Duration seconds"
                      value={sfxDuration}
                      onChange={updateSfxDuration}
                      type="number"
                      min={sfxDurationBounds.min}
                      max={sfxDurationBounds.max}
                      step={1}
                    />
                  )}
                  <NumberField label="Concurrent" value={concurrency.sfx} min={1} max={12} step={1} onChange={(value) => updateConcurrency('sfx', value)} />
                </div>
                <QueueSummary label="SFX queue" stats={jobStats.sfx} limit={concurrency.sfx} now={jobNow} />
                <SubmitButton busy={jobStats.sfx.running > 0} icon={Volume2}>Queue SFX</SubmitButton>
              </form>
            )}

            {mode === 'voice' && (
              <form onSubmit={generateVoice} className="tool-form">
                <ModelSelect label="Model" value={voiceModel} onChange={setVoiceModel} models={voiceModels} recentModelIds={recentModels.voice} />
                <PromptArea label="Text" value={voiceText} onChange={setVoiceText} rows={7} />
                <div className="control-grid">
                  <SelectField label="Voice" value={voiceName || voiceOptions[0] || ''} onChange={setVoiceName} options={voiceOptions} />
                  <NumberField label="Speed" value={voiceSpeed} min={0.25} max={4} step={0.05} onChange={setVoiceSpeed} />
                  <SelectField label="Format" value={voiceFormat} onChange={setVoiceFormat} options={['mp3', 'wav', 'flac', 'aac', 'opus']} />
                  <NumberField label="Concurrent" value={concurrency.voice} min={1} max={12} step={1} onChange={(value) => updateConcurrency('voice', value)} />
                </div>
                <PromptArea label="Style prompt" value={voiceStyle} onChange={setVoiceStyle} rows={3} />
                <QueueSummary label="Voice queue" stats={jobStats.voice} limit={concurrency.voice} now={jobNow} />
                <SubmitButton busy={jobStats.voice.running > 0} icon={Mic2}>Generate Voice</SubmitButton>
              </form>
            )}

            {mode === 'transcribe' && (
              <form onSubmit={transcribeSpeech} className="tool-form">
                <ModelSelect label="Model" value={transcribeModel} onChange={setTranscribeModel} models={transcribeModels} recentModelIds={recentModels.transcribe} />
                <TranscribeFilePicker
                  fileName={transcribeFileName}
                  mimeType={transcribeMimeType}
                  fileSize={transcribeFileSize}
                  onFile={loadTranscribeFile}
                  onClear={clearTranscribeFile}
                />
                <div className="control-grid">
                  <SelectField label="Format" value={selectedTranscribeResponseFormat} onChange={setTranscribeResponseFormat} options={transcribeResponseFormats} />
                  {supportsTranscribeLanguage && (
                    <TextField label="Language" value={transcribeLanguage} onChange={setTranscribeLanguage} />
                  )}
                  <NumberField label="Concurrent" value={concurrency.transcribe} min={1} max={12} step={1} onChange={(value) => updateConcurrency('transcribe', value)} />
                </div>
                {supportsTranscribeTimestamps && (
                  <label className="toggle-row">
                    <input type="checkbox" checked={transcribeTimestamps} onChange={(event) => setTranscribeTimestamps(event.target.checked)} />
                    <span>Include timestamps</span>
                  </label>
                )}
                <QueueSummary label="Speech queue" stats={jobStats.transcribe} limit={concurrency.transcribe} now={jobNow} />
                <SubmitButton busy={jobStats.transcribe.running > 0} icon={FileText}>Transcribe</SubmitButton>
              </form>
            )}

            {mode === 'models' && (
              <div className="tool-form">
                <div className="inline-header">
                  <h2>Model Manager</h2>
                  <button className="secondary-action" type="button" onClick={refreshModelCatalog}>
                    <RefreshCw size={16} />
                    Get Latest From Venice
                  </button>
                  <button
                    className="secondary-action"
                    type="button"
                    onClick={restoreAllModels}
                    disabled={!Object.values(overrides.hidden).some((ids) => (ids ?? []).length > 0)}
                    title="Bring back every removed model, in every type"
                  >
                    <RotateCcw size={16} />
                    Restore All
                  </button>
                </div>
                <form className="model-add" onSubmit={addCustomModel}>
                  <SelectField label="Type" value={managerKind} onChange={(value) => setManagerKind(value as ModelKind)} options={['image', 'edit', 'video', 'music', 'sfx', 'voice', 'transcribe']} />
                  <TextField label="Model ID" value={customModelId} onChange={setCustomModelId} />
                  <TextField label="Name" value={customModelName} onChange={setCustomModelName} />
                  <button className="icon-button add-button" type="submit" title="Add model">
                    <Plus size={18} />
                  </button>
                </form>
                <ModelTable kind={managerKind} models={modelList(models, overrides, managerKind)} onHide={hideModel} />
                {(overrides.hidden[managerKind] ?? []).length > 0 && (
                  <>
                    <h3 className="model-hidden-heading">Removed models</h3>
                    <HiddenModelTable
                      kind={managerKind}
                      ids={overrides.hidden[managerKind] ?? []}
                      catalog={models[kindToCacheKey[managerKind]] ?? []}
                      onRestore={restoreModel}
                    />
                  </>
                )}
              </div>
            )}

            {mode === 'settings' && (
              <div className="tool-form">
                <form onSubmit={saveKey} className="settings-block">
                  <h2>API Key</h2>
                  <div className="key-row">
                    <input
                      value={apiKey}
                      onChange={(event) => setApiKey(event.target.value)}
                      type="password"
                      autoComplete="off"
                      placeholder={keyConfigured ? 'Stored in OS credential store' : 'Venice API key'}
                    />
                    <button className="icon-button" type="submit" title="Save API key">
                      <KeyRound size={18} />
                    </button>
                    <button className="icon-button danger" type="button" onClick={clearKey} title="Clear API key">
                      <Trash2 size={18} />
                    </button>
                  </div>
                </form>

                <div className="settings-block">
                  <h2>Theme</h2>
                  <div className="theme-grid">
                    {themes.map((theme) => (
                      <button
                        type="button"
                        key={theme.id}
                        className={classNames('theme-button', settings.theme === theme.id && 'active')}
                        onClick={() => chooseTheme(theme.id)}
                      >
                        <span className="swatches">
                          {theme.colors.map((color) => <span key={color} style={{ background: color }} />)}
                        </span>
                        <span>{theme.name}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="settings-block">
                  <div className="inline-header">
                    <h2>Updates</h2>
                    <button className="secondary-action" type="button" onClick={() => checkForUpdates(true)} disabled={updateChecking}>
                      <RefreshCw className={classNames(updateChecking && 'spin')} size={16} />
                      Check
                    </button>
                  </div>
                  <div className="update-panel">
                    <div>
                      <strong>
                        {updateCheck
                          ? updateCheck.updateAvailable
                            ? `Version ${updateCheck.latestVersion} available`
                            : 'Up to date'
                          : updateChecking
                            ? 'Checking for updates'
                            : 'Not checked yet'}
                      </strong>
                      <small>
                        Current {buildVersion || 'unknown'}
                        {updateCheck?.checkedAt ? ` · Checked ${formatDate(updateCheck.checkedAt)}` : ''}
                      </small>
                      {updateCheck && (
                        <small>
                          {updateTargetLabel(updateCheck.updateTarget)}
                          {updateCheck.recommendedAsset ? ` · ${updateCheck.recommendedAsset.name}` : ' · opens the GitHub release page'}
                        </small>
                      )}
                      {updateError && <small className="error-text">{updateError}</small>}
                    </div>
                    {updateCheck?.updateAvailable && (
                      <div className="update-actions">
                        {updateCheck.recommendedAsset ? (
                          <button className="secondary-action" type="button" onClick={downloadUpdateInstaller} disabled={loading}>
                            <Download size={16} />
                            {updateDownloadLabel(updateCheck)}
                          </button>
                        ) : (
                          <button className="secondary-action" type="button" onClick={openUpdateRelease}>
                            <Maximize2 size={16} />
                            Release
                          </button>
                        )}
                        {updateCheck.recommendedAsset && (
                          <button className="secondary-action" type="button" onClick={openUpdateRelease}>
                            <Maximize2 size={16} />
                            Release
                          </button>
                        )}
                        {downloadedInstallerPath && (
                          <button className="secondary-action" type="button" onClick={runDownloadedInstaller}>
                            <Play size={16} />
                            {updateRunLabel(updateCheck)}
                          </button>
                        )}
                      </div>
                    )}
                    {updateCheck?.recommendedAsset && (
                      <small className="field-help">
                        Selected: {updateCheck.recommendedAsset.name}
                        {updateCheck.recommendedAsset.size ? ` · ${formatByteCount(updateCheck.recommendedAsset.size)}` : ''}
                      </small>
                    )}
                  </div>
                </div>

                {startupTimingSummary && (
                  <div className="settings-block">
                    <div className="inline-header">
                      <div className="startup-summary">
                        <h2>Startup</h2>
                        <small>
                          Ready in {roundMs(startupTimingSummary.frontendTotalMs).toLocaleString()} ms
                          {startupTimingSummary.backend ? ` · backend ${roundMs(startupTimingSummary.backend.appStateTotalMs).toLocaleString()} ms` : ''}
                        </small>
                      </div>
                      <button
                        className="icon-button"
                        type="button"
                        title={showStartupTimingDetails ? 'Hide startup details' : 'Show startup details'}
                        aria-expanded={showStartupTimingDetails}
                        onClick={() => setShowStartupTimingDetails((value) => !value)}
                      >
                        {showStartupTimingDetails ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                      </button>
                    </div>
                    {showStartupTimingDetails && (
                      <div className="startup-timings">
                        {startupTimingRows(startupTimingSummary).map((entry) => (
                          <div key={entry.section}>
                            <span>{entry.section}</span>
                            <strong>{entry.ms.toLocaleString()} ms</strong>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="settings-block">
                  <h2>Output</h2>
                  <div className="key-row">
                    <input
                      value={settings.outputDir}
                      readOnly
                      placeholder="Desktop\\VeniceMedia"
                    />
                    <button className="icon-button" type="button" onClick={chooseOutputFolder} title="Choose output folder">
                      <FolderOpen size={18} />
                    </button>
                  </div>
                  <label className="toggle-row">
                    <input
                      type="checkbox"
                      checked={settings.writeMetadataSidecars}
                      disabled={settings.privateSession}
                      onChange={(event) => persistSettings({ ...settings, writeMetadataSidecars: event.target.checked })}
                    />
                    <span>Write metadata sidecars</span>
                  </label>
                  <small className="field-help">Private Session always skips sidecars.</small>
                  <label className="toggle-row">
                    <input
                      type="checkbox"
                      checked={settings.genericFilenames || settings.privateSession}
                      disabled={settings.privateSession}
                      onChange={(event) => persistSettings({ ...settings, genericFilenames: event.target.checked })}
                    />
                    <span>Generic filenames</span>
                  </label>
                  <small className="field-help">Uses timestamp and seed filenames instead of prompt or title text. Private Session always uses generic filenames.</small>
                </div>

                <div className="settings-block">
                  <h2>DIEM</h2>
                  <label className="toggle-row">
                    <input
                      type="checkbox"
                      checked={settings.showDiemBalance}
                      onChange={(event) => persistSettings({ ...settings, showDiemBalance: event.target.checked })}
                    />
                    <span>Show DIEM left</span>
                  </label>
                  <small className="field-help">Refreshes once every 3 minutes. Shows percent left when Venice returns an epoch allocation, otherwise falls back to the DIEM balance.</small>
                </div>

                <div className="settings-block">
                  <h2>AI Agent Control</h2>
                  <label className="toggle-row">
                    <input
                      type="checkbox"
                      checked={settings.enableAgentControl}
                      disabled={Boolean(agentControlBusyMessage)}
                      onChange={(event) => persistSettings({ ...settings, enableAgentControl: event.target.checked })}
                    />
                    <span>Enable AI Agent Remote Control</span>
                  </label>
                  <small className="field-help">
                    Starts a local HTTP API on the selected port. This setting is saved across launches. By default it binds to your Tailscale IP when available, otherwise 127.0.0.1.
                  </small>
                  <label className="toggle-row">
                    <input
                      type="checkbox"
                      checked={settings.agentControlBindAll}
                      disabled={Boolean(agentControlBusyMessage)}
                      onChange={(event) => persistSettings({ ...settings, agentControlBindAll: event.target.checked })}
                    />
                    <span>Bind all interfaces (advanced)</span>
                  </label>
                  <small className="field-help">
                    Leave this off unless a trusted agent cannot connect through the normal Tailscale or localhost address. It is mainly useful for LAN, VM, Docker, WSL, or unusual remote-agent setups.
                  </small>
                  {settings.agentControlBindAll && (
                    <small className="field-help danger-help">
                      This listens on 0.0.0.0, so every reachable network adapter can accept Agent Control connections. Use a trusted network and rotate the token first.
                    </small>
                  )}
                  <label className="field">
                    <span>Control Port</span>
                    <input
                      type="number"
                      min="1"
                      max="65535"
                      value={agentControlPortDraft}
                      disabled={Boolean(agentControlBusyMessage)}
                      onChange={(event) => setAgentControlPortDraft(event.target.value)}
                      onBlur={() => { void applyAgentControlPort() }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.currentTarget.blur()
                        }
                      }}
                    />
                  </label>
                  {settings.enableAgentControl && settings.agentControlToken && (
                    <div className="agent-control-details">
                      <label className="field">
                        <span>Control Token</span>
                        <div className="agent-value-row">
                          <input
                            className="agent-value-input"
                            value={settings.agentControlToken}
                            readOnly
                          />
                          <button
                            type="button"
                            className="agent-copy-button"
                            onClick={() => copyAgentControlValue(settings.agentControlToken || '', 'Token')}
                            title="Copy token"
                          >
                            Copy
                          </button>
                          <button
                            type="button"
                            className="agent-copy-button agent-rotate-button"
                            onClick={rotateAgentControlToken}
                            disabled={Boolean(agentControlBusyMessage)}
                            title="Rotate token"
                          >
                            Rotate
                          </button>
                        </div>
                      </label>
                      <label className="field">
                        <span>Control Address</span>
                        <div className="agent-value-row">
                          <input
                            className="agent-value-input"
                            value={agentControlAddress || `127.0.0.1:${settings.agentControlPort || DEFAULT_AGENT_CONTROL_PORT}`}
                            readOnly
                          />
                          <button
                            type="button"
                            className="agent-copy-button"
                            onClick={() => copyAgentControlValue(agentControlAddress || `127.0.0.1:${settings.agentControlPort || DEFAULT_AGENT_CONTROL_PORT}`, 'Control address')}
                            title="Copy control address"
                          >
                            Copy
                          </button>
                        </div>
                      </label>
                      <small className="field-help">
                        Give the agent this address and control token. If using Tailscale and the agent times out, check that Tailscale Access controls allow the remote agent source to reach this machine on the selected TCP port.
                      </small>
                    </div>
                  )}
                </div>

                <div className="settings-block">
                  <h2>Burn Seed</h2>
                  <label className="field">
                    <span>Live entropy</span>
                    <input value={burnSeed} readOnly />
                    <small className="field-help">Updates every 5 seconds and mixes mouse movement before burning files.</small>
                  </label>
                </div>
              </div>
            )}
          </div>

          <aside className="result-panel">
            {(runningJobCount > 0 || queuedJobCount > 0 || remoteQueues.length > 0) && (
              <div className="queue-stack">
                {(runningJobCount > 0 || queuedJobCount > 0) && (
                  <div className="queue-panel">
                    <div>
                      <span className="eyebrow">Local Queue</span>
                      <strong>{runningJobCount} running · {queuedJobCount} waiting</strong>
                      <small>
                        {JOB_KINDS
                          .filter((kind) => jobStats[kind].running > 0 || jobStats[kind].queued > 0)
                          .map((kind) => queueKindSummary(kind, jobStats[kind], concurrency[kind]))
                          .join(' · ')}
                      </small>
                    </div>
                  </div>
                )}
                {remoteQueues.map((entry) => (
                  <div className="queue-panel" key={entry.id}>
                    <div>
                      <span className="eyebrow">{JOB_LABELS[entry.kind]} Venice Queue</span>
                      <strong>{entry.queueId}</strong>
                      <small>{entry.progressLabel || entry.status} · {formatElapsed(jobNow - entry.startedAt)}</small>
                    </div>
                    <div className="queue-panel-actions">
                      <Loader2 className="spin" size={18} />
                      <button
                        className="icon-button compact"
                        type="button"
                        onClick={() => cancelRemoteQueue(entry.id)}
                        title="Close queue"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="result-header">
              <div className="result-title">
                <h2>Results</h2>
                <span>{resultCount}</span>
              </div>
              <div className="result-actions">
                <button className="icon-button compact burn-button" type="button" onClick={burnFolder} title="Burn folder">
                  <BlackFlameIcon size={16} />
                </button>
                {resultCount > 0 && (
                  <>
                    <button className="icon-button compact" type="button" onClick={clearResults} title="Clear results">
                      <Eraser size={16} />
                    </button>
                    <button className="icon-button compact danger" type="button" onClick={() => moveResultFilesToBurn(resultFilePaths, 'all generated files')} title="Move all generated files to burn folder">
                      <Trash2 size={16} />
                    </button>
                  </>
                )}
                <button className="icon-button compact" type="button" onClick={openOutputFolder} title="Open output folder">
                  <FolderOpen size={16} />
                </button>
              </div>
            </div>
            <div className="results">
              {resultGroups.length === 0 && <div className="empty-results">No media yet</div>}
              {resultGroups.map((group) => (
                <section className="result-group" key={group.id}>
                  <div className="result-group-header">
                    <strong>{group.title}</strong>
                    <div className="result-actions">
                      <span>{group.results.length}</span>
                      <button className="icon-button compact danger" type="button" onClick={() => moveResultFilesToBurn(group.results.map((result) => result.filePath), 'this generated set')} title="Move generated set to burn folder">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  <div className={classNames('result-group-grid', group.kind !== 'images' && 'single')}>
                    {group.results.map((result) => (
                      <ResultCard
                        key={`${result.id}-${result.filePath}`}
                        result={result}
                        onSave={() => saveResultFile(result)}
                        onSaveImage={(format) => saveImageResultFile(result, format)}
                        onDelete={() => moveResultFilesToBurn([result.filePath], 'this file')}
                        onEdit={result.mimeType.startsWith('image/') ? () => sendResultToEdit(result) : undefined}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </aside>
        </section>
      </main>

      {agentControlBusyMessage && <AgentControlBusyModal message={agentControlBusyMessage} />}
    </div>
  )
}

function fileFilterForResult(result: MediaResult) {
  const extension = result.name.split('.').pop()?.trim().toLowerCase()
  if (extension && extension !== result.name.toLowerCase()) {
    return { name: result.mimeType || 'Media', extensions: [extension] }
  }
  if (result.mimeType.startsWith('image/')) return { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }
  if (result.mimeType.startsWith('video/')) return { name: 'Videos', extensions: ['mp4', 'webm', 'mov'] }
  if (result.mimeType.startsWith('audio/')) return { name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'flac'] }
  if (result.mimeType.startsWith('text/')) return { name: 'Text', extensions: ['txt'] }
  return { name: 'Media', extensions: ['bin'] }
}

type ImageSaveFormat = 'png' | 'webp'

// WebKitGTK's GStreamer video path stutters badly in the Linux AppImage, so on
// Linux the preview's play button hands the file to the desktop's default player.
const PLAY_VIDEO_EXTERNALLY = IS_LINUX_DESKTOP

function openMediaFile(path: string) {
  call<string>('open_media_file', { path }).catch((err) => console.error('Failed to open media file', err))
}

function mediaSourceForResult(result: MediaResult) {
  if (result.mimeType.startsWith('audio/') && result.dataUrl) return result.dataUrl
  return result.filePath ? convertFileSrc(result.filePath) : result.dataUrl
}

const ResultCard = memo(function ResultCard({
  result,
  onSave,
  onSaveImage,
  onDelete,
  onEdit,
}: {
  result: MediaResult
  onSave: () => void
  onSaveImage: (format: ImageSaveFormat) => void
  onDelete: () => void
  onEdit?: () => void
}) {
  const modelLabel = resultModelLabel(result)
  const mediaSource = mediaSourceForResult(result)
  const [useDataUrlPreview, setUseDataUrlPreview] = useState(false)
  const previewSource = useDataUrlPreview && result.dataUrl ? result.dataUrl : mediaSource

  return (
    <article className="result-item">
      {result.mimeType.startsWith('image/') && (
        <img
          src={previewSource}
          alt={result.name}
          draggable={Boolean(result.filePath)}
          onError={() => {
            if (!useDataUrlPreview && result.dataUrl) setUseDataUrlPreview(true)
          }}
          onDragStart={(event) => {
            // A result is dragged as its image file and nothing else: a file:// link in
            // text/uri-list, the type file managers use, which browsers and other apps take as a
            // file drop. Never the image's data as text: a multi-megabyte data URL on the drag
            // froze the app (the UI thread blocks writing it to a receiver that does not read).
            if (!result.filePath) {
              event.preventDefault()
              return
            }
            event.dataTransfer.clearData()
            event.dataTransfer.setData('text/uri-list', fileUrlForPath(result.filePath))
            event.dataTransfer.effectAllowed = 'copy'
          }}
        />
      )}
      {result.mimeType.startsWith('video/') && PLAY_VIDEO_EXTERNALLY && result.filePath ? (
        <button
          className="video-external"
          type="button"
          title="Play in default video player"
          onClick={() => openMediaFile(result.filePath)}
        >
          <video
            src={`${previewSource}#t=0.1`}
            preload="metadata"
            muted
            tabIndex={-1}
            onError={() => {
              if (!useDataUrlPreview && result.dataUrl) setUseDataUrlPreview(true)
            }}
          />
          <span className="video-external-play" aria-hidden="true">
            <Play size={28} />
          </span>
        </button>
      ) : result.mimeType.startsWith('video/') ? (
        <video
          src={previewSource}
          controls
          preload="metadata"
          onError={() => {
            if (!useDataUrlPreview && result.dataUrl) setUseDataUrlPreview(true)
          }}
        />
      ) : null}
      {result.mimeType.startsWith('audio/') && <audio src={mediaSource} controls />}
      {result.mimeType.startsWith('text/') && <pre className="transcript-preview">{result.text}</pre>}
      <div className="result-meta">
        <strong>{result.name}</strong>
        {modelLabel && <small>Model: {modelLabel}</small>}
        <small>{result.filePath}</small>
        <div className="result-links">
          {result.mimeType.startsWith('image/') ? (
            <>
              <button className="link-button" type="button" onClick={() => onSaveImage('png')}>
                <Download size={16} />
                Save PNG
              </button>
              <button className="link-button" type="button" onClick={() => onSaveImage('webp')}>
                <Download size={16} />
                Save WebP
              </button>
            </>
          ) : (
            <button className="link-button" type="button" onClick={onSave}>
              <Download size={16} />
              Save
            </button>
          )}
          {result.mimeType.startsWith('video/') && result.filePath && (
            <button className="link-button" type="button" onClick={() => openMediaFile(result.filePath)}>
              <Play size={14} />
              Open in player
            </button>
          )}
          {onEdit && (
            <button className="link-button" type="button" onClick={onEdit}>
              <Scissors size={14} />
              Edit
            </button>
          )}
          <button className="link-button danger" type="button" onClick={onDelete}>
            <Trash2 size={14} />
            Move to burn
          </button>
        </div>
      </div>
    </article>
  )
}, (previous, next) => previous.result === next.result && Boolean(previous.onEdit) === Boolean(next.onEdit))

function BlackFlameIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      className="burn-icon"
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      focusable="false"
    >
      <path d="M12.6 2.1c.4 3.1-.7 5-2.2 6.8-1.3 1.6-2.8 3.3-2.1 6 .3 1.1 1 2.1 2 2.7-.4-1.8.1-3.2 1.3-4.5.8-.8 1.5-1.7 1.7-3.1 2.5 2 3.6 4.1 3 6.4-.4 1.7-1.8 3-3.8 3.5 4.4-.2 7.4-3.1 7.4-7.2 0-3.1-1.9-5.5-4.2-7.6-.9-.8-1.8-1.6-3.1-3z" />
      <path d="M7.2 10.2c-2.1 1.4-3.1 3.2-3.1 5.2 0 3.1 2.4 5.5 6.1 5.9-2.1-1.2-3.3-3-3.4-5.2-.1-1.9.6-3.4.4-5.9z" />
    </svg>
  )
}

function ModelSelect({
  label,
  value,
  onChange,
  models,
  recentModelIds = [],
}: {
  label: string
  value: string
  onChange: (value: string) => void
  models: ModelRecord[]
  recentModelIds?: string[]
}) {
  const recentSet = new Set(recentModelIds)
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {models.map((model) => (
          <option key={model.id} value={model.id}>
            {modelDisplayName(model)}{recentSet.has(model.id) ? ' (Recently Used)' : ''}
          </option>
        ))}
      </select>
    </label>
  )
}

function PromptArea({
  label = 'Prompt',
  value,
  onChange,
  rows = 6,
}: {
  label?: string
  value: string
  onChange: (value: string) => void
  rows?: number
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <textarea value={value} rows={rows} onChange={(event) => onChange(event.target.value)} />
    </label>
  )
}

function SelectField({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: string[]
}) {
  return (
    <label className="field compact">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </label>
  )
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step,
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  step: number
}) {
  return (
    <label className="field compact">
      <span>{label}</span>
      <input type="number" value={value} min={min} max={max} step={step} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  )
}

function TextField({
  label,
  value,
  onChange,
  type = 'text',
  min,
  max,
  step,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: 'text' | 'number'
  min?: number
  max?: number
  step?: number
}) {
  return (
    <label className="field compact">
      <span>{label}</span>
      <input type={type} value={value} min={min} max={max} step={step} onChange={(event) => onChange(event.target.value)} />
    </label>
  )
}

function TranscribeFilePicker({
  fileName,
  mimeType,
  fileSize,
  onFile,
  onClear,
}: {
  fileName: string
  mimeType: string
  fileSize: number
  onFile: (file: File) => void | Promise<void>
  onClear: () => void
}) {
  const [dragging, setDragging] = useState(false)

  function chooseFile(file: File | undefined) {
    if (!file || !isTranscribableFile(file)) return
    void onFile(file)
  }

  function handleInput(event: ChangeEvent<HTMLInputElement>) {
    chooseFile(event.target.files?.[0])
    event.currentTarget.value = ''
  }

  function handleDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault()
    setDragging(false)
    chooseFile(Array.from(event.dataTransfer.files).find(isTranscribableFile))
  }

  const sizeLabel = formatFileSize(fileSize)

  return (
    <div className="transcribe-picker">
      <label
        className={classNames('transcribe-dropzone', dragging && 'dragging')}
        onDragEnter={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <input type="file" accept={TRANSCRIBE_FILE_ACCEPT} onChange={handleInput} />
        {fileName ? (
          <span className="transcribe-file-card">
            <strong>{fileName}</strong>
            <small>{[sizeLabel, mimeType].filter(Boolean).join(' · ')}</small>
          </span>
        ) : (
          <span className="transcribe-empty">
            <FileText size={24} />
            <strong>Audio / Video File</strong>
            <small>Drop or browse mp3, m4a, wav, webm, flac, ogg, aac, mp4, mpeg</small>
          </span>
        )}
      </label>
      {fileName && (
        <button className="secondary-action" type="button" onClick={onClear}>
          Clear File
        </button>
      )}
    </div>
  )
}

function SourcePicker({
  className,
  label,
  source,
  onFile,
  onSource,
  onFlip,
  onClear,
}: {
  className?: string
  label: string
  source: string
  onFile: (file: File) => void | Promise<void>
  onSource?: (source: string) => void
  onFlip?: () => void | Promise<void>
  onClear?: () => void
}) {
  const [dragging, setDragging] = useState(false)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const dropTargetRef = useRef<HTMLDivElement | null>(null)
  const onSourceRef = useRef(onSource)
  onSourceRef.current = onSource

  // Images dropped through the native window drop (Linux) arrive here as data URLs.
  useEffect(() => {
    const element = dropTargetRef.current
    if (!element) return
    const onNativeDrop = (event: Event) => {
      const dataUrl = String((event as CustomEvent<string>).detail ?? '')
      if (dataUrl.startsWith('data:image/')) onSourceRef.current?.(dataUrl)
    }
    element.addEventListener('venice-image-drop', onNativeDrop)
    return () => element.removeEventListener('venice-image-drop', onNativeDrop)
  }, [])

  function chooseFile(file: File | undefined) {
    if (!file || !isImageFile(file)) return
    void onFile(file)
  }

  function chooseSource(value: string) {
    const trimmed = value.trim()
    if (!trimmed.startsWith('data:image/')) return
    onSource?.(trimmed)
  }

  async function pasteFromClipboard() {
    setContextMenu(null)
    try {
      const items = await navigator.clipboard?.read?.()
      for (const item of items ?? []) {
        const imageType = item.types.find((type) => type.startsWith('image/'))
        if (!imageType) continue
        const blob = await item.getType(imageType)
        chooseFile(new File([blob], `${label.toLowerCase().replace(/\s+/g, '-')}.${imageType.split('/')[1] || 'png'}`, { type: imageType }))
        return
      }
    } catch {
      // The normal paste event still works when direct clipboard reads are blocked.
    }
    // WebKitGTK (Linux) cannot read clipboard images itself: ask the app.
    try {
      const dataUrl = await invoke<string | null>('read_clipboard_image')
      if (dataUrl) chooseSource(dataUrl)
    } catch {
      // Nothing usable on the clipboard.
    }
  }

  function handleInput(event: ChangeEvent<HTMLInputElement>) {
    chooseFile(event.target.files?.[0])
    event.currentTarget.value = ''
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    const file = Array.from(event.dataTransfer.files).find(isImageFile)
    if (file) {
      chooseFile(file)
      return
    }
    const inline = [
      event.dataTransfer.getData('application/x-venice-image'),
      event.dataTransfer.getData('text/uri-list'),
      event.dataTransfer.getData('text/plain'),
    ].find((value) => value.trim().startsWith('data:image/'))
    if (inline) {
      chooseSource(inline)
      return
    }
    const path = droppedImagePaths(event.dataTransfer)[0]
    if (path) {
      invoke<string>('read_dropped_image', { path })
        .then((dataUrl) => chooseSource(dataUrl))
        .catch(() => undefined)
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLDivElement>) {
    const file = clipboardFile(event.clipboardData.items)
    if (file) {
      event.preventDefault()
      chooseFile(file)
      return
    }

    const text = event.clipboardData.getData('text/plain')
    if (text.trim().startsWith('data:image/')) {
      event.preventDefault()
      chooseSource(text)
    }
  }

  function handleContextMenu(event: MouseEvent<HTMLDivElement>) {
    event.preventDefault()
    setContextMenu({ x: event.clientX, y: event.clientY })
  }

  return (
    <div className={classNames('source-picker', className)}>
      <input ref={inputRef} className="source-file-input" type="file" accept="image/*" onChange={handleInput} />
      <div
        ref={dropTargetRef}
        data-image-drop-target={onSource ? '' : undefined}
        role="button"
        tabIndex={0}
        className={classNames('source-input', source && 'loaded', dragging && 'dragging')}
        onDragEnter={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragOver={(event) => {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        onPaste={handlePaste}
        onContextMenu={handleContextMenu}
        onClick={() => setContextMenu(null)}
      >
        {source && <img src={source} alt={label} />}
        <span className={classNames('source-label', source && 'loaded')}>
          {!source && <ImageIcon size={18} />}
          {label}
          {!source && <small>Drag/Drop/Paste</small>}
        </span>
      </div>
      <button className="icon-button compact source-browse" type="button" onClick={() => inputRef.current?.click()} title={`Browse for ${label}`}>
        <FolderOpen size={14} />
      </button>
      {source && onFlip && (
        <button className="icon-button compact source-flip" type="button" onClick={onFlip} title={`Flip ${label} horizontally`}>
          <FlipHorizontal size={14} />
        </button>
      )}
      {source && onClear && (
        <button className="icon-button compact source-clear" type="button" onClick={onClear} title={`Clear ${label}`}>
          <Trash2 size={14} />
        </button>
      )}
      {contextMenu && (
        <div className="source-context-menu" style={{ left: contextMenu.x, top: contextMenu.y }}>
          <button type="button" onClick={pasteFromClipboard}>
            Paste
          </button>
        </div>
      )}
    </div>
  )
}

function MediaSlot({
  className,
  label,
  accept,
  icon: Icon,
  source,
  onFile,
  onClear,
}: {
  className?: string
  label: string
  accept: string
  icon: LucideIcon
  source: string
  onFile: (file: File) => void | Promise<void>
  onClear?: () => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const dropTargetRef = useRef<HTMLDivElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const chooseFileRef = useRef(chooseFile)
  chooseFileRef.current = chooseFile

  // Files dropped through the native window drop (Linux) arrive here already read.
  useEffect(() => {
    const element = dropTargetRef.current
    if (!element) return
    const onNativeDrop = (event: Event) => {
      const file = (event as CustomEvent<File>).detail
      if (file instanceof File) chooseFileRef.current(file)
    }
    element.addEventListener('venice-media-drop', onNativeDrop)
    return () => element.removeEventListener('venice-media-drop', onNativeDrop)
  }, [])

  function chooseFile(file: File) {
    if (fileMatchesAccept(file, accept)) void onFile(file)
  }

  function handleInput(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (file) chooseFile(file)
    event.currentTarget.value = ''
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    const file = Array.from(event.dataTransfer.files).find((candidate) => fileMatchesAccept(candidate, accept))
    if (file) chooseFile(file)
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    const nextTarget = event.relatedTarget
    if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) setDragging(false)
  }

  const fileName = deriveMediaFileName(source)

  return (
    <div className={classNames('source-picker', className)}>
      <input ref={inputRef} className="source-file-input" type="file" accept={accept} onChange={handleInput} />
      <div
        ref={dropTargetRef}
        data-media-drop-target={accept}
        className={classNames('source-input', source && 'loaded', dragging && 'dragging')}
        onClick={() => inputRef.current?.click()}
        onDragEnter={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={handleDragLeave}
        onDragOver={(event) => {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          setDragging(true)
        }}
        onDrop={handleDrop}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            inputRef.current?.click()
          }
        }}
        role="button"
        tabIndex={0}
        title={`Drop or browse for ${label}`}
      >
        <span className={classNames('source-label', source && 'loaded')}>
          <Icon size={18} />
          {label}
          <small>{fileName || 'Drop or browse'}</small>
        </span>
      </div>
      <button className="icon-button compact source-browse" type="button" onClick={() => inputRef.current?.click()} title={`Browse for ${label}`}>
        <FolderOpen size={14} />
      </button>
      {source && onClear && (
        <button className="icon-button compact source-clear" type="button" onClick={onClear} title={`Clear ${label}`}>
          <Trash2 size={14} />
        </button>
      )}
    </div>
  )
}

function deriveMediaFileName(source: string): string {
  const trimmed = source.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('data:')) {
    const mime = trimmed.slice(5).split(';')[0] || 'file'
    return `${mime.split('/')[1] ?? mime} (pasted)`
  }
  try {
    const url = new URL(trimmed)
    return decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? trimmed)
  } catch {
    return trimmed.split(/[\\/]/).pop() ?? trimmed
  }
}

function SubmitButton({
  busy = false,
  disabled = false,
  icon: Icon,
  children,
}: {
  busy?: boolean
  disabled?: boolean
  icon: LucideIcon
  children: ReactNode
}) {
  return (
    <button className="primary-action" type="submit" disabled={disabled}>
      {busy ? <Loader2 className="spin" size={18} /> : <Icon size={18} />}
      {children}
    </button>
  )
}

function QueueSummary({ label, stats, limit, now }: { label: string; stats: JobStats[JobKind]; limit: number; now: number }) {
  const runningLabel = stats.oldestStartedAt !== null ? ` · running ${formatElapsed(now - stats.oldestStartedAt)}` : ''
  return (
    <div className="queue-summary">
      <span>{label}</span>
      <strong>{stats.running}/{limit} running</strong>
      <small>{stats.queued} queued{runningLabel} · {stats.completed} done · {stats.failed} failed{stats.lastMs !== null ? ` · last ${formatElapsed(stats.lastMs)}` : ''}</small>
    </div>
  )
}

function compactOptions(options: string[], limit = 4): string {
  if (options.length <= limit) return options.join(', ')
  return `${options.slice(0, limit).join(', ')} +${options.length - limit}`
}

function videoInputSummary(model: ModelRecord): string {
  const inputs = [
    controlBool(model, 'supportsTextToVideo', false) && 'text',
    controlBool(model, 'supportsSourceImage', false) && 'image',
    controlBool(model, 'supportsSourceVideo', false) && 'video',
  ].filter(Boolean)
  return inputs.length > 0 ? `Input ${inputs.join('/')}` : ''
}

function modelConstraintSummary(model: ModelRecord): string {
  if (model.kind !== 'video') return model.id

  const details = [model.id]
  const durations = rawControlArray(model, 'durationOptions')
  const resolutions = rawControlArray(model, 'resolutionOptions')
  const ratios = rawControlArray(model, 'aspectRatioOptions')
  const promptLimit = numberFromValue(model.controls?.promptCharacterLimit)
  const inputSummary = videoInputSummary(model)

  if (durations.length > 0) details.push(`Seconds ${compactOptions(durations)}`)
  if (resolutions.length > 0) details.push(`Resolution ${compactOptions(resolutions)}`)
  if (ratios.length > 0) details.push(`Aspect ${compactOptions(ratios)}`)
  if (inputSummary) details.push(inputSummary)
  if (controlBool(model, 'supportsAudio', false)) details.push('Audio')
  if (promptLimit !== null) details.push(`Prompt ${promptLimit.toLocaleString()} chars`)

  return details.join(' · ')
}

function HiddenModelTable({
  kind,
  ids,
  catalog,
  onRestore,
}: {
  kind: ModelKind
  ids: string[]
  catalog: ModelRecord[]
  onRestore: (kind: ModelKind, id: string) => void
}) {
  const byId = new Map(catalog.map((model) => [model.id, model]))
  return (
    <div className="model-table">
      {ids.map((id) => {
        const model = byId.get(id)
        return (
          <div className="model-row" key={id}>
            <div>
              <strong>{model ? modelDisplayName(model) : id}</strong>
              <small>{model ? id : `${id} · not in the current Venice catalog`}</small>
            </div>
            <button className="icon-button" type="button" onClick={() => onRestore(kind, id)} title="Restore model">
              <RotateCcw size={16} />
            </button>
          </div>
        )
      })}
    </div>
  )
}

function ModelTable({
  kind,
  models,
  onHide,
}: {
  kind: ModelKind
  models: ModelRecord[]
  onHide: (kind: ModelKind, id: string) => void
}) {
  // Removing a row slides the next one under the pointer: ignore a second click right after,
  // so a double-click cannot remove the neighbouring model too.
  const lastRemoveAt = useRef(0)
  function remove(id: string) {
    const now = performance.now()
    if (now - lastRemoveAt.current < 600) return
    lastRemoveAt.current = now
    onHide(kind, id)
  }
  return (
    <div className="model-table">
      {models.map((model) => (
        <div className="model-row" key={model.id}>
          <div>
            <strong>{modelDisplayName(model)}</strong>
            <small title={modelConstraintSummary(model)}>{modelConstraintSummary(model)}</small>
          </div>
          <button className="icon-button danger" type="button" onClick={() => remove(model.id)} title="Remove model">
            <Trash2 size={16} />
          </button>
        </div>
      ))}
    </div>
  )
}
