import type { GateConfig } from "./config.ts"
import { globToRegExp, matchesAny } from "./locality.ts"

export const RESOURCE_TOOLS = {
  list: "opencode_list_mcp_resources",
  read: "opencode_read_mcp_resource",
} as const

export const CODE_TOOL = "execute"

export const normalizeName = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, "_")

export const effectiveName = (name: string, namespace?: string): string =>
  namespace === undefined || namespace.length === 0
    ? normalizeName(name)
    : `${namespace.replaceAll(".", "_")}_${normalizeName(name)}`

export const serverPrefix = (server: string): string => `${normalizeName(server)}_`

export function isGatedName(name: string, config: GateConfig): boolean {
  const lower = name.toLowerCase()
  if (config.mcpServers.some((server) => lower.startsWith(serverPrefix(server).toLowerCase()))) return true
  return matchesAny(name, config.tools)
}

export function isGatedPart(name: string, namespace: string | undefined, config: GateConfig): boolean {
  return isGatedName(name, config) || isGatedName(effectiveName(name, namespace), config)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const serverOf = (input: unknown): string | undefined =>
  isRecord(input) && typeof input.server === "string" ? input.server : undefined

export const isGatedServer = (server: string, config: GateConfig): boolean =>
  config.mcpServers.some((gated) => normalizeName(gated).toLowerCase() === normalizeName(server).toLowerCase())

export function blockReason(tool: string, input: unknown, config: GateConfig): string | undefined {
  if (isGatedName(tool, config)) return `"${tool}" is only available to local models`
  const bare = tool.replace(/^opencode_/, "")
  if (tool === RESOURCE_TOOLS.read || bare === "read_mcp_resource") {
    const server = serverOf(input)
    if (server !== undefined && isGatedServer(server, config)) return `MCP server "${server}" is only available to local models`
  }
  if (tool === RESOURCE_TOOLS.list || bare === "list_mcp_resources") {
    const server = serverOf(input)
    if (server !== undefined && isGatedServer(server, config)) return `MCP server "${server}" is only available to local models`
    if (server === undefined && config.mcpServers.length > 0) {
      return "listing resources of every MCP server is only available to local models; pass a specific server"
    }
  }
  if (tool === CODE_TOOL && codeTouchesGated(input, config)) {
    return "this code calls tools that are only available to local models"
  }
  return undefined
}

const codeOf = (input: unknown): string => {
  if (typeof input === "string") return input
  if (isRecord(input)) {
    for (const key of ["code", "source", "script"]) {
      if (typeof input[key] === "string") return input[key] as string
    }
  }
  try {
    return JSON.stringify(input) ?? ""
  } catch {
    return ""
  }
}

export function codeTouchesGated(input: unknown, config: GateConfig): boolean {
  const code = codeOf(input)
  if (code.length === 0) return false
  for (const server of config.mcpServers) {
    const namespace = normalizeName(server)
    const pattern = new RegExp(
      `tools\\s*(?:\\.\\s*${namespace}\\b|\\[\\s*["'\`]${namespace}["'\`]\\s*\\])|\\b${namespace}_[A-Za-z0-9_-]+\\s*\\(`,
      "i",
    )
    if (pattern.test(code)) return true
  }
  for (const glob of config.tools) {
    const source = globToRegExp(glob).source.replace(/^\^/, "").replace(/\$$/, "")
    if (new RegExp(`\\b${source}\\b`, "i").test(code)) return true
  }
  return false
}

export const WITHHELD = (name: string): string =>
  `[withheld by local-only-tools: output of "${name}" is not sent to remote models]`

const withheldValue = (name: string) => ({ type: "text", value: WITHHELD(name) })

export function redactMessages(messages: unknown[], config: GateConfig): number {
  const codeCalls = new Set<string>()
  const gatedCalls = new Set<string>()
  for (const message of messages) {
    if (!isRecord(message) || !Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (!isRecord(part) || part.type !== "tool-call" || typeof part.id !== "string" || typeof part.name !== "string") continue
      const namespace = typeof part.namespace === "string" ? part.namespace : undefined
      if (isGatedPart(part.name, namespace, config)) gatedCalls.add(part.id)
      else if (effectiveName(part.name, namespace) === CODE_TOOL && codeTouchesGated(part.input, config)) codeCalls.add(part.id)
    }
  }
  let redacted = 0
  for (const message of messages) {
    if (!isRecord(message) || !Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (!isRecord(part) || part.type !== "tool-result" || typeof part.name !== "string") continue
      const id = typeof part.id === "string" ? part.id : ""
      const namespace = typeof part.namespace === "string" ? part.namespace : undefined
      const gated = gatedCalls.has(id) || codeCalls.has(id) || isGatedPart(part.name, namespace, config)
      if (!gated) continue
      const current = part.result
      if (isRecord(current) && current.type === "text" && typeof current.value === "string" && current.value.startsWith("[withheld by local-only-tools")) continue
      part.result = withheldValue(effectiveName(part.name, namespace))
      redacted++
    }
  }
  return redacted
}

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export function scrubInstructionText(text: string, config: GateConfig): string {
  let result = text
  for (const server of config.mcpServers) {
    const pattern = new RegExp(`[ \\t]*<server name="${escape(server)}">[\\s\\S]*?</server>\\r?\\n?`, "gi")
    result = result.replace(pattern, "")
  }
  return result
}

export function scrubSystem(system: unknown[], config: GateConfig): number {
  let changed = 0
  for (const part of system) {
    if (!isRecord(part) || typeof part.text !== "string") continue
    const next = scrubInstructionText(part.text, config)
    if (next !== part.text) {
      part.text = next
      changed++
    }
  }
  return changed
}

export function hideTools(tools: Record<string, unknown>, config: GateConfig): string[] {
  const hidden: string[] = []
  for (const name of Object.keys(tools)) {
    if (isGatedName(name, config)) {
      delete tools[name]
      hidden.push(name)
    }
  }
  return hidden
}
