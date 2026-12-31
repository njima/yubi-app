#!/usr/bin/env node
// Blocks secrets and personal information from entering this public repository.
//
//   node checks/check-public-safety.mjs                 staged content (pre-commit)
//   node checks/check-public-safety.mjs --all           every file in the index
//   node checks/check-public-safety.mjs --range A..B    every commit in a range (CI)
//
// Findings show the file, line, and rule name. The matched text is never printed,
// and path segments that match a content rule are shown as [hidden].
import { execFileSync } from "node:child_process";

const TOKENS = [
  /\bgh[pousr]_[A-Za-z0-9]{36,}/g, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{60,}/g, // GitHub fine-grained
  /\bglpat-[\w-]{20,}/g, // GitLab
  /\b(?:AKIA|ASIA)(?![A-Z0-9]{9}EXAMPLE\b)[A-Z0-9]{16}\b/g, // AWS (documented EXAMPLE keys pass)
  /\bAIza[\w-]{35}/g, // Google API key
  /\bGOCSPX-[\w-]{20,}/g, // Google OAuth client secret
  /\bya29\.[\w-]{20,}/g, // Google access token
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bxapp-[A-Za-z0-9-]{20,}/g, // Slack app
  /hooks\.slack\.com\/services\/T\w+\/B\w+\/\w+/g, // Slack webhook
  /\bsk-(?:ant|proj|svcacct|admin)-[\w-]{20,}/g, // Anthropic, OpenAI
  /\bsk-[A-Za-z0-9]{40,}/g, // OpenAI legacy
  /\b[rs]k_live_[A-Za-z0-9]{20,}/g, // Stripe
  /\bnpm_[A-Za-z0-9]{36}/g, // npm
  /\bhf_[A-Za-z0-9]{30,}/g, // Hugging Face
  /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{20,}/g, // JWT
];

// Exact placeholder values and local development defaults only.
const PLACEHOLDER_PASSWORDS = new Set([
  "change-me",
  "changeme",
  "example",
  "pass",
  "password",
  "placeholder",
  "postgres",
]);
// The whole value must be a variable or a slot: $VAR, ${...}, <...>, {name}, %s, %v.
// Makefiles and Compose files write $$ for a literal $.
// Bare names must be upper case, or a password such as "$" plus letters would pass.
const PLACEHOLDER_SYNTAX =
  /^(?:\${1,2}[A-Z_][A-Z0-9_]*|\${1,2}\{[^{}]+\}|<[^<>]+>|\{[A-Za-z_]\w*\}|%[sv])$/;

function isPlaceholder(value) {
  // ${VAR:-default} publishes its default, so the default must be a placeholder.
  const fallback = value.match(/^\${1,2}\{\w+:?[-=]([^{}]*)\}$/);
  if (fallback) return fallback[1] === "" || isPlaceholder(fallback[1]);
  return (
    PLACEHOLDER_SYNTAX.test(value) ||
    PLACEHOLDER_PASSWORDS.has(value.toLowerCase())
  );
}

const PLACEHOLDER_USERS = new Set([
  "example",
  "me",
  "user",
  "username",
  "you",
  "your-name",
  "your-username",
  // Shared or container accounts, not people.
  "app",
  "appuser",
  "node",
  "nonroot",
  "runner",
  "shared",
  "ubuntu",
  "vscode",
]);

