import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DEFAULT_CONFIG, loadConfig, mergeConfig } from "../src/config.ts"
import {
  blockReason,
  codeTouchesGated,
  effectiveName,
  hideTools,
  isGatedName,
  redactMessages,
  scrubSystem,
} from "../src/gate.ts"

const config = mergeConfig(DEFAULT_CONFIG, {
  mcpServers: ["github", "mail.box"],
  tools: ["session_search", "notes_*"],
})

test("config validation rejects wrong types and unknown network classes", () => {
  assert.throws(() => mergeConfig(DEFAULT_CONFIG, { mcpServers: "github" }), /array of strings/)
  assert.throws(() => mergeConfig(DEFAULT_CONFIG, { hideFromRemote: "yes" }), /true or false/)
  assert.throws(() => mergeConfig(DEFAULT_CONFIG, { local: { networks: ["internet"] } }), /loopback/)
  assert.deepEqual(mergeConfig(DEFAULT_CONFIG, undefined), DEFAULT_CONFIG)
})

test("options override the config file", () => {
  const dir = mkdtempSync(join(tmpdir(), "lot-"))
  const file = join(dir, "local-only-tools.json")
  writeFileSync(file, JSON.stringify({ mcpServers: ["github"], hideFromRemote: false }))
  const loaded = loadConfig({ hideFromRemote: true }, file)
  assert.deepEqual(loaded.mcpServers, ["github"])
  assert.equal(loaded.hideFromRemote, true)
  writeFileSync(file, "{ nope")
  assert.throws(() => loadConfig(undefined, file), /not valid JSON/)
})

test("MCP server tools and glob tools are gated, others are not", () => {
  assert.equal(effectiveName("create issue", "github"), "github_create_issue")
  assert.equal(effectiveName("send", "mail.box"), "mail_box_send")
  assert.ok(isGatedName("github_create_issue", config))
  assert.ok(isGatedName("mail_box_send", config))
  assert.ok(isGatedName("session_search", config))
  assert.ok(isGatedName("notes_read", config))
  assert.ok(!isGatedName("read", config))
  assert.ok(!isGatedName("my_github_helper", config))
})

test("hideTools removes only gated tools", () => {
  const tools: Record<string, unknown> = { read: {}, github_get_issue: {}, session_search: {}, shell: {} }
  assert.deepEqual(hideTools(tools, config).sort(), ["github_get_issue", "session_search"])
  assert.deepEqual(Object.keys(tools).sort(), ["read", "shell"])
})

test("blockReason covers direct calls, MCP resources and code mode", () => {
  assert.match(blockReason("github_get_issue", {}, config)!, /local models/)
  assert.match(blockReason("opencode_read_mcp_resource", { server: "github", uri: "x" }, config)!, /github/)
  assert.equal(blockReason("opencode_read_mcp_resource", { server: "docs", uri: "x" }, config), undefined)
  assert.match(blockReason("opencode_list_mcp_resources", {}, config)!, /specific server/)
  assert.equal(blockReason("opencode_list_mcp_resources", { server: "docs" }, config), undefined)
  assert.match(blockReason("execute", { code: "await tools.github.get_issue({ n: 1 })" }, config)!, /code calls/)
  assert.match(blockReason("execute", { code: 'await tools["github"].list()' }, config)!, /code calls/)
  assert.equal(blockReason("execute", { code: "await tools.docs.search({ q: 'github' })" }, config), undefined)
  assert.equal(blockReason("read", { path: "x" }, config), undefined)
})

test("codeTouchesGated finds glob tools by name", () => {
  assert.ok(codeTouchesGated({ code: "const r = await session_search({ q })" }, config))
  assert.ok(!codeTouchesGated({ code: "const r = await search({ q })" }, config))
})

test("redactMessages withholds gated results, keeps call pairs, and is idempotent", () => {
  const messages: any[] = [
    { role: "user", content: [{ type: "text", text: "check my mail and the repo" }] },
    {
      role: "assistant",
      content: [
        { type: "tool-call", id: "c1", name: "get_issue", namespace: "github", input: {} },
        { type: "tool-call", id: "c2", name: "read", input: { path: "a" } },
        { type: "tool-call", id: "c3", name: "execute", input: { code: "await tools.github.list()" } },
        { type: "tool-call", id: "c4", name: "execute", input: { code: "1 + 1" } },
      ],
    },
    {
      role: "tool",
      content: [
        { type: "tool-result", id: "c1", name: "get_issue", namespace: "github", result: { type: "json", value: { secret: 1 } } },
        { type: "tool-result", id: "c2", name: "read", result: { type: "text", value: "file body" } },
        { type: "tool-result", id: "c3", name: "execute", result: { type: "text", value: "issue list" } },
        { type: "tool-result", id: "c4", name: "execute", result: { type: "text", value: "2" } },
      ],
    },
  ]
  assert.equal(redactMessages(messages, config), 2)
  const results = messages[2].content
  assert.match(results[0].result.value, /withheld.*github_get_issue/)
  assert.equal(results[1].result.value, "file body")
  assert.match(results[2].result.value, /withheld/)
  assert.equal(results[3].result.value, "2")
  assert.equal(messages[1].content[0].type, "tool-call")
  assert.equal(redactMessages(messages, config), 0)
})

test("scrubSystem removes instructions of gated servers only", () => {
  const system: any[] = [
    {
      type: "text",
      text: [
        "<mcp_instructions>",
        '  <server name="github">',
        "    Use the GitHub tools for issues.",
        "  </server>",
        '  <server name="docs">',
        "    Search the docs.",
        "  </server>",
        "</mcp_instructions>",
      ].join("\n"),
    },
    { type: "text", text: "unrelated" },
  ]
  assert.equal(scrubSystem(system, config), 1)
  assert.doesNotMatch(system[0].text, /github/i)
  assert.match(system[0].text, /<server name="docs">/)
  assert.equal(system[1].text, "unrelated")
})
