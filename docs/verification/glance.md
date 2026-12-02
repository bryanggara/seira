# Glance (the visor at the top of the screen)

Glance shows the bots of the place in the main window that work, need the
person, failed, or just finished. On macOS, Windows and Linux X11 it is a small
never-focused visor at the top centre of the primary display, until the person
drags it somewhere else. On Linux Wayland
an app cannot place or pin a window, so the visor runs in a small helper
process under X11 (XWayland). The main window stays native Wayland. The tray
icon shows only when no X11 display is available or the helper fails.

Window placement, always-on-top over full-screen apps, focus, and the tray of
each desktop are operating-system behaviour: the control surface cannot drive
them, so this is not in the map in [README](README.md). Verify them by hand on
a packaged build, exactly as below.

## Floor: automated checks

```sh
node --test electron/glance-*.node-test.mjs electron/preload-contract.node-test.mjs electron/desktop-prefs.node-test.mjs electron/system-tray.node-test.mjs
pnpm exec vitest run src/state/glance-feed.test.ts src/state/use-glance.test.ts electron/menu.test.mjs shared/app-features.test.ts --maxWorkers=4
pnpm typecheck && pnpm lint && pnpm i18n:check
```

They prove:

- the feed check: limits, types, avatars only from the app's own attachments,
  and feeds from any sender other than the main window's main frame ignored;
- the order of bots (needs you or a question, then failed, then the longest
  working, then finished), at most four avatars, hidden when no bot is active;
- "finished" for 4 s after a bot stops working, and no old failure at start;
- opening by itself for a new approval or question, but not while the main
  window has focus or Glance is off;
- an answer from the visor checked against the current card, sent to the page,
  and a failed or late answer reported back as an error;
- Allow once and Always allow offered only while the whole text of what the
  approval covers is in view without scrolling; otherwise only Deny and Open
  chat;
- the window flags (never focusable, shown inactive, on top of full-screen
  apps), the tray rows, the View menu item and the saved choice;
- the right-click menu (Minimize or Restore, Reset Glance Position, then Hide
  Glance), the minimized pill that a click restores, both choices saved, the
  notice after Hide Glance, and Show Glance in the Windows tray menu while
  Glance is off;
- Minimize Glance and Restore Glance in the View menu: the label follows the
  choice, the item is greyed out while Glance is off, and it is left out where
  Glance shows in the tray, where a saved Minimize does not hold an ask back;
- a drag that moves the visor, the snap to a near edge, the spot saved per
  device and restored after a restart, the default again when that display is
  gone or the spot no longer fits, a drag cancelled by a reset or a screen
  change, the minimized pill at the saved spot, and Reset Glance Position in
  the View menu and the right-click menu, greyed out the same way in both;
- the page feed: idle bots left out, no raw command text, and each answer sent
  through the chat card's own path.

## Evidence: the visor in each state

```sh
node scripts/glance-evidence.mjs [path to Chrome or Chromium]
```

The script renders the visor page in headless Chrome with views from the real
model, at the size the visor asks its window for, and writes one picture per
state to [evidence/glance](evidence/glance/). It prints each picture's size and
visible text.

| State | Picture |
|-------|---------|
| Working, compact | ![Compact visor with two working bots](evidence/glance/compact-working.png) |
| Six bots working, at most four avatars | ![Compact visor with four avatars](evidence/glance/compact-many.png) |
| Peek | ![One line of what the bot does](evidence/glance/peek.png) |
| Card of a working bot | ![Card of a working bot](evidence/glance/open-working.png) |
| Approval with what it covers | ![Approval card with the command and Allow buttons](evidence/glance/needs-approval.png) |
| Long approval text, whole and scrollable | ![Approval card with a long command](evidence/glance/needs-approval-long.png) |
| Approval text that needs scrolling | ![Approval card with a tall command and only Deny and Open chat](evidence/glance/needs-approval-cut.png) |
| Approval without that text | ![Approval card with only Deny and Open chat](evidence/glance/needs-no-detail.png) |
| Question | ![Question card with three choices](evidence/glance/question.png) |
| Failed | ![Card of a bot that stopped with a problem](evidence/glance/failed.png) |
| Finished | ![Compact visor saying the bot finished](evidence/glance/done.png) |
| Answer not sent | ![Approval card with a could-not-send error](evidence/glance/could-not-send.png) |

The checks and pictures do not prove the real position on each display, the
visor over a full-screen app or another Space, the notch on a MacBook, or the
tray on each Linux desktop.

## Setup

- A packaged build of the branch installed beside, never over, the installed
  Seira. Never touch the installed app or its data folder.
