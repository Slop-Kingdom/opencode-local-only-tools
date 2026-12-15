import { isIP } from "node:net"
import type { GateConfig, NetworkClass } from "./config.ts"

export interface ModelRef {
  providerID: string
  id: string
}

const PRIVATE_SUFFIXES = [".local", ".lan", ".home.arpa", ".internal", ".localdomain"]

const ipv4 = (host: string): number[] | undefined => {
  if (isIP(host) !== 4) return undefined
  return host.split(".").map((part) => Number(part))
}

const ipv6Mapped = (host: string): string | undefined => {
  const match = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(host)
  return match?.[1]
}

export function classifyHost(rawHost: string): NetworkClass | "remote" {
  let host = rawHost.trim().toLowerCase()
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1)
  if (host.endsWith(".")) host = host.slice(0, -1)
  if (host.length === 0) return "remote"
  if (host === "localhost" || host.endsWith(".localhost")) return "loopback"
  const mapped = ipv6Mapped(host)
  if (mapped !== undefined) host = mapped
  const v4 = ipv4(host)
  if (v4 !== undefined) {
    const [a, b] = v4 as [number, number, number, number]
    if (a === 127) return "loopback"
    if (a === 0) return "loopback"
    if (a === 10) return "private"
    if (a === 172 && b >= 16 && b <= 31) return "private"
    if (a === 192 && b === 168) return "private"
    if (a === 169 && b === 254) return "private"
    if (a === 100 && b >= 64 && b <= 127) return "private"
    return "remote"
  }
  if (isIP(host) === 6) {
    if (host === "::1") return "loopback"
    if (/^f[cd][0-9a-f]{2}:/.test(host)) return "private"
    if (/^fe[89ab][0-9a-f]:/.test(host)) return "private"
    return "remote"
  }
  if (!host.includes(".")) return "private"
  if (PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))) return "private"
  return "remote"
}

export function classifyEndpoint(baseURL: unknown): NetworkClass | "remote" {
  if (typeof baseURL !== "string" || baseURL.trim().length === 0) return "remote"
  let url: URL
  try {
    url = new URL(baseURL.trim())
  } catch {
    return "remote"
  }
  if (url.protocol === "unix:" || url.protocol === "file:") return "loopback"
  return classifyHost(url.hostname)
}

export function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
  return new RegExp(`^${escaped}$`, "i")
}

export const matchesAny = (value: string, globs: readonly string[]): boolean =>
  globs.some((glob) => globToRegExp(glob).test(value))

export function isLocalModel(model: ModelRef | undefined, baseURL: unknown, config: GateConfig): boolean {
  if (model === undefined) return false
  const label = `${model.providerID}/${model.id}`
  if (matchesAny(label, config.local.models)) return true
  if (matchesAny(model.providerID, config.local.remoteProviders)) return false
  if (matchesAny(model.providerID, config.local.providers)) return true
  const endpoint = classifyEndpoint(baseURL)
  return endpoint !== "remote" && config.local.networks.includes(endpoint)
}
