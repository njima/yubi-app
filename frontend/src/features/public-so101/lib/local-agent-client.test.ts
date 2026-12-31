import {
  DEFAULT_LOCAL_AGENT_BASE_URL,
  buildLocalAgentUrl,
  checkLocalAgentHealth,
  normalizeLocalAgentHealth,
  type LocalAgentHealthResponse,
} from "./local-agent-client";

const successfulHealth: LocalAgentHealthResponse = {
  ok: true,
  name: "lelab",
  version: "0.1.0",
  robotType: "so101",
  capabilities: ["health", "motor_check"],
};

const unsupportedHealth: LocalAgentHealthResponse = {
  ok: true,
  name: "lelab",
  version: "0.1.0",
  robotType: "unknown",
  capabilities: ["health"],
};

const unavailableHealth: LocalAgentHealthResponse = {
  ok: false,
  name: "lelab",
  version: "0.1.0",
  robotType: "so101",
  capabilities: ["health"],
};

if (DEFAULT_LOCAL_AGENT_BASE_URL !== "http://127.0.0.1:32101") {
  throw new Error("unexpected default local agent URL");
}

if (
  buildLocalAgentUrl("http://127.0.0.1:32101/", "/health").toString() !==
  "http://127.0.0.1:32101/health"
) {
  throw new Error("local agent URL builder should normalize slashes");
}

if (normalizeLocalAgentHealth(successfulHealth).status !== "available") {
  throw new Error("SO101 health response should be available");
}

if (normalizeLocalAgentHealth(unsupportedHealth).status !== "unsupported") {
  throw new Error("non-SO101 health response should be unsupported");
}

if (normalizeLocalAgentHealth(unavailableHealth).status !== "unavailable") {
  throw new Error("ok=false health response should be unavailable");
}

if (
  normalizeLocalAgentHealth({ ...successfulHealth, ok: "false" }).status !==
  "unavailable"
) {
  throw new Error("non-boolean ok should be unavailable");
}

const malformedHealth = normalizeLocalAgentHealth({
  ok: true,
  name: {},
  version: 1,
  robotType: "so101",
  capabilities: ["health", 1],
});
if (
  malformedHealth.name !== "local-agent" ||
  malformedHealth.version !== "unknown" ||
  malformedHealth.capabilities.join() !== "health"
) {
  throw new Error("malformed health fields should fall back to safe values");
}

if (normalizeLocalAgentHealth(null).status !== "unavailable") {
  throw new Error("non-object health response should be unavailable");
}

async function testHealthRequests() {
  const invalidJson = await checkLocalAgentHealth({
    fetcher: async () => new Response("<html></html>", { status: 200 }),
  });
  if (
    invalidJson.status !== "unavailable" ||
    invalidJson.message !== "Local agent response was not valid."
  ) {
    throw new Error("invalid JSON should be reported as an invalid response");
  }

  const bodyTimeout = await checkLocalAgentHealth({
    timeoutMs: 10,
    fetcher: async (_input, init) => {
      const signal = init?.signal;
      const body = new ReadableStream({
        start(controller) {
          signal?.addEventListener("abort", () =>
            controller.error(signal.reason)
          );
        },
      });
      return new Response(body, { status: 200 });
    },
  });
  if (bodyTimeout.status !== "timeout") {
    throw new Error("timeout while reading the body should be a timeout");
  }

  const unreachable = await checkLocalAgentHealth({
    fetcher: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  if (unreachable.message !== "Local agent is not reachable.") {
    throw new Error("network failure should be reported as not reachable");
  }
}

void testHealthRequests();
