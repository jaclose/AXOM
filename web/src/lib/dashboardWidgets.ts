import type {
  DashboardLayoutPreferences,
  DashboardLayoutPresetId,
  DashboardWidgetId,
  DashboardWidgetPreferences,
  DashboardWidgetSize,
} from "./types";

export interface DashboardWidgetFieldDefinition {
  id: string;
  label: string;
  defaultEnabled: boolean;
}

/** A behaviour the widget can switch on, kept in its `preferences` bag. */
export interface DashboardWidgetOptionDefinition {
  id: string;
  label: string;
  description?: string;
  defaultOn: boolean;
}

export interface DashboardWidgetCatalogItem {
  id: DashboardWidgetId;
  label: string;
  description: string;
  defaultSize: DashboardWidgetSize;
  supportedSizes: readonly DashboardWidgetSize[];
  fields: readonly DashboardWidgetFieldDefinition[];
  options?: readonly DashboardWidgetOptionDefinition[];
  /** Retained for backup compatibility but never offered as a current widget. */
  storageOnly?: boolean;
}

export interface DashboardLayoutPreset {
  id: DashboardLayoutPresetId;
  label: string;
  description: string;
  order: readonly DashboardWidgetId[];
  hiddenWidgetIds: readonly DashboardWidgetId[];
  sizes: Readonly<Partial<Record<DashboardWidgetId, DashboardWidgetSize>>>;
}

const ALL_SIZES = ["small", "large"] as const;

function fields(...values: Array<string | readonly [string, string]>): DashboardWidgetFieldDefinition[] {
  return values.map((value) => {
    const [id, label] = typeof value === "string" ? [value, titleFromId(value)] : value;
    return { id, label, defaultEnabled: true };
  });
}

/**
 * Pure metadata for every widget ID AXOM has persisted or currently plans to
 * render. Keeping the storage-only adapter here makes old backups safe without
 * returning removed UI to the dashboard.
 */
