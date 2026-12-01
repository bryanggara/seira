import { SlidersHorizontal, Wrench, Github, Lightbulb, UserPlus, UserMinus, Mail, Activity, AppWindow, Eye, Globe, HardDrive, ListChecks, Inbox, Moon, Smile, Type, MapPin, Power, RefreshCw, Archive, ArrowRightLeft, AtSign, Bell, Bot, Bug, Building2, CircleCheck, Copy, EyeOff, FolderLock, Gauge, History, ImagePlus, KeyRound, Layers, Megaphone, MessagesSquare, Mic, Monitor, Package, Pencil, Phone, Plug, Send, Server, Shuffle, Sparkles, SquareKanban, Star, Tag, Timer, Users, Wand2, Workflow, type LucideIcon } from "lucide-react";
import type { LocaleKey } from "@/locales";
import { RELEASES_URL } from "@/lib/app-links";

export type ReleaseNoteItem = { id: string; icon: LucideIcon };
export type ReleaseNote = { version: string; items: readonly ReleaseNoteItem[] };
export type VersionRecord = { first: string; last: string; before: string | null };
export type ReleaseNotesView = { version: string; from: string | null; items: ReleaseNoteItem[] };

/** Newest first. A version with no entry here shows no popup. */
export const RELEASE_NOTES: readonly ReleaseNote[] = [
  { version: "0.1.197", items: [
    { id: "capacity", icon: Gauge },
    { id: "themeGallery", icon: Sparkles },
    { id: "aiThemes", icon: Wand2 },
    { id: "freeAiFirst", icon: Star },
    { id: "serverSelfUpdate", icon: RefreshCw },
  ] },
  { version: "0.1.196", items: [
    { id: "storeTools", icon: Wrench },
    { id: "inviteAnywhere", icon: UserPlus },
    { id: "boardTodos", icon: ListChecks },
    { id: "botSettings", icon: SlidersHorizontal },
    { id: "moveHideTarget", icon: ArrowRightLeft },
  ] },
  { version: "0.1.195", items: [
    { id: "githubNative", icon: Github },
    { id: "aiPoolEasy", icon: Layers },
    { id: "aiPoolBot", icon: Wand2 },
    { id: "renameDevices", icon: Pencil },
    { id: "taskSuggestions", icon: Lightbulb },
  ] },
  { version: "0.1.194", items: [
    { id: "inviteChosen", icon: UserPlus },
    { id: "peopleLimit", icon: KeyRound },
    { id: "emailCodes", icon: Mail },
    { id: "removedStaysOut", icon: UserMinus },
  ] },
  { version: "0.1.193", items: [
    { id: "browserSignIn", icon: Globe },
    { id: "backupSizes", icon: HardDrive },
    { id: "restoreChecklist", icon: ListChecks },
    { id: "placeCard", icon: MapPin },
  ] },
  { version: "0.1.192", items: [
    { id: "appIcon", icon: Smile },
    { id: "textSize", icon: Type },
    { id: "sleepWhenIdle", icon: Moon },
    { id: "glanceWayland", icon: Eye },
    { id: "backupCheck", icon: HardDrive },
  ] },
  { version: "0.1.191", items: [
    { id: "glance", icon: Eye },
    { id: "powerButton", icon: Power },
    { id: "uiMap", icon: MapPin },
    { id: "hermesExport", icon: ArrowRightLeft },
    { id: "backupParts", icon: Archive },
  ] },
  { version: "0.1.190", items: [
    { id: "inboxFirst", icon: Inbox },
    { id: "providerInUse", icon: EyeOff },
  ] },
  { version: "0.1.189", items: [
    { id: "windowRecovers", icon: AppWindow },
    { id: "updateCheckHonest", icon: RefreshCw },
    { id: "serverSetupGuide", icon: Server },
  ] },
  { version: "0.1.188", items: [
    { id: "boatGone", icon: Server },
    { id: "memoryForBots", icon: Gauge },
  ] },
  { version: "0.1.187", items: [
    { id: "callView", icon: Phone },
    { id: "chosenFolders", icon: FolderLock },
    { id: "providerMenu", icon: EyeOff },
    { id: "fullChat", icon: History },
    { id: "departmentAccess", icon: Building2 },
    { id: "pictures", icon: ImagePlus },
  ] },
  { version: "0.1.186", items: [
    { id: "installOwnServer", icon: Server },
    { id: "codexImages", icon: ImagePlus },
    { id: "aiSettings", icon: KeyRound },
    { id: "boardDone", icon: CircleCheck },
    { id: "appsFeatured", icon: Star },
    { id: "serverRename", icon: Pencil },
  ] },
  { version: "0.1.185", items: [
    { id: "teamSuggestion", icon: Users },
    { id: "usageRing", icon: Gauge },
    { id: "appsConnected", icon: Plug },
    { id: "phonePush", icon: Bell },
    { id: "socialRepliz", icon: Megaphone },
    { id: "linuxDesktop", icon: Monitor },
  ] },
  { version: "0.1.184", items: [
    { id: "aiImport", icon: ArrowRightLeft },
    { id: "board", icon: SquareKanban },
    { id: "botWorkflows", icon: Bot },
    { id: "turnActivity", icon: Activity },
    { id: "appsInChat", icon: AtSign },
    { id: "sendSetting", icon: Send },
  ] },
  { version: "0.1.183", items: [
    { id: "workflows", icon: Workflow },
    { id: "drawFromReply", icon: Wand2 },
    { id: "copyCode", icon: Copy },
    { id: "personLook", icon: Shuffle },
  ] },
  { version: "0.1.182", items: [
    { id: "seiraName", icon: Tag },
  ] },
  { version: "0.1.181", items: [
    { id: "aiPool", icon: Layers },
    { id: "connectOneClick", icon: Plug },
    { id: "backupName", icon: Archive },
    { id: "claudeAccounts", icon: Users },
    { id: "whatsNew", icon: Sparkles },
    { id: "flatpakEngine", icon: Package },
  ] },
  { version: "0.1.180", items: [
    { id: "bugReport", icon: Bug },
    { id: "longChats", icon: MessagesSquare },
    { id: "fasterStart", icon: Timer },
    { id: "liveYes", icon: Mic },
  ] },
];

