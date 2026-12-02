// Electron has no role for the Preferences… item, so Settings is built explicitly: in the app menu on macOS, in File elsewhere.
import { Menu, app } from "electron";
import nativeText from "./native-text.cjs";

const role = (t, name, key, params) => ({ role: name, label: t(key, params) });

// Electron 43's role labels are English only (lib/browser/api/menu-item-roles.ts), so each role menu is written out
// with Electron's own items and order, and a label on every item.
function roleMenus(t, isMac, glance, zoom) {
  const file = { role: "fileMenu", label: t("native.role.file"), submenu: [isMac ? role(t, "close", "native.role.closeWindow") : role(t, "quit", process.platform === "win32" ? "native.role.exit" : "native.role.quit")] };
  const edit = {
    role: "editMenu",
    label: t("native.role.edit"),
    submenu: [
      role(t, "undo", "native.role.undo"),
      role(t, "redo", "native.role.redo"),
      { type: "separator" },
      role(t, "cut", "native.role.cut"),
      role(t, "copy", "native.role.copy"),
      role(t, "paste", "native.role.paste"),
      ...(isMac
        ? [
          role(t, "pasteAndMatchStyle", "native.role.pasteAndMatchStyle"),
          role(t, "delete", "native.role.delete"),
          role(t, "selectAll", "native.role.selectAll"),
          { type: "separator" },
          { label: t("native.role.substitutions"), submenu: [
            role(t, "showSubstitutions", "native.role.showSubstitutions"),
            { type: "separator" },
            role(t, "toggleSmartQuotes", "native.role.smartQuotes"),
            role(t, "toggleSmartDashes", "native.role.smartDashes"),
            role(t, "toggleTextReplacement", "native.role.textReplacement"),
          ] },
          { label: t("native.role.speech"), submenu: [role(t, "startSpeaking", "native.role.startSpeaking"), role(t, "stopSpeaking", "native.role.stopSpeaking")] },
        ]
        : [role(t, "delete", "native.role.delete"), { type: "separator" }, role(t, "selectAll", "native.role.selectAll")]),
    ],
  };
  const view = {
    role: "viewMenu",
    label: t("native.role.view"),
    submenu: [
      role(t, "reload", "native.role.reload"),
      role(t, "forceReload", "native.role.forceReload"),
      role(t, "toggleDevTools", "native.role.toggleDevTools"),
      { type: "separator" },
      { id: "actual-size", label: t("native.role.actualSize"), accelerator: "CmdOrCtrl+0", click: () => zoom?.reset() },
      { id: "zoom-in", label: t("native.role.zoomIn"), accelerator: "CmdOrCtrl+Plus", click: () => zoom?.zoomIn() },
      { id: "zoom-in-equals", label: t("native.role.zoomIn"), accelerator: "CmdOrCtrl+=", visible: false, acceleratorWorksWhenHidden: true, click: () => zoom?.zoomIn() },
      { id: "zoom-out", label: t("native.role.zoomOut"), accelerator: "CmdOrCtrl+-", click: () => zoom?.zoomOut() },
      { type: "separator" },
      role(t, "togglefullscreen", "native.role.toggleFullScreen"),
      ...(glance ? [{ type: "separator" }, { id: "glance", label: t("native.menu.glance"), type: "checkbox", checked: glance.checked, click: () => glance.onToggle(!glance.checked) }] : []),
      // The visor never takes focus, so this is how Minimize and Restore are reached from the keyboard.
      ...(typeof glance?.minimized === "boolean"
        ? [{ id: "glance-minimize", label: t(glance.minimized ? "native.glance.restore" : "native.glance.minimize"), enabled: glance.checked, click: () => glance.onMinimize(!glance.minimized) }]
        : []),
      ...(glance?.onResetPosition ? [{ id: "glance-reset", label: t("native.menu.glanceReset"), enabled: glance.positioned === true, click: () => glance.onResetPosition() }] : []),
    ],
  };
  const window = {
    role: "windowMenu",
    label: t("native.role.window"),
    submenu: [
      role(t, "minimize", "native.role.minimize"),
      role(t, "zoom", "native.role.zoom"),
      ...(isMac ? [{ type: "separator" }, role(t, "front", "native.role.front")] : [role(t, "close", "native.role.close")]),
    ],
  };
  return { file, edit, view, window };
}

/** A local environment has a folder and no address. */
const whereItLives = (environment) => (environment.kind === "local" ? environment.dataDir : new URL(environment.origin).host);

