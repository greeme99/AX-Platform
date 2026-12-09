// AI-assistant 공급자 인터페이스와 어댑터(codex CLI, mock). 쓰기 도구·셸 권한 없이 프롬프트 → 답변 텍스트만 다룬다(DEC-QMS-WEB-035).
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Excerpt } from "./assistant.policy";

export interface AssistantProvider {
  readonly name: string;
  readonly model?: string;
  answer(input: { prompt: string; records: Excerpt[] }): Promise<string>;
}

// 결정적 응답: 앞 2건 인용 + 일부러 존재하지 않는 ref 1개(인용 검증 테스트용).
export class MockProvider implements AssistantProvider {
  readonly name = "mock";
  // DEC-QMS-WEB-047: <task:KIND> 헤더로 분기. __FAIL__이 있으면 실패(502 경로), NCR_CODE는 카탈로그 첫 코드 + 카탈로그 밖 코드, 해석은 facts 첫 숫자 + 없는 숫자.
  async answer({ prompt, records }: { prompt: string; records: Excerpt[] }) {
    if (prompt.includes("__FAIL__")) throw new Error("mock provider failure");
    const task = /^<task:([A-Z_0-9]+)>/.exec(prompt)?.[1];
    if (task === "NCR_CODE") {
      const first = /<catalog>\n([^|\n]+)\|/.exec(prompt)?.[1] ?? "NONE";
      return JSON.stringify([{ code: first, reason: "상황 설명과 일치" }, { code: "ZZ-NOT-IN-CATALOG", reason: "검증용" }]);
    }
    if (task === "SPC" || task === "COPQ" || task === "BRIEFING") {
      const facts = /<facts>\n([\s\S]*?)\n<\/facts>/.exec(prompt)?.[1] ?? "";
      return `요약(${task}): 집계 값 ${facts.match(/\d+(?:\.\d+)?/)?.[0] ?? "0"} 확인. 검증용 숫자 987654.`;
    }
    const cited = records.slice(0, 2).map((r) => `[${r.ref}]`).join(" ");
    return `${task ? `초안(${task}): ` : ""}관련 기록 ${records.length}건을 확인했습니다. 주요 근거: ${cited} 그리고 [NCR:00000000-0000-0000-0000-000000000000]`;
  }
}

// codex 자식 프로세스에는 시크릿(DB·PLM 등)이 새지 않도록 필요한 환경변수만 넘긴다.
const CHILD_ENV = ["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "CODEX_HOME", "OPENAI_API_KEY", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];

export function buildCodexArgs(workDir: string, outFile: string, model?: string): string[] {
  // 마지막 인자 `-`는 프롬프트를 stdin에서 읽는다(codex exec --help 확인).
  return ["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "-C", workDir, "-o", outFile, ...(model ? ["-m", model] : []), "-"];
}

// --json JSONL에서 마지막 agent_message 텍스트를 뽑는다. -o 파일이 비었을 때만 쓰는 보조 경로.
// ponytail: 이벤트 형식(item.completed/agent_message)은 실호출 미검증, codex 버전이 바뀌면 -o 파일에 의존.
export function parseCodexJsonl(stdout: string): string {
  let last = "";
  for (const line of stdout.split(/\r?\n/)) {
    try {
      const ev = JSON.parse(line);
      const item = ev?.item;
      if (ev?.type === "item.completed" && item?.type === "agent_message" && typeof item.text === "string") last = item.text;
    } catch { /* JSON이 아닌 줄은 무시 */ }
  }
  return last;
}

const killTree = (pid: number | undefined) => {
  if (!pid) return;
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { shell: false, stdio: "ignore" }).on("error", () => undefined);
  else try { process.kill(pid, "SIGKILL"); } catch { /* 이미 종료 */ }
};

export class CodexProvider implements AssistantProvider {
  readonly name = "codex";
  constructor(private readonly bin: string, readonly model: string | undefined, private readonly timeoutMs: number) {}

  async answer({ prompt }: { prompt: string; records: Excerpt[] }) {
    const base = await mkdtemp(path.join(tmpdir(), "ax-qms-assistant-"));
    try {
      const workDir = path.join(base, "work");
      await mkdir(workDir);
      const outFile = path.join(base, "last.txt");
      const env: NodeJS.ProcessEnv = {};
      for (const k of CHILD_ENV) if (process.env[k] !== undefined) env[k] = process.env[k];
      const stdout = await new Promise<string>((resolve, reject) => {
        const child = spawn(this.bin, buildCodexArgs(workDir, outFile, this.model), { shell: false, env, cwd: workDir, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
        let out = "";
        const timer = setTimeout(() => { killTree(child.pid); reject(new Error("codex timeout")); }, this.timeoutMs);
        child.stdout.on("data", (d: Buffer) => { if (out.length < 2_000_000) out += d.toString("utf8"); });
        child.on("error", (e) => { clearTimeout(timer); reject(e); });
        child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`codex exit ${code}`)); });
        child.stdin.on("error", () => undefined);
        child.stdin.end(prompt, "utf8");
      });
      const fromFile = (await readFile(outFile, "utf8").catch(() => "")).trim();
      const text = fromFile || parseCodexJsonl(stdout).trim();
      if (!text) throw new Error("codex returned no message");
      return text;
    } finally {
      await rm(base, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

// ASSISTANT_PROVIDER = codex | mock | 미설정(비활성). codex는 CODEX_BIN 필수, 없으면 비활성.
export function createProvider(env: NodeJS.ProcessEnv = process.env): AssistantProvider | null {
  if (env.ASSISTANT_PROVIDER === "mock") return new MockProvider();
  if (env.ASSISTANT_PROVIDER === "codex" && env.CODEX_BIN) {
    const timeout = Number(env.ASSISTANT_TIMEOUT_MS);
    return new CodexProvider(env.CODEX_BIN, env.ASSISTANT_MODEL || undefined, Number.isFinite(timeout) && timeout > 0 ? timeout : 60_000);
  }
  return null;
}
