import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { podmanBuildCgroupArgs, type BuildHost } from "./container-limits.ts";

const noBus: BuildHost = { uid: 1000, env: { XDG_RUNTIME_DIR: "/run/user/1000" }, exists: () => false };
const CGROUPFS = ["--cgroup-manager=cgroupfs"];

describe("podmanBuildCgroupArgs", () => {
  it("builds with cgroupfs under rootless Podman on Linux when the account has no user bus", () => {
    expect(podmanBuildCgroupArgs("podman", "linux", noBus)).toEqual(CGROUPFS);
    expect(podmanBuildCgroupArgs("podman", "linux", { ...noBus, env: {} })).toEqual(CGROUPFS);
    expect(podmanBuildCgroupArgs("podman", "linux", { ...noBus, env: { ...noBus.env, DBUS_SESSION_BUS_ADDRESS: "" } })).toEqual(CGROUPFS);
  });

  it("keeps the build as it was with a user bus, as root, off Linux, or with another runtime", () => {
    expect(podmanBuildCgroupArgs("podman", "linux", { ...noBus, env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" } })).toEqual([]);
    expect(podmanBuildCgroupArgs("podman", "linux", { ...noBus, exists: (path) => path === join("/run/user/1000", "bus") })).toEqual([]);
    expect(podmanBuildCgroupArgs("podman", "linux", { ...noBus, uid: 0 })).toEqual([]);
    expect(podmanBuildCgroupArgs("podman", "darwin", noBus)).toEqual([]);
    expect(podmanBuildCgroupArgs("docker", "linux", noBus)).toEqual([]);
    expect(podmanBuildCgroupArgs("container", "linux", noBus)).toEqual([]);
  });
});
