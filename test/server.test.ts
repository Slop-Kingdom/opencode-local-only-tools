import { test } from "node:test"
import assert from "node:assert/strict"
import plugin, { checkCall, createState, guardRequest } from "../server.ts"
import { DEFAULT_CONFIG, mergeConfig } from "../src/config.ts"

const config = mergeConfig(DEFAULT_CONFIG, { mcpServers: ["github"], tools: ["session_search"] })

const endpoints: Record<string, string | undefined> = {
  "llama-cpp": "http://127.0.0.1:8080/v1",
  anthropic: undefined,
}

function remoteRequest() {
  return {
    sessionID: "ses_remote",
    model: { providerID: "anthropic", id: "claude" },
    system: [{ type: "text", text: '<mcp_instructions>\n  <server name="github">\n    x\n  </server>\n</mcp_instructions>' }],
    tools: { read: {}, github_get_issue: {}, session_search: {} } as Record<string, unknown>,
    messages: [
      { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "session_search", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", id: "c1", name: "session_search", result: { type: "text", value: "old chats" } }] },
    ] as any[],
  }
}

test("a remote request loses gated tools, instructions and outputs", async () => {
  const state = createState(config, async (id) => endpoints[id])
  const request = remoteRequest()
  assert.equal(await guardRequest(state, request, true), false)
  assert.deepEqual(Object.keys(request.tools), ["read"])
  assert.doesNotMatch(request.system[0]!.text, /github/)
  assert.match(request.messages[1].content[0].result.value, /withheld/)
  assert.equal(state.isLocalSession("ses_remote"), false)
})

test("a local request is left untouched", async () => {
  const state = createState(config, async (id) => endpoints[id])
  const request = { ...remoteRequest(), sessionID: "ses_local", model: { providerID: "llama-cpp", id: "qwen" } }
  const before = JSON.stringify(request)
  assert.equal(await guardRequest(state, request, true), true)
  assert.equal(JSON.stringify(request), before)
  assert.equal(state.isLocalSession("ses_local"), true)
})

test("calls are blocked for remote and unknown sessions and allowed for local ones", async () => {
  const state = createState(config, async (id) => endpoints[id])
  await guardRequest(state, remoteRequest(), true)
  await guardRequest(state, { ...remoteRequest(), sessionID: "ses_local", model: { providerID: "llama-cpp", id: "q" } }, true)
  assert.throws(() => checkCall(state, "ses_remote", "github_get_issue", {}), /Blocked by opencode-local-only-tools/)
  assert.throws(() => checkCall(state, "ses_unknown", "session_search", {}), /not a local model/)
  assert.doesNotThrow(() => checkCall(state, "ses_local", "github_get_issue", {}))
  assert.doesNotThrow(() => checkCall(state, "ses_remote", "read", {}))
})

test("blocking can be turned off", () => {
  const state = createState(mergeConfig(config, { blockRemoteCalls: false }), async () => undefined)
  assert.doesNotThrow(() => checkCall(state, "ses_x", "github_get_issue", {}))
})

test("provider endpoints are cached and lookup failures count as remote", async () => {
  let calls = 0
  let clock = 0
  const state = createState(
    config,
    async (id) => {
      calls++
      if (id === "broken") throw new Error("down")
      return endpoints[id]
    },
    () => clock,
  )
  await state.decide({ providerID: "llama-cpp", id: "a" })
  await state.decide({ providerID: "llama-cpp", id: "b" })
  assert.equal(calls, 1)
  clock += 60_000
  await state.decide({ providerID: "llama-cpp", id: "a" })
  assert.equal(calls, 2)
  assert.equal(await state.decide({ providerID: "broken", id: "x" }), false)
})

test("setup registers request hooks and a call guard, and disposes them", async () => {
  const hooks: string[] = []
  let disposed = 0
  const registration = { dispose: async () => { disposed++ } }
  const ctx = {
    options: { mcpServers: ["github"] },
    provider: { get: async () => ({ data: { settings: { baseURL: "http://127.0.0.1:8080/v1" } } }) },
    session: { hook: async (name: string) => { hooks.push(name); return registration } },
    tool: { hook: async (name: string) => { hooks.push(`tool.${name}`); return registration } },
  }
  const cleanup = await plugin.setup(ctx as never)
  assert.deepEqual(hooks, ["context", "compaction", "generate", "title", "tool.execute.before"])
  await (cleanup as () => Promise<void>)()
  assert.equal(disposed, 5)
})

test("setup does nothing when nothing is gated", async () => {
  let called = false
  const ctx = {
    options: {},
    session: { hook: async () => { called = true; return { dispose: async () => {} } } },
    tool: { hook: async () => { called = true; return { dispose: async () => {} } } },
  }
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = "/nonexistent-config-root"
  try {
    assert.equal(await plugin.setup(ctx as never), undefined)
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
  }
  assert.equal(called, false)
})