- Launch with `SEIRA_DATA_DIR` and `SEIRA_PORT` set to a test folder and port,
  with a bot that can run a long task and ask for approval.

## Manual checks

| Check | Steps | Expected |
|-------|-------|----------|
| Shows while a bot works | Ask a bot for a long task, then switch to another app. | The visor appears at the top centre with Seira's eyes and the bot's avatar in a working ring. It does not take focus: typing still goes to the other app. |
| Hidden when idle | Wait until every bot is idle. | The visor shows "finished" for about 4 s, then hides. |
| Peek | Rest the pointer on the visor. | After a short moment one line shows what the bot does, in plain words. |
| Open | Click the visor. | The card of the top bot opens: needs you first, then failed, then the longest working. |
| Ask opens by itself | Switch to another app, then make a bot ask for approval. | The visor opens on the card by itself, and focus stays in the other app. With the Seira window in front, the visor does not open by itself. |
| Answer | Pick Allow once, Always allow, Deny, or a question option. | The chat shows the same answer as when the card's own button is used. |
| Answer fails | Stop the test server, then pick an answer. | The card stays and shows a short error with Open chat. |
| Open chat | Click Open chat. | The Seira window comes to the front on that bot's chat. |
| Close | Open a card without an ask, then move the pointer away for 1 s, or click Close. | The visor goes back to compact. A card with an ask stays open. |
| Turn off | View → Glance, then restart the app. | Glance stays off until it is turned on again. |
| Right-click menu | Right-click the visor, then move through the menu with the arrow keys and close it with Esc. | A menu with Minimize Glance, Reset Glance Position and Hide Glance opens at the pointer. The keys work as in any menu of the app. |
| Minimize | Pick Minimize Glance, then restart the app while a bot works. | The visor shrinks to a small pill with only the eyes and stays so after the restart. A click on the pill, or Restore Glance in its menu, brings the full visor back. |
| Minimize from the keyboard | With the Seira window in front, open the View menu from the keyboard (Alt on Windows and Linux, Ctrl+F2 on macOS), pick Minimize Glance, then open View again and pick Restore Glance. Turn Glance off with View → Glance and open View once more. | The visor shrinks to the pill and comes back, and focus stays in the Seira window. The item reads Restore Glance while minimized and is greyed out while Glance is off. |
| Hide from the visor | Right-click the visor and pick Hide Glance. | The visor closes at once and a notice says where to turn it back on. View → Glance and Settings → Appearance show Glance off. |
| Show from the tray | On Windows, with Glance off, open the Seira tray icon menu and pick Show Glance. | Glance is on again without a restart, and Show Glance leaves the menu. |
| Move | Drag the compact visor by its eyes or avatars to the middle of the screen. Then open a card and press one of its buttons. | The visor follows the pointer and stays where it is dropped, without opening a card. Pressing a button does not move it. |
| Snap | Drop the visor close to the left, right, top or bottom edge. | It sticks to that edge, a small gap off it, and never covers the taskbar or the menu bar. |
| Grows away from the edge | Drop the visor in the lower half of the screen, then click it. | The card opens upwards and stays on screen. |
| Kept after a restart | Move the visor, then quit and start the app. | The visor shows at the same spot. |
| Screen change | Move the visor to a second display, then unplug it, or lower the resolution so the spot no longer exists. | The visor goes back to the top centre of the primary display. |
| Release off the visor | Press the visor, move the pointer fast off it, and release it over another window. | The visor is dropped where the pointer let go and no card opens. Moving the pointer back over it without a button down does not move it. |
| Pill at the saved spot | Move the visor, then pick Minimize Glance from its right-click menu. | The pill shows where the visor was moved. The pill itself does not drag; a click restores the full visor at the same spot. |
| Reset | Pick View → Reset Glance Position. Move the visor again, right-click it and pick Reset Glance Position. | Each time the visor goes back to the top centre. Both items are greyed out until the visor is moved again. |
| Wayland | In a Linux Wayland session with XWayland, repeat the checks that do not use the right-click menu or a drag. The XWayland helper visor has no right-click menu, so use View → Minimize Glance there instead. You can still turn Glance off in Settings → Appearance or View → Glance. | The visor shows at the top centre above other windows and cannot be dragged. The main window stays sharp (native Wayland). No tray icon shows. |
| Wayland without X11 | Start the app with no `DISPLAY` set in a Wayland session. | No visor. A Glance tray icon shows while a bot is active, with one row per bot; a row opens that chat. The View menu has no Minimize Glance. |
| Reduced motion | Turn on reduced motion in the system, then repeat "Shows while a bot works". | Nothing moves. |
