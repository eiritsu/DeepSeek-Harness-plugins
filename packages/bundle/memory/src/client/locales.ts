/**
 * Copy dictionaries for the DSH-Memory Settings page.
 * @module @deepseek-ai/dsh-memory/client/locales
 */

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** DSH-Memory Settings page copy. */
    'settings.memory': LocaleKey
  }
}

/** Keys rendered by the Memory page. */
export type LocaleKey =
  | 'nav'
  | 'title'
  | 'subtitle'
  | 'statsRecords'
  | 'statsEpisodes'
  | 'statsPending'
  | 'extractionOn'
  | 'extractionOff'
  | 'extractionOffDisabled'
  | 'extractionOffNoRoute'
  | 'extractionDefaultRoute'
  | 'extractionInherits'
  | 'extractionModelLabel'
  | 'extractionModelAuto'
  | 'extractionModelSaved'
  | 'extractionModelReset'
  | 'availableProvidersLabel'
  | 'availableProvidersEmpty'
  | 'providerModelSummary'
  | 'search'
  | 'searchPlaceholder'
  | 'searchEmpty'
  | 'records'
  | 'recordsEmpty'
  | 'layerFact'
  | 'layerNote'
  | 'layerSchema'
  | 'layerSummary'
  | 'statusSuperseded'
  | 'scopeGlobal'
  | 'scopeWorkspace'
  | 'importance'
  | 'confidenceLabel'
  | 'sourceLabel'
  | 'workspaceLabel'
  | 'updated'
  | 'delete'
  | 'deleted'
  | 'deleteFailed'
  | 'deleteAll'
  | 'deleteAllConfirm'
  | 'cancel'
  | 'refresh'
  | 'loadFailed'
  | 'clearAll'
  | 'cleared'
  | 'extractNow'
  | 'extractPendingNone'
  | 'extractDone'
  | 'extractSkippedNoRoute'
  | 'extractSkippedNoDispatcher'
  | 'extractSkippedDisabled'
  | 'extractSkippedFailed'
  | 'extractSkippedStopped'
  | 'extracting'
  | 'close'
  | 'httpStatus'
  | 'invalidJsonResponse'
  | 'desktopHttpUnavailable'

/** English copy. */
export const en: Record<LocaleKey, string> = {
  nav: 'Memory',
  title: 'Long-term memory',
  subtitle: 'Facts this deployment remembers across sessions. Captured turns are distilled by the configured model route.',
  statsRecords: 'Records',
  statsEpisodes: 'Captured turns',
  statsPending: 'Awaiting extraction',
  extractionOn: 'Extraction runs on {provider} / {model}',
  extractionOff: 'Extraction is idle: this Host has no model dispatcher',
  extractionOffDisabled: 'Extraction is switched off in the plugin configuration',
  extractionOffNoRoute: 'Extraction is idle: no model route is available',
  extractionDefaultRoute: 'Extraction uses DSH default {provider} / {model} (or the active session route)',
  extractionInherits: 'Extraction follows the model route of the session that produced each turn',
  extractionModelLabel: 'Extraction model',
  extractionModelAuto: 'Automatic (follow session / DSH default)',
  extractionModelSaved: 'Extraction model set to {provider} / {model}.',
  extractionModelReset: 'Extraction model reset to automatic.',
  availableProvidersLabel: 'Active DSH model providers:',
  availableProvidersEmpty: 'No active DSH model providers detected.',
  providerModelSummary: '{name} ({count})',
  search: 'Search memory',
  searchPlaceholder: 'Search stored memories',
  searchEmpty: 'No memory matches this query.',
  records: 'Newest memories',
  recordsEmpty: 'No memories yet. They appear after a conversation has been distilled.',
  layerFact: 'Fact',
  layerNote: 'Note',
  layerSchema: 'Pattern',
  layerSummary: 'Summary',
  statusSuperseded: 'Superseded',
  scopeGlobal: 'All workspaces',
  scopeWorkspace: 'This workspace',
  importance: 'Importance',
  confidenceLabel: 'Confidence',
  sourceLabel: 'Source',
  workspaceLabel: 'Workspace',
  updated: 'Updated',
  delete: 'Forget',
  deleted: 'Memory deleted.',
  deleteFailed: 'The memory could not be deleted.',
  deleteAll: 'Forget every memory',
  deleteAllConfirm: 'Forget every stored memory across all workspaces and global scope? This cannot be undone.',
  cancel: 'Cancel',
  refresh: 'Refresh',
  loadFailed: 'Memory state could not be loaded.',
  clearAll: 'Forget all',
  cleared: '{count} memory record(s) forgotten.',
  extractNow: 'Distill now',
  extractPendingNone: 'No turns are waiting to be distilled. Only turns completed after this plugin loaded are captured.',
  extractDone: 'Distilled {processed} turn(s) and wrote {written} memory record(s).',
  extractSkippedNoRoute: 'Nothing was distilled: no model route is available for this session.',
  extractSkippedNoDispatcher: 'Nothing was distilled: this Host has no model dispatcher.',
  extractSkippedDisabled: 'Nothing was distilled: extraction is switched off in the plugin configuration.',
  extractSkippedFailed: 'Extraction failed: {detail}',
  extractSkippedStopped: 'Nothing was distilled: the plugin is shutting down.',
  extracting: 'Distilling…',
  close: 'Close',
  httpStatus: 'The Host answered with status {status}.',
  invalidJsonResponse: 'Host returned an unexpected non-JSON response.',
  desktopHttpUnavailable: 'Memory HTTP routes are unavailable in Desktop file:// mode.',
}

