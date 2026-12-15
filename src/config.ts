import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export type NetworkClass = "loopback" | "private"

export interface GateConfig {
  enabled: boolean
  mcpServers: string[]
  tools: string[]
  local: {
    networks: NetworkClass[]
    providers: string[]
    remoteProviders: string[]
    models: string[]
  }
  hideFromRemote: boolean
  blockRemoteCalls: boolean
  redactHistoryForRemote: boolean
  scrubInstructions: boolean
}

export const CONFIG_FILENAME = "local-only-tools.json"

export const DEFAULT_CONFIG: GateConfig = {
  enabled: true,
  mcpServers: [],
  tools: [],
  local: {
    networks: ["loopback", "private"],
    providers: [],
    remoteProviders: [],
    models: [],
  },
  hideFromRemote: true,
  blockRemoteCalls: true,
  redactHistoryForRemote: true,
  scrubInstructions: true,
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const strings = (value: unknown, key: string): string[] | undefined => {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`local-only-tools: "${key}" must be an array of strings`)
  }
  return value.map((item) => item.trim()).filter((item) => item.length > 0)
}

const bool = (value: unknown, key: string): boolean | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== "boolean") throw new Error(`local-only-tools: "${key}" must be true or false`)
  return value
}

const networks = (value: unknown): NetworkClass[] | undefined => {
  const list = strings(value, "local.networks")
  if (list === undefined) return undefined
  for (const item of list) {
    if (item !== "loopback" && item !== "private") {
      throw new Error(`local-only-tools: "local.networks" accepts "loopback" and "private", got "${item}"`)
    }
  }
  return list as NetworkClass[]
}

export function mergeConfig(base: GateConfig, layer: unknown): GateConfig {
  if (layer === undefined || layer === null) return base
  if (!isRecord(layer)) throw new Error("local-only-tools: options must be an object")
  const local = layer.local === undefined ? {} : layer.local
  if (!isRecord(local)) throw new Error('local-only-tools: "local" must be an object')
  return {
    enabled: bool(layer.enabled, "enabled") ?? base.enabled,
    mcpServers: strings(layer.mcpServers, "mcpServers") ?? base.mcpServers,
    tools: strings(layer.tools, "tools") ?? base.tools,
    local: {
      networks: networks(local.networks) ?? base.local.networks,
      providers: strings(local.providers, "local.providers") ?? base.local.providers,
      remoteProviders: strings(local.remoteProviders, "local.remoteProviders") ?? base.local.remoteProviders,
      models: strings(local.models, "local.models") ?? base.local.models,
    },
    hideFromRemote: bool(layer.hideFromRemote, "hideFromRemote") ?? base.hideFromRemote,
    blockRemoteCalls: bool(layer.blockRemoteCalls, "blockRemoteCalls") ?? base.blockRemoteCalls,
    redactHistoryForRemote: bool(layer.redactHistoryForRemote, "redactHistoryForRemote") ?? base.redactHistoryForRemote,
    scrubInstructions: bool(layer.scrubInstructions, "scrubInstructions") ?? base.scrubInstructions,
  }
}

export function configFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.XDG_CONFIG_HOME !== undefined && env.XDG_CONFIG_HOME.length > 0 ? env.XDG_CONFIG_HOME : join(homedir(), ".config")
  return join(root, "opencode", CONFIG_FILENAME)
}

export function readConfigFile(file: string): unknown {
  if (!existsSync(file)) return undefined
  const text = readFileSync(file, "utf8")
  if (text.trim().length === 0) return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`local-only-tools: ${file} is not valid JSON`)
  }
}

export function loadConfig(options: unknown, file = configFilePath()): GateConfig {
  return mergeConfig(mergeConfig(DEFAULT_CONFIG, readConfigFile(file)), options)
}
