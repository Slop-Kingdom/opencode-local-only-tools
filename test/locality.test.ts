import { test } from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_CONFIG, mergeConfig } from "../src/config.ts"
import { classifyEndpoint, classifyHost, globToRegExp, isLocalModel } from "../src/locality.ts"

test("loopback hosts", () => {
  for (const host of ["localhost", "api.localhost", "127.0.0.1", "127.8.9.10", "0.0.0.0", "::1", "[::1]", "::ffff:127.0.0.1"]) {
    assert.equal(classifyHost(host), "loopback", host)
  }
})

test("private network hosts", () => {
  for (const host of ["10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.20", "169.254.3.4", "100.100.1.1", "fd12:3456::1", "fe80::1", "gpu-box", "gpu-box.lan", "nas.local", "router.home.arpa", "llm.internal"]) {
    assert.equal(classifyHost(host), "private", host)
  }
})

test("remote hosts", () => {
  for (const host of ["api.openai.com", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:db8::1", "openrouter.ai", ""]) {
    assert.equal(classifyHost(host), "remote", host)
  }
})

test("endpoints are classified by URL host and bad URLs are remote", () => {
  assert.equal(classifyEndpoint("http://127.0.0.1:8080/v1"), "loopback")
  assert.equal(classifyEndpoint("http://192.168.0.10:11434"), "private")
  assert.equal(classifyEndpoint("https://api.anthropic.com/v1"), "remote")
  assert.equal(classifyEndpoint("not a url"), "remote")
  assert.equal(classifyEndpoint(undefined), "remote")
  assert.equal(classifyEndpoint(""), "remote")
})

test("globs match whole names, case-insensitively", () => {
  assert.ok(globToRegExp("github_*").test("GitHub_create_issue"))
  assert.ok(!globToRegExp("github_*").test("my_github_tool"))
  assert.ok(globToRegExp("session_search").test("session_search"))
  assert.ok(globToRegExp("a?c").test("abc"))
  assert.ok(!globToRegExp("a.c").test("abc"))
})

test("local decision order: model globs, remote providers, local providers, then endpoint", () => {
  const config = mergeConfig(DEFAULT_CONFIG, {
    mcpServers: ["github"],
    local: { providers: ["llama-cpp"], remoteProviders: ["corp-proxy"], models: ["openrouter/my-selfhosted-*"] },
  })
  assert.equal(isLocalModel({ providerID: "openrouter", id: "my-selfhosted-7b" }, "https://openrouter.ai/api", config), true)
  assert.equal(isLocalModel({ providerID: "corp-proxy", id: "x" }, "http://10.0.0.2", config), false)
  assert.equal(isLocalModel({ providerID: "llama-cpp", id: "qwen" }, undefined, config), true)
  assert.equal(isLocalModel({ providerID: "ollama", id: "llama3" }, "http://127.0.0.1:11434/v1", config), true)
  assert.equal(isLocalModel({ providerID: "lan", id: "m" }, "http://192.168.1.5:8080/v1", config), true)
  assert.equal(isLocalModel({ providerID: "anthropic", id: "claude" }, undefined, config), false)
  assert.equal(isLocalModel(undefined, undefined, config), false)
})

test("restricting networks to loopback makes LAN endpoints remote", () => {
  const config = mergeConfig(DEFAULT_CONFIG, { local: { networks: ["loopback"] } })
  assert.equal(isLocalModel({ providerID: "lan", id: "m" }, "http://192.168.1.5:8080/v1", config), false)
  assert.equal(isLocalModel({ providerID: "lo", id: "m" }, "http://localhost:8080/v1", config), true)
})
