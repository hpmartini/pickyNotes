import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Test vault for the notes-folder e2e: never the real ~/MAGOS. The specs empty its `wiki/Notizen/` before they run. */
export const TEST_VAULT = join(tmpdir(), "picky-e2e-vault");

// The real web bundle with the Vite notes middleware pointed at the test vault (same code path as the preview build).
export default defineConfig({
  testDir: "e2e",
  testMatch: "*.wiki.ts",
  workers: 1,
  use: { baseURL: "http://localhost:1422", headless: true },
  webServer: { command: "bunx vite --port 1422 --strictPort", env: { PICKY_VAULT_DIR: TEST_VAULT }, url: "http://localhost:1422", reuseExistingServer: false, timeout: 60_000 },
});
