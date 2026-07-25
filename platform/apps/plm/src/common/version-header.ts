// If-Match-Version Header를 양의 정수로 검증한다.
import { ProblemException } from "./problem-details";

export function parseVersionHeader(raw?: string): number {
  const version = Number(raw);
  if (!raw || !Number.isInteger(version) || version < 1) {
    throw new ProblemException({
      type: "https://ax.example/problems/invalid-version-header",
      title: "Invalid If-Match-Version",
      status: 400,
      detail: "If-Match-Version must be a positive integer",
    });
  }
  return version;
}
