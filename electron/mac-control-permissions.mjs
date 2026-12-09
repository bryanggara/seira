/** Accessibility and Screen Recording for computer control. `ask: false` only reads the grants; `ask: true` lets macOS
 * show its permission dialog, so only a person turning computer control on asks. Electron: the `false` argument of
 * isTrustedAccessibilityClient is "do not prompt", and getMediaAccessStatus("screen") never prompts. */
export function macControlPermissions({ ask, sdk, systemPreferences }) {
  if (ask) return sdk.requestMacOSPermissions();
  return {
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    screenRecording: systemPreferences.getMediaAccessStatus("screen") === "granted",
  };
}