const CONTENT_RULES = [
  {
    name: "private-key",
    patterns: [
      /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
      /PuTTY-User-Key-File-\d/g,
    ],
  },
  { name: "token", patterns: TOKENS },
  {
    name: "credential-url",
    patterns: [/\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/"'`]*:([^\s@/"'`]+)@/gi],
    allow: isPlaceholder,
  },
  {
    name: "home-path",
    patterns: [
      // Not directly after a web host: https://example.com/Users/profile
      /\/Users\/(?<!https?:\/\/[\w.-]+(?::\d+)?\/Users\/)([^\s/\\"'`<>$*{}()[\]:;,|]+)/g,
      // Only where a path starts (not src/home/page), or after a compiler flag
      // such as -I or -isystem.
      /\/home\/(?<=(?:^|[^\w.})\]-]|(?<![\w-])--?[A-Za-z]+)\/home\/)([^\s/\\"'`<>$*{}()[\]:;,|]+)/g,
      /\b[A-Z]:[\\/]+Users[\\/]+([^\s/\\"'`<>$*%{}()[\]:;,|]+)/gi,
    ],
    allow: (value) =>
      /^\.+$/.test(value) || PLACEHOLDER_USERS.has(value.toLowerCase()),
  },
];

// Applies to env templates only. Commented-out assignments count too.
const TEMPLATE_SECRET_RULE = {
  name: "env-template-secret",
  patterns: [
    /^[ \t#]*(?:export[ \t]+)?\w*(?:SECRET|PASSWORD|TOKEN|API_KEY|PRIVATE_KEY|ACCESS_KEY)\w*[ \t]*=(.*)$/gim,
  ],
  allow: (raw) => {
    const value = raw
      .replace(/\s#.*$/, "")
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2");
    return value === "" || isPlaceholder(value);
  },
};

const ENV_FILE = /^(?:\.env(?:rc|\..+)?|.+\.env)$/i;
const ENV_TEMPLATE = /\.env(?:rc)?(?:\..+)?\.(?:example|sample)$/i;
const KEY_FILE =
  /(?:\.(?:pem|p12|pfx|key|jks|keystore|ppk)|^id_(?:rsa|dsa|ecdsa|ed25519))$/i;

const isNoreply = (email) =>
  /@users\.noreply\.github\.com$/i.test(email) ||
  email.toLowerCase() === "noreply@github.com";

function git(args, input) {
  return execFileSync("git", args, {
    input,
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ["pipe", "pipe", "inherit"],
  });
}

const baseName = (path) => path.split("/").pop();

function findMatches(text, rules) {
  return rules.flatMap(({ name, patterns, allow }) =>
    patterns.flatMap((pattern) =>
      [...text.matchAll(pattern)]
        .filter((match) => !allow?.(match[1]))
        .map((match) => ({
          rule: name,
          start: match.index,
          end: match.index + match[0].length,
        }))
    )
  );
}

// Returns the rules a path breaks, and the path with matched segments hidden.
function scanPath(path) {
  const name = baseName(path);
  const rules = new Set();
  if (ENV_FILE.test(name) && !ENV_TEMPLATE.test(name)) rules.add("env-file");
  if (KEY_FILE.test(name)) rules.add("key-file");

  // The leading slash lets the home-path rule see Users/<name> at the root.
  const matches = findMatches(`/${path}`, CONTENT_RULES);
  for (const { rule } of matches) rules.add(rule);
  let next = 1;
  const segments = path.split("/").map((segment) => {
    const from = next;
    const to = from + segment.length;
    next = to + 1;
    return matches.some(({ start, end }) => start < to && end > from)
      ? "[hidden]"
      : segment;
  });
  return {
    rules: [...rules],
    where: JSON.stringify(segments.join("/")).slice(1, -1),
  };
}

function scanText(text, rules = CONTENT_RULES) {
  const found = new Map();
  for (const { rule, start } of findMatches(text, rules)) {
    const line = text.slice(0, start).split("\n").length;
    found.set(`${line}:${rule}`, { line, rule });
  }
  return [...found.values()].sort((a, b) => a.line - b.line);
}

// Parses `--raw -z --no-renames` output, including combined merge diffs.
function parseRaw(raw) {
  const fields = raw.toString("utf8").split("\0");
  const files = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const parents = fields[i].match(/^:+/)[0].length;
    const columns = fields[i].slice(parents).split(" ");
    files.push({
      mode: columns[parents],
      sha: columns[2 * parents + 1],
      path: fields[i + 1],
    });
  }
  // Skip deletions (mode 000000) and submodules (mode 160000).
  return files.filter(({ mode }) => mode !== "000000" && mode !== "160000");
}

function stagedFiles() {
  return parseRaw(
    git(["diff", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev"])
  );
}

function indexedFiles() {
  return git(["ls-files", "-s", "-z"])
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [meta, path] = entry.split(/\t(.*)/s);
      const [mode, sha] = meta.split(" ");
      return { mode, sha, path };
    })
    .filter(({ mode }) => mode !== "160000");
}

function readBlobs(shas) {
  const blobs = new Map();
  if (shas.length === 0) return blobs;
  const output = git(["cat-file", "--batch"], `${shas.join("\n")}\n`);
  let offset = 0;
  for (const sha of shas) {
    const end = output.indexOf(10, offset);
    const size = Number(output.toString("utf8", offset, end).split(" ")[2]);
    if (!Number.isInteger(size)) throw new Error(`cannot read object ${sha}`);
    // Dropping NUL bytes also covers UTF-16 text and metadata in binaries.
    blobs.set(
      sha,
      output.toString("latin1", end + 1, end + 1 + size).replaceAll("\0", "")
    );
    offset = end + 1 + size + 1;
  }
  return blobs;
}

function scanFiles(files, prefix = "") {
  const blobs = readBlobs([...new Set(files.map(({ sha }) => sha))]);
  return files.flatMap(({ sha, path }) => {
    const { rules: pathRules, where } = scanPath(path);
    const contentRules = ENV_TEMPLATE.test(baseName(path))
      ? [...CONTENT_RULES, TEMPLATE_SECRET_RULE]
      : CONTENT_RULES;
    return [
      ...pathRules.map((rule) => `${prefix}${where} (path) ${rule}`),
      ...scanText(blobs.get(sha), contentRules).map(
        ({ line, rule }) => `${prefix}${where}:${line} ${rule}`
      ),
    ];
  });
}

function checkStaged() {
  const findings = scanFiles(stagedFiles());
  for (const role of ["AUTHOR", "COMMITTER"]) {
    const email = git(["var", `GIT_${role}_IDENT`])
      .toString("utf8")
      .match(/<([^>]*)>/)[1];
    if (!isNoreply(email)) {
      findings.push(`(${role.toLowerCase()} email) non-noreply-email`);
    }
  }
  return findings;
}

function checkRange(range) {
  const commits = git(["rev-list", "--reverse", "--end-of-options", range])
    .toString("utf8")
    .split("\n")
    .filter(Boolean);
  return commits.flatMap((commit) => {
    const short = commit.slice(0, 10);
    const [authorEmail, committerEmail, message] = git([
      "show",
      "-s",
      "--format=%ae%x00%ce%x00%B",
      commit,
    ])
      .toString("utf8")
      .split("\0");
    // These addresses are already public, and contributors may use a work
    // address on purpose, so CI warns where the local hook blocks.
    if (![authorEmail, committerEmail].every(isNoreply)) {
      console.warn(`warning: ${short} (author/committer) non-noreply-email`);
    }
    const files = parseRaw(
      git([
        "diff-tree",
        "--root",
        "--no-commit-id",
        "-r",
        "-c",
        "--raw",
        "-z",
        "--no-renames",
        "--no-abbrev",
        commit,
      ])
    );
    return [
      ...scanText(message).map(
        ({ line, rule }) => `${short} (commit message):${line} ${rule}`
      ),
      ...scanFiles(files, `${short} `),
    ];
  });
}

function main([mode, range, ...rest]) {
  if (mode === undefined) return checkStaged();
  if (mode === "--all" && range === undefined) {
    return scanFiles(indexedFiles());
  }
  if (mode === "--range" && range?.includes("..") && rest.length === 0) {
    return checkRange(range);
  }
  throw new Error(
    "usage: check-public-safety.mjs [--all | --range <base>..<head>]"
  );
}

try {
  const findings = main(process.argv.slice(2));
  if (findings.length > 0) {
    console.error("Public repository safety check failed:");
    for (const finding of findings) console.error(`  ${finding}`);
    console.error(
      "Matched values are hidden. See 'Public Repository Safety' in AGENTS.md."
    );
    process.exitCode = 1;
  }
} catch (error) {
  console.error(
    `Public repository safety check could not run: ${error.message}`
  );
  process.exitCode = 2;
}
