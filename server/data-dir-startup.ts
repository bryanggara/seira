import { migrateLegacyData } from "../electron/legacy-migrate.mjs";
import { DATA_DIR, ensureDirs } from "./config.ts";
import { prepareDataDirOrExit } from "./data-dir-lease.ts";
import { dataHome } from "./data-dir.ts";
import { dataFormatAtStart } from "./data-format.ts";
import { serverVersion } from "./environment.ts";

export function prepareStartupDataDir(): void {
  prepareDataDirOrExit(() => {
    migrateLegacyData({ home: dataHome(), dataDir: DATA_DIR });
    dataFormatAtStart("check", DATA_DIR, serverVersion());
    ensureDirs();
  }, DATA_DIR);
}
