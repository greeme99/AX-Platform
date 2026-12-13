// infra/qms/qms-backup.sh 흐름 시험(O3, DEC-QMS-WEB-043). pg_dump·pg_restore는 가짜 스크립트로 대체한다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const SCRIPT = resolve(import.meta.dirname, "../../../infra/qms/qms-backup.sh");
// Windows(Git Bash)에서는 tar가 "C:"를 원격 호스트로 읽으므로 /c/... 형태로 넘긴다.
const sh = (p) => (process.platform === "win32" ? p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, "/") : p);
const hasSh = spawnSync("sh", ["-c", "command -v sha256sum tar"], { encoding: "utf8" }).status === 0;

function setup() {
  const base = mkdtempSync(join(tmpdir(), "qms-o3-"));
  const bin = join(base, "bin"), root = join(base, "backups"), docs = join(base, "docs"), calls = join(base, "calls.log");
  for (const d of [bin, root, docs]) mkdirSync(d);
  writeFileSync(join(docs, "a.pdf"), "doc-a");
  // 가짜 pg_dump: 받은 URL을 기록하고 -f 경로에 쓴다. 가짜 pg_restore: --list는 목차, 그 외는 호출 기록.
  writeFileSync(join(bin, "pg_dump"), `#!/bin/sh\necho "pg_dump $1" >> "${calls.replace(/\\/g, "/")}"\nwhile [ $# -gt 0 ]; do [ "$1" = -f ] && echo dump > "$2"; shift; done\n`);
  writeFileSync(join(bin, "pg_restore"), `#!/bin/sh\nif [ "$1" = --list ]; then echo "; toc"; echo "1; TABLE qms a"; exit 0; fi\necho "pg_restore $*" >> "${calls.replace(/\\/g, "/")}"\n`);
  chmodSync(join(bin, "pg_dump"), 0o755); chmodSync(join(bin, "pg_restore"), 0o755);
  const run = (...args) => spawnSync("sh", [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`, QMS_BACKUP_ROOT: sh(root), QMS_DOCUMENTS_DIR: sh(docs), DATABASE_URL: "postgresql://u:p@db:5432/qms?schema=qms&connection_limit=10" },
  });
  return { root, docs, calls, run, log: () => (existsSync(calls) ? readFileSync(calls, "utf8") : "") };
}

test("backup writes dump, documents tar and checksums; strips Prisma query", { skip: !hasSh }, () => {
  const t = setup();
  const r = t.run("backup");
  assert.equal(r.status, 0, r.stderr);
  const ts = r.stdout.trim();
  assert.match(ts, /^\d{8}T\d{6}Z$/);
  for (const f of ["qms.dump", "documents.tar", "SHA256SUMS"]) assert.ok(existsSync(join(t.root, ts, f)), f);
  assert.match(t.log(), /pg_dump postgresql:\/\/u:p@db:5432\/qms\n/);
  assert.equal(t.run("verify", ts).status, 0);
  appendFileSync(join(t.root, ts, "documents.tar"), "x");
  assert.notEqual(t.run("verify", ts).status, 0, "tampered tar must fail verify");
});

test("restore requires --yes and matching DB name, snapshots first", { skip: !hasSh }, () => {
  const t = setup();
  const ts = t.run("backup").stdout.trim();
  for (const args of [[ts], [ts, "--yes"], [ts, "--yes", "other"]]) {
    const r = t.run("restore", ...args);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(t.log(), /pg_restore --clean/);
  }
  writeFileSync(join(t.docs, "a.pdf"), "changed");
  spawnSync("sh", ["-c", "sleep 1"]);
  const r = t.run("restore", ts, "--yes", "qms");
  assert.equal(r.status, 0, r.stderr);
  assert.match(t.log(), /pg_restore --clean --if-exists --no-owner --single-transaction --dbname=postgresql:\/\/u:p@db:5432\/qms /);
  assert.equal(readFileSync(join(t.docs, "a.pdf"), "utf8"), "doc-a");
  assert.match(r.stderr, /pre-restore snapshot \d{8}T\d{6}Z/);
});