export const MAX_RELEASE_NOTE_ITEMS = 6;
export const VERSIONS_KEY = "seira.versions";

export const releaseNoteKeys = (id: string) =>
  ({ title: `releaseNotes.items.${id}.title`, body: `releaseNotes.items.${id}.body` }) as { title: LocaleKey; body: LocaleKey };

export const releaseNotesHint = (version: string) => `release-notes:${version}`;
export const releaseNotesUrl = (version: string) => `${RELEASES_URL}/tag/v${version}`;

const numeric = (version: string): number[] | null => {
  const parts = version.trim().replace(/^v/, "").split(".");
  return parts.every(part => /^\d+$/.test(part)) ? parts.map(Number) : null;
};

/** Negative when `a` is older than `b`, positive when newer; null when either is not a numeric version such as "0.1.180". */
export function compareVersions(a: string, b: string): number | null {
  const left = numeric(a), right = numeric(b);
  if (!left || !right) return null;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

const isRecord = (value: unknown): value is VersionRecord => {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return typeof item.first === "string" && typeof item.last === "string" && (item.before === null || typeof item.before === "string");
};

function readRecord(): VersionRecord | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(VERSIONS_KEY) ?? "null");
    return isRecord(parsed) ? parsed : null;
  } catch { return null; }
}

function writeRecord(record: VersionRecord): void {
  try { localStorage.setItem(VERSIONS_KEY, JSON.stringify(record)); } catch {}
}

/** Keeps the versions this profile ran: `first` is "" for a profile that ran an unknown earlier version, `before` the version
 * run before `last`. Returns the record now stored; a second call with the same version changes nothing. */
export function noteVersion(current: string, usedBeforeNow: boolean): VersionRecord {
  const stored = readRecord();
  if (!stored) {
    const fresh = { first: usedBeforeNow ? "" : current, last: current, before: null };
    writeRecord(fresh);
    return fresh;
  }
  if (stored.last === current) return stored;
  const next = { ...stored, before: stored.last, last: current };
  writeRecord(next);
  return next;
}

export function releaseNotesView(record: VersionRecord, current: string, notes: readonly ReleaseNote[] = RELEASE_NOTES): ReleaseNotesView | null {
  const entry = notes.find(note => note.version === current);
  if (!entry || record.first === current) return null;
  const from = record.before !== null && (compareVersions(record.before, current) ?? 0) < 0 ? record.before : null;
  const merged = from === null ? [entry] : notes
    .filter(note => (compareVersions(note.version, from) ?? 0) > 0 && (compareVersions(note.version, current) ?? 1) <= 0)
    .sort((a, b) => (compareVersions(b.version, a.version) ?? 0));
  return { version: current, from, items: merged.flatMap(note => note.items).slice(0, MAX_RELEASE_NOTE_ITEMS) };
}

export type WhatsNewMenuAction = { kind: "popup"; view: ReleaseNotesView } | { kind: "link"; url: string };

/** Picks the notes the What's new menu item shows: the running version, else the newest older entry, else the releases page. */
export function whatsNewMenuAction(current: string, notes: readonly ReleaseNote[] = RELEASE_NOTES): WhatsNewMenuAction {
  const popup = (entry: ReleaseNote): WhatsNewMenuAction =>
    ({ kind: "popup", view: { version: entry.version, from: null, items: entry.items.slice(0, MAX_RELEASE_NOTE_ITEMS) } });
  const exact = notes.find(note => note.version === current);
  if (exact) return popup(exact);
  const older = notes.find(note => (compareVersions(note.version, current) ?? 1) < 0);
  if (older) return popup(older);
  if (numeric(current) === null) return notes[0] ? popup(notes[0]) : { kind: "link", url: RELEASES_URL };
  return { kind: "link", url: releaseNotesUrl(current) };
}