export const DASHBOARD_WIDGET_CATALOG: readonly DashboardWidgetCatalogItem[] = [
  { id: "welcome", label: "Welcome", description: "Date, welcome state, and daily quote.", defaultSize: "large", supportedSizes: ALL_SIZES, fields: fields("date", "state", "quote") },
  { id: "commandBrief", label: "Up next", description: "One suggested next step from your real work, with a smaller option.", defaultSize: "large", supportedSizes: ALL_SIZES, fields: fields("currentState", "nextAction", "why", "effort", "success", "alternate") },
  { id: "questionBank", label: "Question Bank", description: "Trusted review work, first-try accuracy, coverage and the next block.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("due", ["accuracy", "First-try accuracy"], "needsReview", ["recent", "Answered this week"], ["coverage", "Coverage"], ["nextBlock", "Next block"]) },
  { id: "courseTracker", label: "Course Tracker", description: "Progress, weak areas, and untouched items.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("progress", "untouched", "weak", "suggestion") },
  { id: "tasks", label: "Tasks", description: "Due, overdue, and completed work.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("due", "overdue", "completed") },
  { id: "readiness", label: "Energy & capacity", description: "How much today can hold, from your own energy checks and recent load.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields(["score", "Capacity"], ["energy", "One-tap energy check"], ["contributors", "Reasons"]) },
  { id: "activity", label: "Activity", description: "Today, recent work, and activity distribution.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("today", "weekly", "recent", "distribution") },
  { id: "journal", label: "Journal", description: "Latest reflection and unfinished loops.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("latest", "energy", "unfinished") },
  { id: "streak", label: "Consistency", description: "Current and best eligible-day streaks.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("current", "best", "eligibleDays") },
  { id: "dailyWord", label: "Daily Word", description: "Local puzzle state, streak, and next puzzle.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("board", "streak", "countdown", "distribution") },
  {
    id: "winDay", label: "Daily Check-In", description: "Set direction and close the daily loop.", defaultSize: "large", supportedSizes: ALL_SIZES, fields: fields("intention", "winConditions", "closeout"),
    options: [{ id: "writing", label: "A short note after an energy check", description: "A question that fits how you feel, kept with the check.", defaultOn: false }],
  },
  { id: "todayScore", label: "Today's targets", description: "Scheduled target progress and provenance.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("progress", "targets", "sources") },
  { id: "examCountdown", label: "Exam countdown", description: "Exam date, phase, and daily question target.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("days", "phase", "questionTarget") },
  { id: "pomodoro", label: "Focus timer", description: "Current focus session and timer controls.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("timer", "intention", "sessions") },
  { id: "soundscapes", label: "Soundscape", description: "Play, pause, and switch your study sound next to the timer.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields(["quickPicks", "Quick picks"], ["followTimer", "Follow my Pomodoro"]) },
  { id: "weekly", label: "Weekly overview", description: "Seven-day effort and active-day rhythm.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("minutes", "activeDays", "trend") },
  { id: "suggested", label: "Suggested moves", description: "Merged into Up next; retained for old layouts.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("actions", "reasons", "effort"), storageOnly: true },
  { id: "schedule", label: "Schedule", description: "Legacy calendar widget retained for old layouts.", defaultSize: "large", supportedSizes: ALL_SIZES, fields: fields("calendar", "tasks", "activity"), storageOnly: true },
  { id: "termMap", label: "Term map", description: "Merged into Course Tracker; retained for old layouts.", defaultSize: "large", supportedSizes: ALL_SIZES, fields: fields("terms", "courses", "progress"), storageOnly: true },
  { id: "localData", label: "Local data", description: "Workspace and backup health.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("status", "backup", "storage") },
  { id: "latestStandup", label: "Latest standup", description: "Merged into Journal; retained for old layouts.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("date", "summary", "energy"), storageOnly: true },
  { id: "productivityTrend", label: "Productivity trend", description: "Merged into Activity; retained for old layouts.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("trend", "contributors", "comparison"), storageOnly: true },
  { id: "premedHours", label: "Pre-Med hours", description: "Clinical, service, and research hours.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("clinical", "service", "research") },
  { id: "resourceFocus", label: "Resource focus", description: "Legacy resource widget retained for old layouts.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("pinned", "recent", "status"), storageOnly: true },
  { id: "boardBlueprint", label: "Blueprint pulse", description: "Merged into Course Tracker; retained for old layouts.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: fields("lane", "progress", "priority"), storageOnly: true },
  { id: "aiActions", label: "Legacy AI actions", description: "Removed widget metadata retained for old backups.", defaultSize: "small", supportedSizes: ALL_SIZES, fields: [], storageOnly: true },
] as const;

export const DASHBOARD_WIDGET_CATALOG_IDS = DASHBOARD_WIDGET_CATALOG.map((item) => item.id);
export const CURRENT_DASHBOARD_WIDGET_IDS = DASHBOARD_WIDGET_CATALOG
  .filter((item) => !item.storageOnly)
  .map((item) => item.id);

const CATALOG_BY_ID = new Map<string, DashboardWidgetCatalogItem>(
  DASHBOARD_WIDGET_CATALOG.map((item) => [item.id, item]),
);

/**
 * JD (Ideas 1): check-in first, then the timer with soundscapes beside it,
 * then the rest by how often a student reaches for them. Welcome and Up next
 * render above the grid, so their slots here only matter to the editor.
 */
const FOCUSED_ORDER: DashboardWidgetId[] = [
  "welcome", "commandBrief", "winDay", "pomodoro", "soundscapes", "todayScore", "questionBank",
  "courseTracker", "weekly", "dailyWord", "tasks", "journal", "examCountdown", "readiness",
  "activity", "streak", "localData", "premedHours",
];

/** Bump when default orders gain widgets; upgradeDashboardLayout carries saved layouts forward. */
export const DASHBOARD_DEFAULTS_REVISION = 3;

const STUDY_HEAVY_VISIBLE = new Set<DashboardWidgetId>([
  "welcome", "commandBrief", "todayScore", "tasks", "courseTracker", "questionBank",
  "pomodoro", "soundscapes", "weekly", "examCountdown", "activity", "streak",
]);

const WELLBEING_VISIBLE = new Set<DashboardWidgetId>([
  "welcome", "commandBrief", "winDay", "todayScore", "readiness", "activity", "journal",
  "streak", "pomodoro", "soundscapes", "weekly", "dailyWord",
]);

function hiddenExcept(visible: ReadonlySet<DashboardWidgetId>): DashboardWidgetId[] {
  return CURRENT_DASHBOARD_WIDGET_IDS.filter((id) => !visible.has(id));
}

export const DASHBOARD_LAYOUT_PRESETS: readonly DashboardLayoutPreset[] = [
  {
    id: "focused",
    label: "Focused",
    description: "Direction, focus timer and sound, targets, and core study work.",
    order: FOCUSED_ORDER,
    hiddenWidgetIds: hiddenExcept(new Set(["welcome", "commandBrief", "winDay", "pomodoro", "soundscapes", "todayScore", "questionBank", "courseTracker", "weekly"])),
    sizes: { welcome: "large", commandBrief: "large", winDay: "large", pomodoro: "small", soundscapes: "small", todayScore: "small", questionBank: "small", courseTracker: "small", weekly: "small" },
  },
  {
    id: "study-heavy",
    label: "Study-heavy",
    description: "More course, question, task, and trend detail.",
    order: FOCUSED_ORDER,
    hiddenWidgetIds: hiddenExcept(STUDY_HEAVY_VISIBLE),
    sizes: { welcome: "small", commandBrief: "large", courseTracker: "large", questionBank: "large", tasks: "small", pomodoro: "small", soundscapes: "small" },
  },
  {
    id: "wellbeing-balanced",
    label: "Wellbeing-balanced",
    description: "Daily direction, readiness, reflection, and sustainable rhythm.",
    order: FOCUSED_ORDER,
    hiddenWidgetIds: hiddenExcept(WELLBEING_VISIBLE),
    sizes: { welcome: "large", commandBrief: "large", winDay: "large", readiness: "small", activity: "small", journal: "large", weekly: "small", pomodoro: "small", soundscapes: "small" },
  },
  {
    id: "custom",
    label: "Custom",
    description: "Keep the user's own order, visibility, sizes, and fields.",
    order: [],
    hiddenWidgetIds: [],
    sizes: {},
  },
] as const;

const PRESET_BY_ID = new Map(DASHBOARD_LAYOUT_PRESETS.map((preset) => [preset.id, preset]));

export function dashboardWidgetCatalogItem(id: string): DashboardWidgetCatalogItem & { unavailable?: boolean } {
  const known = CATALOG_BY_ID.get(id);
  if (known) return known;
  return {
    id: id as DashboardWidgetId,
    label: titleFromId(id || "Unknown widget"),
    description: "This widget was saved by another AXOM version.",
    defaultSize: "small",
    supportedSizes: ALL_SIZES,
    fields: [],
    unavailable: true,
  };
}

export function defaultDashboardWidgetPreferences(id: string): DashboardWidgetPreferences {
  const item = dashboardWidgetCatalogItem(id);
  return {
    size: item.defaultSize,
    enabledFields: item.fields.filter((field) => field.defaultEnabled).map((field) => field.id),
    preferences: {},
  };
}

/** Each option's saved value, or its default when never saved. */
export function dashboardWidgetOptions(id: string, preferences?: DashboardWidgetPreferences): Record<string, boolean> {
  const saved = preferences?.preferences ?? {};
  return Object.fromEntries((dashboardWidgetCatalogItem(id).options ?? []).map((option) => (
    [option.id, typeof saved[option.id] === "boolean" ? saved[option.id] as boolean : option.defaultOn]
  )));
}

export function adaptLegacyDashboardLayout(options: {
  order?: unknown;
  hiddenWidgetIds?: unknown;
  preset?: DashboardLayoutPresetId;
  updatedAt?: string;
} = {}): DashboardLayoutPreferences {
  const order = normalizeIdList(options.order, CURRENT_DASHBOARD_WIDGET_IDS);
  const hiddenWidgetIds = normalizeIdList(options.hiddenWidgetIds, []);
  return normalizeDashboardLayoutPreferences({
    version: 1,
    preset: options.preset ?? "custom",
    order,
    hiddenWidgetIds,
    widgets: Object.fromEntries(order.map((id) => [id, defaultDashboardWidgetPreferences(id)])),
    updatedAt: options.updatedAt,
  })!;
}

export function normalizeDashboardLayoutPreferences(
  value: unknown,
  fallback?: { order?: unknown; hiddenWidgetIds?: unknown },
): DashboardLayoutPreferences | undefined {
  if (!isRecord(value)) return undefined;
  const preserved = sanitizeRecord(value);
  const preset = isDashboardLayoutPreset(value.preset) ? value.preset : "custom";
  const order = normalizeIdList(value.order, normalizeIdList(fallback?.order, CURRENT_DASHBOARD_WIDGET_IDS));
  const hiddenWidgetIds = normalizeIdList(value.hiddenWidgetIds, normalizeIdList(fallback?.hiddenWidgetIds, []));
  const rawWidgets = isRecord(value.widgets) ? value.widgets : {};
  const widgetIds = normalizeIdList([...order, ...Object.keys(rawWidgets)], CURRENT_DASHBOARD_WIDGET_IDS);
  const widgets: Record<string, DashboardWidgetPreferences> = {};
  for (const id of widgetIds) widgets[id] = normalizeWidgetPreferences(id, rawWidgets[id]);
  return {
    ...preserved,
    version: 1,
    preset,
    order,
    hiddenWidgetIds,
    widgets,
    dismissedExtraLargeRecommendation: typeof value.dismissedExtraLargeRecommendation === "boolean"
      ? value.dismissedExtraLargeRecommendation
      : undefined,
    updatedAt: validTimestamp(value.updatedAt),
  };
}

/** Current-profile values win conflicts; imported-only IDs and future fields fill gaps. */
export function mergeDashboardLayoutPreferences(
  currentValue: unknown,
  importedValue: unknown,
): DashboardLayoutPreferences | undefined {
  const current = normalizeDashboardLayoutPreferences(currentValue);
  const imported = normalizeDashboardLayoutPreferences(importedValue);
  if (!current) return imported;
  if (!imported) return current;

  const currentIds = new Set([...current.order, ...Object.keys(current.widgets)]);
  const order = normalizeIdList([...current.order, ...imported.order], CURRENT_DASHBOARD_WIDGET_IDS);
  const hiddenWidgetIds = normalizeIdList([
    ...current.hiddenWidgetIds,
    ...imported.hiddenWidgetIds.filter((id) => !currentIds.has(id)),
  ], []);
  const widgetIds = [...new Set([...Object.keys(imported.widgets), ...Object.keys(current.widgets)])].sort();
  const widgets: Record<string, DashboardWidgetPreferences> = {};
  for (const id of widgetIds) {
    const importedWidget = imported.widgets[id];
    const currentWidget = current.widgets[id];
    widgets[id] = normalizeWidgetPreferences(id, {
      ...importedWidget,
      ...currentWidget,
      preferences: {
        ...(importedWidget?.preferences ?? {}),
        ...(currentWidget?.preferences ?? {}),
      },
    });
  }
  return normalizeDashboardLayoutPreferences({
    ...imported,
    ...current,
    order,
    hiddenWidgetIds,
    widgets,
    dismissedExtraLargeRecommendation: current.dismissedExtraLargeRecommendation
      ?? imported.dismissedExtraLargeRecommendation,
  });
}

export function applyDashboardLayoutPreset(
  value: unknown,
  presetId: DashboardLayoutPresetId,
  updatedAt = new Date().toISOString(),
): DashboardLayoutPreferences {
  const current = normalizeDashboardLayoutPreferences(value) ?? adaptLegacyDashboardLayout();
  if (presetId === "custom") return { ...current, preset: "custom", updatedAt };
  const preset = PRESET_BY_ID.get(presetId)!;
  const widgets = { ...current.widgets };
  for (const id of preset.order) {
    widgets[id] = normalizeWidgetPreferences(id, {
      ...(widgets[id] ?? defaultDashboardWidgetPreferences(id)),
      size: preset.sizes[id] ?? dashboardWidgetCatalogItem(id).defaultSize,
    });
  }
  return normalizeDashboardLayoutPreferences({
    ...current,
    preset: presetId,
    order: preset.order,
    hiddenWidgetIds: preset.hiddenWidgetIds,
    widgets,
    defaultsRevision: DASHBOARD_DEFAULTS_REVISION,
    updatedAt,
  })!;
}

/**
 * Carries a saved layout forward to the current defaults without undoing the
 * learner's own choices. Any edit turns a layout "custom", so a named preset
 * here means an untouched one: it takes the preset's new order. A custom
 * layout only gains the new widget, placed where the defaults put it and
 * shown only if its neighbour (the timer) is showing.
 */
export function upgradeDashboardLayout(layout: DashboardLayoutPreferences): DashboardLayoutPreferences {
  const from = layout.defaultsRevision ?? 1;
  if (from >= DASHBOARD_DEFAULTS_REVISION) return layout;
  let next = from < 2 ? withSoundscapes(layout) : layout;
  if (from < 3) next = withQuestionBankReportFields(next);
  return { ...next, defaultsRevision: DASHBOARD_DEFAULTS_REVISION };
}

/** Revision 2: the soundscape widget joins the layout beside the timer. */
function withSoundscapes(layout: DashboardLayoutPreferences): DashboardLayoutPreferences {
  const hidden = new Set(layout.hiddenWidgetIds);
  const widgets = { ...layout.widgets };
  let order = [...layout.order];
  const preset = layout.preset === "custom" ? undefined : PRESET_BY_ID.get(layout.preset);
  if (preset) {
    order = [...preset.order, ...order.filter((id) => !preset.order.includes(id as DashboardWidgetId))];
    if (preset.hiddenWidgetIds.includes("soundscapes")) hidden.add("soundscapes");
    else hidden.delete("soundscapes");
    widgets.soundscapes ??= normalizeWidgetPreferences("soundscapes", { size: preset.sizes.soundscapes });
  } else if (!order.includes("soundscapes")) {
    const timer = order.indexOf("pomodoro");
    order.splice(timer < 0 ? order.length : timer + 1, 0, "soundscapes");
    if (timer < 0 || hidden.has("pomodoro")) hidden.add("soundscapes");
    widgets.soundscapes ??= defaultDashboardWidgetPreferences("soundscapes");
  }
  return { ...layout, order, hiddenWidgetIds: [...hidden], widgets };
}

/**
 * Revision 3: the Question Bank widget gains coverage and the next block. A
 * saved field list never offered them, so they are added to it; any field
 * the learner switched off stays off.
 */
export const QUESTION_BANK_REPORT_FIELDS = ["coverage", "nextBlock"] as const;
function withQuestionBankReportFields(layout: DashboardLayoutPreferences): DashboardLayoutPreferences {
  const saved = layout.widgets.questionBank;
  if (!saved || !Array.isArray(saved.enabledFields)) return layout;
  const enabledFields = [...new Set([...saved.enabledFields, ...QUESTION_BANK_REPORT_FIELDS])];
  return { ...layout, widgets: { ...layout.widgets, questionBank: { ...saved, enabledFields } } };
}

function normalizeWidgetPreferences(id: string, value: unknown): DashboardWidgetPreferences {
  const record = isRecord(value) ? value : {};
  const preserved = sanitizeRecord(record);
  const item = dashboardWidgetCatalogItem(id);
  const savedSize = normalizeDashboardWidgetSize(record.size);
  const size = savedSize && item.supportedSizes.includes(savedSize)
    ? savedSize
    : item.defaultSize;
  const enabledFields = Array.isArray(record.enabledFields)
    ? normalizeStringList(record.enabledFields, 100)
    : item.fields.filter((field) => field.defaultEnabled).map((field) => field.id);
  return {
    ...preserved,
    size,
    enabledFields,
    preferences: isRecord(record.preferences) ? sanitizeRecord(record.preferences) : {},
  };
}

function normalizeIdList(value: unknown, fallback: readonly string[]): string[] {
  const source = Array.isArray(value) ? value : fallback;
  return normalizeStringList(source, 100);
}

function normalizeStringList(value: readonly unknown[], limit: number): string[] {
  return [...new Set(value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().slice(0, 120))
    .filter(Boolean))].slice(0, limit);
}

function sanitizeRecord(value: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, 200)) {
    const sanitized = sanitizeJson(item, 0);
    if (sanitized !== undefined) output[key.slice(0, 120)] = sanitized;
  }
  return output;
}

function sanitizeJson(value: unknown, depth: number): unknown {
  if (depth > 6) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => sanitizeJson(item, depth + 1)).filter((item) => item !== undefined);
  if (isRecord(value)) {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value).slice(0, 200)) {
      const sanitized = sanitizeJson(item, depth + 1);
      if (sanitized !== undefined) output[key.slice(0, 120)] = sanitized;
    }
    return output;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeDashboardWidgetSize(value: unknown): DashboardWidgetSize | undefined {
  if (value === "small" || value === "medium") return "small";
  if (value === "large" || value === "extra-large") return "large";
  return undefined;
}

function isDashboardLayoutPreset(value: unknown): value is DashboardLayoutPresetId {
  return value === "focused" || value === "study-heavy" || value === "wellbeing-balanced" || value === "custom";
}

function validTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) return undefined;
  return new Date(value).toISOString();
}

function titleFromId(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .replace(/^./, (letter) => letter.toUpperCase());
}
