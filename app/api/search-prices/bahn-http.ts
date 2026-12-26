import { Agent, fetch as undiciFetch } from "undici"

interface BahnHttpOptions {
  method?: "GET" | "POST"
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
}

interface BahnHttpResponse {
  status: number
  ok: boolean
  getHeader: (name: string) => string | null
  text: () => Promise<string>
  checkOpsBlocked: () => Promise<boolean | null>
  json: <T = unknown>() => Promise<T>
}

// Consume only a bounded error body. A truncated or unavailable body is inconclusive.
async function checkOpsBlocked(response: Awaited<ReturnType<typeof undiciFetch>>): Promise<boolean | null> {
  if (!response.body) return null
  const reader = response.body.getReader()
  let expired = false
  const timeout = setTimeout(() => {
    expired = true
    void reader.cancel().catch(() => {})
  }, 2000)
  try {
    const decoder = new TextDecoder()
    let remaining = 8192
    let prefix = ""
    while (remaining > 0) {
      const { done, value } = await reader.read()
      if (done) return expired ? null : false
      prefix += decoder.decode(value.subarray(0, remaining), { stream: true })
      if (prefix.includes("OPS_BLOCKED")) return true
      remaining -= value.length
    }
    return null
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
    void reader.cancel().catch(() => {})
  }
}

const TEMPORARY_NETWORK_ERROR_CODES = new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ENETUNREACH",
  "ETIMEDOUT",
  "EAI_AGAIN",
])

export function isTemporaryBahnNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === "AbortError") return true

  const cause = (error as Error & { cause?: unknown }).cause
  if (!cause || typeof cause !== "object" || !("code" in cause)) return false

  const code = (cause as { code?: unknown }).code
  return typeof code === "string" && TEMPORARY_NETWORK_ERROR_CODES.has(code)
}

const bahnAgent = new Agent({
  // Undici 8 enables HTTP/2 by default. Preserve the previous HTTP/1.1-only
  // behavior used by the scoped bahn.de TLS workaround.
  allowH2: false,
  connect: {
    // Some local Windows/Node setups select an unreachable Akamai IPv6 route
    // for bahn.de and never fall back to the working IPv4 addresses.
    family: 4,
    // Both standard HTTP/1.1 and HTTP/2 clients succeeded when TLS 1.3 was
    // the minimum version. Keep OpenSSL's default groups and cipher suites;
    // do not weaken certificate verification or retry with other profiles.
    // Reproduction and verification scope: docs/bahn-api-transport.md.
    minVersion: "TLSv1.3",
  },
  keepAliveTimeout: 10_000,
  keepAliveMaxTimeout: 60_000,
})

export async function fetchBahn(url: string, options: BahnHttpOptions = {}): Promise<BahnHttpResponse> {
  const parsedUrl = new URL(url)
  if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "www.bahn.de") {
    throw new Error("fetchBahn only supports https://www.bahn.de URLs")
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 45_000)

  try {
    // Keep fetch and its dispatcher on the same Undici major. Node's built-in
    // fetch can still use the legacy v1 handler API, while Undici 8 dispatchers
    // require the v2 API.
    const response = await undiciFetch(parsedUrl, {
      method: options.method || "GET",
      headers: options.headers,
      body: options.body,
      signal: controller.signal,
      // Keep the TLS compatibility settings scoped to this Bahn client.
      dispatcher: bahnAgent,
    })

    return {
      status: response.status,
      ok: response.ok,
      getHeader: (name: string) => response.headers.get(name),
      text: () => response.text(),
      checkOpsBlocked: () => checkOpsBlocked(response),
      json: <T = unknown>() => response.json() as Promise<T>,
    }
  } finally {
    clearTimeout(timeout)
  }
}