/** Simplified Chinese copy. */
export const zh: Record<LocaleKey, string> = {
  nav: '记忆',
  title: '长期记忆',
  subtitle: '本次部署跨会话记住的事实。捕获的对话轮次由配置的模型路由提炼。',
  statsRecords: '记忆条数',
  statsEpisodes: '已捕获轮次',
  statsPending: '待提炼',
  extractionOn: '提炼使用 {provider} / {model}',
  extractionOff: '提炼未启用：当前 Host 没有模型调度器',
  extractionOffDisabled: '提炼已在插件配置中关闭',
  extractionOffNoRoute: '提炼未启用：没有可用的模型路由',
  extractionDefaultRoute: '提炼使用 DSH 默认渠道 {provider} / {model}（或当前会话所用路由）',
  extractionInherits: '提炼会继承产生该轮次的会话所用模型路由',
  extractionModelLabel: '提炼模型',
  extractionModelAuto: '自动（跟随当前会话 / DSH 默认渠道）',
  extractionModelSaved: '已将提炼模型设为 {provider} / {model}。',
  extractionModelReset: '已切换为自动选择提炼模型。',
  availableProvidersLabel: '已就绪的 DSH 模型渠道：',
  availableProvidersEmpty: '未检测到可用的 DSH 模型渠道。',
  providerModelSummary: '{name}（{count} 个模型）',
  search: '搜索记忆',
  searchPlaceholder: '搜索已存储的记忆',
  searchEmpty: '没有匹配这条查询的记忆。',
  records: '最新记忆',
  recordsEmpty: '还没有记忆。对话被提炼后才会出现在这里。',
  layerFact: '事实',
  layerNote: '笔记',
  layerSchema: '模式',
  layerSummary: '摘要',
  statusSuperseded: '已替代',
  scopeGlobal: '全部工作区',
  scopeWorkspace: '当前工作区',
  importance: '重要度',
  confidenceLabel: '置信度',
  sourceLabel: '来源',
  workspaceLabel: '工作区',
  updated: '更新时间',
  delete: '忘记',
  deleted: '记忆已删除。',
  deleteFailed: '删除这条记忆失败。',
  deleteAll: '清空全部记忆',
  deleteAllConfirm: '要清空所有工作区及全局范围的记忆吗？此操作无法撤销。',
  cancel: '取消',
  refresh: '刷新',
  loadFailed: '读取记忆状态失败。',
  clearAll: '全部忘记',
  cleared: '已忘记 {count} 条记忆。',
  extractNow: '立即提炼',
  extractPendingNone: '没有待提炼的轮次：只有本插件加载后完成的对话轮次会被捕获。',
  extractDone: '已提炼 {processed} 个轮次，写入 {written} 条记忆。',
  extractSkippedNoRoute: '未提炼：当前会话没有可解析的模型路由。',
  extractSkippedNoDispatcher: '未提炼：当前 Host 没有模型调度器。',
  extractSkippedDisabled: '未提炼：插件配置中已关闭提炼。',
  extractSkippedFailed: '提炼失败：{detail}',
  extractSkippedStopped: '未提炼：插件正在卸载。',
  extracting: '提炼中…',
  close: '关闭',
  httpStatus: 'Host 返回了状态码 {status}。',
  invalidJsonResponse: 'Host 返回了非 JSON 响应。',
  desktopHttpUnavailable: '桌面端 file:// 模式下无法直接访问记忆 HTTP 管理接口。',
}
