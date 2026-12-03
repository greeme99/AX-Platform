// 통제문서 원본 파일을 로컬 영속 볼륨에 저장하고 읽는다. 키가 내용 해시라 같은 키는 덮어쓰지 않는다.
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { Injectable } from "@nestjs/common";
import { loadAppConfig } from "../config/app-config";

export const sha256 = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");

@Injectable()
export class DocumentStorage {
  private readonly root = resolve(loadAppConfig().documentStorageDir);

  private pathOf(key: string) {
    const full = resolve(this.root, key);
    if (!full.startsWith(this.root + sep)) throw new Error("Storage key escapes the document root");
    return full;
  }

  // 새로 쓴 경우 true. 이미 같은 내용(같은 키)이 있으면 그대로 두고 false.
  async write(key: string, buffer: Buffer): Promise<boolean> {
    const full = this.pathOf(key);
    if (await access(full).then(() => true, () => false)) return false;
    await mkdir(dirname(full), { recursive: true });
    const temp = `${full}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, buffer, { flag: "wx" });
      await rename(temp, full);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
    return true;
  }

  read(key: string) {
    return readFile(this.pathOf(key));
  }

  // DB 반영에 실패한 새 업로드만 되돌린다. 서명된 이전 파일은 지우지 않는다.
  async remove(key: string) {
    await unlink(this.pathOf(key)).catch(() => undefined);
  }
}
