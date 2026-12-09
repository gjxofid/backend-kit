#!/usr/bin/env node
// 사용법: node copy-modules.mjs <대상 폴더> <모듈 이름...>
// 예:     node backend-kit/scripts/copy-modules.mjs src/server/kit auth list-query
// - 의존 모듈(예: auth → db, validation)을 자동으로 함께 복사한다.
// - 테스트 파일(*.test.ts)과 testing.ts는 복사하지 않는다.
// - 설치해야 할 npm 패키지와 환경변수를 출력한다.
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kitRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [dest, ...wanted] = process.argv.slice(2);
if (!dest || wanted.length === 0) {
  console.error("사용법: node copy-modules.mjs <대상 폴더> <모듈...>");
  console.error("모듈:", readdirSync(join(kitRoot, "modules")).join(", "));
  process.exit(1);
}

const meta = (name) => {
  const file = join(kitRoot, "modules", name, "module.json");
  if (!existsSync(file)) throw new Error(`모듈 없음: ${name}`);
  return JSON.parse(readFileSync(file, "utf8"));
};

const ordered = [];
const visit = (name, stack = []) => {
  if (stack.includes(name)) throw new Error(`순환 의존: ${[...stack, name].join(" → ")}`);
  if (ordered.includes(name)) return;
  for (const dep of meta(name).dependsOn) visit(dep, [...stack, name]);
  ordered.push(name);
};
wanted.forEach((n) => visit(n));

const target = resolve(dest);
mkdirSync(target, { recursive: true });
const version = JSON.parse(readFileSync(join(kitRoot, "package.json"), "utf8")).version;
for (const name of ordered) {
  const out = join(target, name);
  rmSync(out, { recursive: true, force: true });
  cpSync(join(kitRoot, "modules", name), out, {
    recursive: true,
    filter: (src) => !/\.test\.ts$|[\\/]testing\.ts$/.test(src),
  });
}
writeFileSync(
  join(target, "KIT_VERSION.json"),
  JSON.stringify({ kitVersion: version, modules: ordered, copiedAt: new Date().toISOString().slice(0, 10) }, null, 2) + "\n",
);

const all = ordered.map(meta);
const uniq = (arr) => [...new Set(arr)];
console.log(`복사함: ${ordered.join(", ")} → ${dest}`);
console.log(`npm i ${uniq(all.flatMap((m) => m.npm)).join(" ")}`);
const dev = uniq(all.flatMap((m) => m.devNpm));
if (dev.length) console.log(`npm i -D ${dev.join(" ")}`);
const env = uniq(all.flatMap((m) => m.env));
if (env.length) console.log(`환경변수: ${env.join(", ")}`);
