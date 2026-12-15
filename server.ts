import type { Plugin } from "@opencode/plugin"
import { loadConfig, type GateConfig } from "./src/config.ts"
import { blockReason, hideTools, redactMessages, scrubSystem } from "./src/gate.ts"
import { isLocalModel, type ModelRef } from "./src/locality.ts"

export const PLUGIN_ID = "opencode-local-only-tools"

const PROVIDER_TTL_MS = 30_000
const MAX_SESSIONS = 1_000

type ProviderLookup = (providerID: string) => Promise<unknown>

export interface GateState {
  readonly config: GateConfig
  decide(model: ModelRef | undefined): Promise<boolean>
  remember(sessionID: string, local: boolean): void
  isLocalSession(sessionID: string): boolean | undefined
}

export function createState(config: GateConfig, lookup: ProviderLookup, now: () => number = Date.now): GateState {
  const endpoints = new Map<string, { at: number; baseURL: unknown }>()
  const sessions = new Map<string, boolean>()
  const baseURLOf = async (providerID: string): Promise<unknown> => {
    const cached = endpoints.get(providerID)
    if (cached !== undefined && now() - cached.at < PROVIDER_TTL_MS) return cached.baseURL
    let baseURL: unknown
    try {
      baseURL = await lookup(providerID)
    } catch {
      baseURL = undefined
    }
    endpoints.set(providerID, { at: now(), baseURL })
    return baseURL
  }
  return {
    config,
    async decide(model) {
      if (model === undefined) return false
      return isLocalModel(model, await baseURLOf(model.providerID), config)
    },
    remember(sessionID, local) {
      sessions.delete(sessionID)
      sessions.set(sessionID, local)
      if (sessions.size > MAX_SESSIONS) {
        const oldest = sessions.keys().next().value
        if (oldest !== undefined) sessions.delete(oldest)
      }
    },
    isLocalSession(sessionID) {
      return sessions.get(sessionID)
    },
  }
}

interface RequestLike {
  sessionID: string
  model: ModelRef
  system?: unknown[]
  messages?: unknown[]
  tools?: Record<string, unknown>
}

export async function guardRequest(state: GateState, request: RequestLike, remember: boolean): Promise<boolean> {
  const local = await state.decide(request.model)
  if (remember) state.remember(String(request.sessionID), local)
  if (local) return true
  const { config } = state
  if (config.hideFromRemote && request.tools !== undefined) hideTools(request.tools, config)
  if (config.scrubInstructions && Array.isArray(request.system)) scrubSystem(request.system, config)
  if (config.redactHistoryForRemote && Array.isArray(request.messages)) redactMessages(request.messages, config)
  return false
}

export function checkCall(state: GateState, sessionID: string, tool: string, input: unknown): void {
  if (!state.config.blockRemoteCalls) return
  const reason = blockReason(tool, input, state.config)
  if (reason === undefined) return
  if (state.isLocalSession(sessionID) === true) return
  throw new Error(`Blocked by ${PLUGIN_ID}: ${reason}. The current model is not a local model.`)
}

const plugin: Plugin.Plugin = {
  id: PLUGIN_ID,
  async setup(ctx) {
    const config = loadConfig(ctx.options)
    if (!config.enabled || (config.mcpServers.length === 0 && config.tools.length === 0)) return
    const state = createState(config, async (providerID) => {
      const provider = await ctx.provider.get({ providerID })
      const settings = provider?.data?.settings as Record<string, unknown> | undefined
      return settings?.baseURL
    })
    const registrations = [
      await ctx.session.hook("context", async (event) => {
        await guardRequest(state, event as unknown as RequestLike, true)
      }),
      await ctx.session.hook("compaction", async (event) => {
        await guardRequest(state, event as unknown as RequestLike, false)
      }),
      await ctx.session.hook("generate", async (event) => {
        await guardRequest(state, event as unknown as RequestLike, false)
      }),
      await ctx.session.hook("title", async (event) => {
        await guardRequest(state, event as unknown as RequestLike, false)
      }),
      await ctx.tool.hook("execute.before", async (event) => {
        checkCall(state, String(event.sessionID), event.tool, event.input)
      }),
    ]
    return async () => {
      for (const registration of registrations.reverse()) await registration.dispose()
    }
  },
}

export default plugin
