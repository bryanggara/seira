// The splash can be destroyed mid-boot: during startup an empty window set means boot is still working, not quit.
// `stayOpen()`: the app started at login out of sight, so it runs with no window until the person opens one.
export function createAllWindowsClosedQuit({ app, platform = process.platform, allWindows, stayOpen = () => false }) {
  let startupSettled = false;
  const maybeQuit = () => {
    if (platform === "darwin" || !startupSettled || stayOpen()) return;
    if (allWindows().length > 0) return;
    app.quit();
  };
  app.on("window-all-closed", maybeQuit);
  // Electron: window-all-closed waits for every BrowserWindow, and the hidden Glance visor and Talk panel never close.
  app.on("browser-window-created", (_event, win) => win.once("closed", maybeQuit));
  return {
    // window-all-closed does not repeat for an already-empty set, so the drained check runs here too.
    settleStartup: () => {
      startupSettled = true;
      maybeQuit();
    },
  };
}