/**
 * @param {object} input
 * @param {({ id: string, name: string, origin: string } | { id: string, name: string, kind: "local", dataDir: string })[]} input.environments
 * @param {string} input.activeId  "local" or an environment id
 * @param {(id: string) => void} input.onSwitch
 * @param {() => void} input.onAddFromClipboard
 * @param {() => void} input.onConnect
 * @param {(id: string) => void} input.onForget
 * @param {() => void} input.onOpenSettings
 * @param {() => void} input.onOrganizationSignIn
 * @param {{ origin: string, onBack: () => void } | null} [input.home] My Cloud once the person's bots moved there: the
 *   menu lists only the other saved servers, with Back to My Cloud, and is absent without any.
 * @param {(key: string, params?: Record<string, string | number>) => string} [input.t]
 * @param {{ checked: boolean, onToggle: (on: boolean) => void, minimized?: boolean | null, onMinimize?: (on: boolean) => void, positioned?: boolean, onResetPosition?: () => void } | null} [input.glance]
 *   Glance, in the View menu: on until the person turns it off. With `minimized` a boolean, Minimize Glance (Restore Glance
 *   while minimized) follows it, greyed out while Glance is off; null where Glance has no visor to minimize. Reset Glance
 *   Position comes next, enabled once the visor was dragged.
 * @param {{ zoomIn: () => void, zoomOut: () => void, reset: () => void } | null} [input.zoom] The View menu's text size
 *   items and their shortcuts.
 * @param {{ checked: boolean, onToggle: (on: boolean) => void } | null} [input.openAtLogin] Open at Login, in the app
 *   menu on macOS and the File menu elsewhere; absent when this build cannot add a login item.
 */
export function buildApplicationMenu({ environments, activeId, onSwitch, onAddFromClipboard, onConnect, onForget, onOpenSettings, onOrganizationSignIn, onAddCloud, sublabels = {}, home = null, openAtLogin = null, glance = null, zoom = null, t = nativeText.englishText.t }) {
  const isMac = process.platform === "darwin";
  const active = environments.find((e) => e.id === activeId) ?? null;
  const others = home ? environments.filter((e) => e.origin !== home.origin && e.kind !== "local") : [];
  const away = Boolean(active && home && active.origin !== home.origin);
  const homeServer = {
    label: t("native.menu.server"),
    submenu: [
      { id: "back-to-my-cloud", label: t("native.menu.backToMyCloud"), enabled: away, click: () => home?.onBack() },
      { type: "separator" },
      ...others.map((e) => ({ label: `${e.name} — ${new URL(e.origin).host}`, type: "radio", checked: e.id === activeId, click: () => onSwitch(e.id) })),
      { type: "separator" },
      { label: t("native.menu.addFromLink"), click: () => onAddFromClipboard() },
      { label: away ? t("native.menu.forgetNamed", { name: active.name }) : t("native.menu.forgetServer"), enabled: away, click: () => away && onForget(active.id) },
    ],
  };
  const server = home ? homeServer : {
    label: t("native.menu.server"),
    submenu: [
      { label: t("place.local"), type: "radio", checked: !active, click: () => onSwitch("local") },
      ...environments.map((e) => ({
        label: `${e.name} — ${Object.hasOwn(sublabels, e.id) ? sublabels[e.id] : whereItLives(e)}`,
        type: "radio",
        checked: e.id === activeId,
        click: () => onSwitch(e.id),
      })),
      ...(onAddCloud ? [{ id: "add-cloud", label: t("native.menu.addCloud"), click: () => onAddCloud() }] : []),
      { type: "separator" },
      { id: "organization-sign-in", label: t("native.menu.orgSignIn"), click: onOrganizationSignIn },
      { label: t("native.menu.connect"), click: onConnect },
      { label: t("native.menu.addFromLink"), click: () => onAddFromClipboard() },
      {
        label: active ? t("native.menu.forgetNamed", { name: active.name }) : t("native.menu.forgetServer"),
        enabled: Boolean(active),
        click: () => active && onForget(active.id),
      },
    ],
  };
  const atLogin = openAtLogin ? [{ id: "open-at-login", label: t("native.menu.openAtLogin"), type: "checkbox", checked: openAtLogin.checked, click: () => openAtLogin.onToggle(!openAtLogin.checked) }] : [];
  const roles = roleMenus(t, isMac, glance, zoom);
  const settings = { id: "open-settings", label: t("native.menu.settings"), accelerator: "CmdOrCtrl+,", click: () => onOpenSettings() };
  const about = role(t, "about", "native.role.about", { app: app.name });
  const appMenu = {
    label: app.name,
    submenu: [
      about,
      settings,
      ...atLogin,
      { type: "separator" },
      role(t, "hide", "native.role.hide", { app: app.name }),
      role(t, "hideOthers", "native.role.hideOthers"),
      role(t, "unhide", "native.role.unhide"),
      { type: "separator" },
      role(t, "quit", "native.role.quitApp", { app: app.name }),
    ],
  };
  const file = isMac ? roles.file : { ...roles.file, submenu: [settings, ...atLogin, { type: "separator" }, ...roles.file.submenu] };
  const help = { role: "help", label: t("native.role.help"), submenu: [about] };
  const template = [
    ...(isMac ? [appMenu] : []),
    file,
    roles.edit,
    ...(home && !others.length ? [] : [server]),
    roles.view,
    roles.window,
    ...(isMac ? [] : [help]),
  ];
  return Menu.buildFromTemplate(template);
}
