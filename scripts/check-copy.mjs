#!/usr/bin/env node
// 모든 모듈을 하나씩 따로 복사해(의존 모듈 포함) 타입 검사한다.
// module.json의 dependsOn이 빠졌으면 여기서 실패한다.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const modules = readdirSync(join(root, "modules"));
let failed = 0;
for (const m of modules) {
  const dir = mkdtempSync(join(tmpdir(), `kit-copy-${m}-`));
  try {
    execFileSync("node", [join(root, "scripts/copy-modules.mjs"), join(dir, "src/kit"), m], { stdio: "ignore" });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      compilerOptions: { target: "ES2022", lib: ["ES2022", "DOM", "DOM.Iterable"], module: "ESNext", moduleResolution: "Bundler", strict: true, skipLibCheck: true, noEmit: true, types: ["node"] },
      include: ["src/**/*.ts"],
    }));
    execFileSync(join(root, "node_modules/.bin/tsc"), ["-p", dir], { stdio: "pipe" });
    console.log(`✔ ${m}`);
  } catch (e) {
    failed++;
    console.log(`✘ ${m}\n${e.stdout?.toString() ?? e.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
process.exit(failed ? 1 : 0);
