type Release = readonly [number, number, number];

/** The releases each session mode id is trusted on, as `[first, first release it is not trusted on)`. Evidence per id:
 * `default`, `accept-edits` and `auto` are the CLI's execution modes in Google's public documentation for `agy` 1.5.x,
 * and `auto` still asks before risky actions, so it allows no more than Full access; `yolo` and `auto_edit` are the mode
 * ids of agy_acp_server 1.4.x that Seira has always sent. A mode id on a release outside its range is not trusted to
 * give the approval its name says. */
const TRUSTED: Readonly<Record<string, readonly [Release, Release]>> = {
  default: [[1, 4, 0], [1, 6, 0]],
  yolo: [[1, 4, 0], [1, 5, 0]],
  auto_edit: [[1, 4, 0], [1, 5, 0]],
  "accept-edits": [[1, 5, 0], [1, 6, 0]],
  auto: [[1, 5, 0], [1, 6, 0]],
};

export function antigravityReleaseParts(version: unknown): Release | null {
  const match = typeof version === "string" ? /^(?:agy_acp_server_)?(\d+)\.(\d+)\.(\d+)(?!\d)/u.exec(version.trim()) : null;
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

const compare = (left: Release, right: Release) => left.reduce((difference, part, index) => difference || part - right[index]!, 0);

export function antigravityModeTrusted(mode: string, version: unknown): boolean {
  const release = antigravityReleaseParts(version);
  const range = Object.hasOwn(TRUSTED, mode) ? TRUSTED[mode] : undefined;
  return release !== null && range !== undefined && compare(release, range[0]) >= 0 && compare(release, range[1]) < 0;
}
