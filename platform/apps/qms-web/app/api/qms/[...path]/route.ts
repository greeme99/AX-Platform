// 브라우저 요청을 고정된 QMS API로만 전달하는 동일 출처 프록시다.
import { NextRequest } from "next/server";

const QMS_API_BASE_URL = process.env.QMS_API_BASE_URL ?? "http://127.0.0.1:4070/api/v1";

type RouteContext = { params: Promise<{ path: string[] }> };

async function forward(request: NextRequest, context: RouteContext) {
  const { path } = await context.params;
  const upstreamUrl = new URL(`${QMS_API_BASE_URL}/${path.map(encodeURIComponent).join("/")}`);
  upstreamUrl.search = request.nextUrl.search;
  const headers = new Headers();
  for (const name of ["authorization", "content-type", "idempotency-key", "if-match-version", "x-trace-id"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.text();
  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, { method: request.method, headers, body, cache: "no-store" });
  } catch {
    return Response.json({ type: "https://ax.example/problems/qms-api-unavailable", title: "QMS API unavailable", status: 502 }, { status: 502 });
  }
  const responseHeaders = new Headers();
  const contentType = upstream.headers.get("content-type");
  if (contentType) responseHeaders.set("content-type", contentType);
  return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers: responseHeaders });
}

export const GET = forward;
export const POST = forward;
export const PUT = forward;
export const PATCH = forward;
