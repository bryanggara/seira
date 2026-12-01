import { describe, expect, it } from "vitest";
import { rootDropPlan } from "./container-user.ts";

const PASSWD = "root:x:0:0:root:/root:/bin/bash\nseira:x:999:998::/data:/bin/sh\n";
const base = { uid: 0, env: { SEIRA_DROP_ROOT: "1", HOME: "/data" } as NodeJS.ProcessEnv, passwd: PASSWD, owner: () => 0 as number | null };

describe("rootDropPlan", () => {
  it("stays without the variable", () => {
    expect(rootDropPlan({ ...base, env: { HOME: "/data" } })).toEqual({ kind: "stay" });
    expect(rootDropPlan({ ...base, env: { SEIRA_DROP_ROOT: "0", HOME: "/data" } })).toEqual({ kind: "stay" });
  });

  it("stays when the process is not root", () => {
    expect(rootDropPlan({ ...base, uid: 999 })).toEqual({ kind: "stay" });
    expect(rootDropPlan({ ...base, uid: undefined })).toEqual({ kind: "stay" });
  });

  it("fails when there is no seira user", () => {
    const plan = rootDropPlan({ ...base, passwd: "root:x:0:0:root:/root:/bin/bash\n" });
    expect(plan.kind).toBe("fail");
    expect(rootDropPlan({ ...base, passwd: null }).kind).toBe("fail");
  });

  it("drops and gives only root-owned paths to seira", () => {
    const plan = rootDropPlan({ ...base, owner: (path) => (path === "/data" ? 0 : path === "/data/.seira" ? 999 : null) });
    expect(plan).toEqual({ kind: "drop", uid: 999, gid: 998, user: "seira", chown: ["/data"] });
  });

  it("skips paths that do not exist", () => {
    expect(rootDropPlan({ ...base, owner: () => null })).toMatchObject({ kind: "drop", chown: [] });
  });

  it("uses a custom data folder", () => {
    const plan = rootDropPlan({ ...base, env: { SEIRA_DROP_ROOT: "1", HOME: "/data", SEIRA_DATA_DIR: "/vol/seira" } });
    expect(plan).toMatchObject({ kind: "drop", chown: ["/data", "/vol/seira"] });
  });

  it("lists a path once", () => {
    const plan = rootDropPlan({ ...base, env: { SEIRA_DROP_ROOT: "1", HOME: "/data", SEIRA_DATA_DIR: "/data" } });
    expect(plan).toMatchObject({ kind: "drop", chown: ["/data"] });
  });

  it("uses the .seira folder of HOME by default", () => {
    const plan = rootDropPlan({ ...base, env: { SEIRA_DROP_ROOT: "1", HOME: "/root" } });
    expect(plan).toMatchObject({ kind: "drop", chown: ["/root", "/root/.seira"] });
  });
});
