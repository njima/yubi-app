// Run with: node --test checks/check-public-safety.test.mjs
// Fake values are built at run time so that none are stored in this repository.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("check-public-safety.mjs", import.meta.url)
);
const hook = fileURLToPath(new URL("../.husky/pre-commit", import.meta.url));
const NOREPLY = "someone@users.noreply.github.com";

const fakeKey = ["-----BEGIN", "OPENSSH PRIVATE", "KEY-----"].join(" ");
const fakeToken = `ghp${"_"}${"A".repeat(36)}`;
const fakeHome = ["", "Users", "fakeperson", "work"].join("/");
const fakeUrl = `postgres://admin:${"x".repeat(12)}@db.example.com/app`;

function setup(t, email = NOREPLY) {
  const cwd = mkdtempSync(path.join(tmpdir(), "public-safety-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // Ignore the caller's git configuration and any variables set by a hook.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))
  );
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: NOREPLY,
  });
  const git = (...args) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" });
  const add = (file, content) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), content);
    git("add", "-f", "--", file);
  };
  const check = (...args) => {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd,
      env,
      encoding: "utf8",
    });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  git("init", "-q");
  return { add, check, cwd, env, git };
}

const blocked = [
  ["private key", "a.txt", `x\n${fakeKey}\n`, "a.txt:2 private-key", fakeKey],
  ["token", "b.ts", `\n\nconst t = "${fakeToken}";`, "b.ts:3 token", fakeToken],
  ["credentialed URL", "c.md", fakeUrl, "c.md:1 credential-url", fakeUrl],
  ["home path", "d.log", `at ${fakeHome}/x`, "d.log:1 home-path", fakeHome],
  [".env file", "backend/.env", "A=1\n", "backend/.env (path) env-file"],
  [
    ".env variant",
    ".env.production",
    "A=1\n",
    ".env.production (path) env-file",
  ],
  ["key file", "server.pem", "A\n", "server.pem (path) key-file"],
  [
    "UTF-16 text",
    "e.txt",
    Buffer.from(fakeToken, "utf16le"),
    "e.txt:1 token",
    fakeToken,
  ],
];

for (const [name, file, content, expected, secret] of blocked) {
  test(`blocks ${name} without printing it`, (t) => {
    const repo = setup(t);
    repo.add(file, content);
    const { status, output } = repo.check();
    assert.equal(status, 1, output);
    assert.ok(output.includes(expected), output);
    if (secret) assert.ok(!output.includes(secret));
  });
}

test("passes normal changes and documented placeholders", (t) => {
  const repo = setup(t);
  repo.add("backend/.env.example", "DB_PASSWORD=postgres\n");
  repo.add("frontend/.env.sample", "AUTH_SECRET=\n");
  repo.add(
    "README.md",
    [
      "/Users/<name>/work /home/appuser",
      "postgres://user:pass@localhost/db postgres://$U:$P@$H/db",
      "https://example.com/home/page",
    ].join("\n")
  );
  const { status, output } = repo.check();
  assert.equal(status, 0, output);
});

test("checks staged content, not the working tree", (t) => {
  const repo = setup(t);
  repo.add("a.txt", fakeToken);
  writeFileSync(path.join(repo.cwd, "a.txt"), "clean\n");
  assert.equal(repo.check().status, 1);
  repo.add("a.txt", "clean\n");
  writeFileSync(path.join(repo.cwd, "a.txt"), fakeToken);
  assert.equal(repo.check().status, 0);
});

test("allows deleting a file that contains a secret", (t) => {
  const repo = setup(t);
  repo.add("a.txt", fakeToken);
  repo.git("commit", "-qm", "base");
  repo.git("rm", "-q", "a.txt");
  const { status, output } = repo.check();
  assert.equal(status, 0, output);
});

test("blocks a non-noreply author without printing the address", (t) => {
  const email = ["person", "example.com"].join("@");
  const repo = setup(t, email);
  repo.add("a.txt", "ok\n");
  const { status, output } = repo.check();
  assert.equal(status, 1);
  assert.match(output, /author email.*non-noreply-email/);
  assert.ok(!output.includes(email));
});

test("range finds a secret that a later commit removed", (t) => {
  const repo = setup(t);
  repo.add("a.txt", "ok\n");
  repo.git("commit", "-qm", "base");
  const base = repo.git("rev-parse", "HEAD").trim();
  repo.add("a.txt", fakeToken);
  repo.git("commit", "-qm", "leak");
  repo.add("a.txt", "ok\n");
  repo.git("commit", "-qm", "clean up");
  assert.equal(repo.check("--all").status, 0);
  const { status, output } = repo.check("--range", `${base}..HEAD`);
  assert.equal(status, 1, output);
  assert.match(output, /a\.txt:1 token/);
});

test("range checks commit messages and merge commits", (t) => {
  const repo = setup(t);
  repo.add("a.txt", "ok\n");
  repo.git("commit", "-qm", "base");
  repo.git("branch", "side");
  repo.add("b.txt", "ok\n");
  repo.git("commit", "-qm", `log from ${fakeHome}`);
  repo.git("checkout", "-q", "side");
  repo.add("c.txt", "ok\n");
  repo.git("commit", "-qm", "side");
  repo.git("merge", "-q", "--no-commit", "-");
  repo.add("d.txt", fakeToken);
  repo.git("commit", "-qm", "merge");
  const { status, output } = repo.check("--range", "side~1..side");
  assert.equal(status, 1, output);
  assert.match(output, /\(commit message\):1 home-path/);
  assert.match(output, /d\.txt:1 token/);
});

test("fails closed on bad arguments", (t) => {
  assert.equal(setup(t).check("--range", "nonsense..HEAD").status, 2);
  assert.equal(setup(t).check("--unknown").status, 2);
});

// Checks one file and returns the reported findings without the header lines.
function findings(t, file, content) {
  const repo = setup(t);
  repo.add(file, content);
  const { status, output } = repo.check();
  const lines = output.split("\n").filter((line) => line.startsWith("  "));
  assert.equal(status, lines.length > 0 ? 1 : 0, output);
  return lines.map((line) => line.trim());
}

const url = (password) => `postgres://admin:${password}@db.example.com/app`;

test("credential-url allows only values that are entirely a placeholder", (t) => {
  const allowed = [
    "$DB_PASSWORD",
    "$$DB_PASSWORD",
    "${DB_PASSWORD}",
    "${DB_PASSWORD:-postgres}",
    "<password>",
    "{password}",
    "%s",
    "%v",
  ];
  assert.deepEqual(findings(t, "ok.md", allowed.map(url).join("\n")), []);

  const real = [
    "$tr0ngPw9x",
    "$$tr0ngPw9x",
    "$db_password",
    "$tr0ng!value",
    "$$tr0ng!value",
    "$${DB_PASSWORD:-hunter2}",
    "$VAR-suffix",
    "<abc",
    "<a>b",
    "{abc",
    "{a}b",
    "${A}b",
    "${DB_PASSWORD:-hunter2}",
    "%sx",
  ];
  assert.deepEqual(
    findings(t, "bad.md", real.map(url).join("\n")),
    real.map((_, i) => `bad.md:${i + 1} credential-url`)
  );
});

test("env templates block real values of secret-like keys", (t) => {
  const value = "Zm9vYmFy".repeat(3);
  const lines = [
    `AUTH_SECRET=${value}`,
    `export DB_PASSWORD="${value}"`,
    `# S3_ACCESS_KEY_ID=${value}`,
    `GITHUB_TOKEN = '${value}' # note`,
    `MAPS_API_KEY=${value}`,
    `JWT_PRIVATE_KEY="`,
    `auth_secret=$${value}!`,
  ];
  for (const file of ["backend/.env.example", ".env.local.sample"]) {
    const repo = setup(t);
    repo.add(file, lines.join("\r\n"));
    const { status, output } = repo.check();
    assert.equal(status, 1);
    lines.forEach((_, i) =>
      assert.ok(output.includes(`${file}:${i + 1} env-template-secret`), output)
    );
    assert.ok(!output.includes(value));
  }
});

test("env templates allow placeholders, defaults, and other keys", (t) => {
  const lines = [
    "AUTH_SECRET=",
    'AUTH_SECRET=""',
    "AUTH_SECRET= # generate with: npx auth secret",
    "AUTH_SECRET=<generate-me>",
    "DB_PASSWORD=postgres",
    "DB_PASSWORD=changeme # local only",
    "API_TOKEN=${API_TOKEN}",
    "# Must match AUTH_SECRET when set.",
    "APP_NAME=yubi-app-backend",
  ];
  assert.deepEqual(findings(t, ".env.example", lines.join("\n")), []);
  // The rule is limited to templates.
  assert.deepEqual(findings(t, "a.sh", "TOKEN=abcdef\n"), []);
});

test("checks paths and hides the segments that match", (t) => {
  assert.deepEqual(findings(t, `logs/${fakeToken}.txt`, "ok\n"), [
    "logs/[hidden] (path) token",
  ]);
  assert.deepEqual(findings(t, `${fakeHome.slice(1)}/a.txt`, "ok\n"), [
    "[hidden]/[hidden]/work/a.txt (path) home-path",
  ]);
  // The path stays hidden in findings from other rules too.
  assert.deepEqual(findings(t, `${fakeToken}/a.pem`, fakeKey), [
    "[hidden]/a.pem (path) key-file",
    "[hidden]/a.pem (path) token",
    "[hidden]/a.pem:1 private-key",
  ]);
  assert.deepEqual(findings(t, "src/app/(app)/home/page.tsx", "ok\n"), []);
});

test("range hides matched path segments", (t) => {
  const repo = setup(t);
  repo.add("a.txt", "ok\n");
  repo.git("commit", "-qm", "base");
  repo.add(`${fakeToken}.txt`, "ok\n");
  repo.git("commit", "-qm", "leak");
  const { status, output } = repo.check("--range", "HEAD~1..HEAD");
  assert.equal(status, 1);
  assert.match(output, /\[hidden\] \(path\) token/);
  assert.ok(!output.includes(fakeToken));
});

test("home-path covers compiler flags and skips web URLs", (t) => {
  const home = ["", "home", "fakeperson", "x"].join("/");
  const bad = [
    `-I${home}`,
    `gcc -L${home}`,
    `-isystem${home}`,
    `--prefix=${home}`,
    `-I${fakeHome}`,
    `file://${home}`,
    `file://${fakeHome}`,
    `https://example.com/open?path=${fakeHome}`,
    `https://example.com ${fakeHome}`,
  ];
  assert.deepEqual(
    findings(t, "bad.txt", bad.join("\n")),
    bad.map((_, i) => `bad.txt:${i + 1} home-path`)
  );
  const ok = [
    "https://example.com/Users/profile",
    "http://localhost:3000/Users/profile",
    "https://example.com/home/page",
    "import x from 'src/home/page'",
    "my-app/home/page",
  ];
  assert.deepEqual(findings(t, "ok.txt", ok.join("\n")), []);
});

function setupHook(t) {
  const repo = setup(t);
  for (const dir of ["checks", ".husky"]) mkdirSync(path.join(repo.cwd, dir));
  copyFileSync(script, path.join(repo.cwd, "checks/check-public-safety.mjs"));
  copyFileSync(hook, path.join(repo.cwd, ".husky/pre-commit"));
  repo.git("config", "core.hooksPath", ".husky");
  const commit = () => {
    const result = spawnSync("git", ["commit", "-m", "test"], {
      cwd: repo.cwd,
      env: repo.env,
      encoding: "utf8",
    });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  return { ...repo, commit };
}

test("hook checks what lint-staged re-staged", (t) => {
  const repo = setupHook(t);
  const bin = path.join(repo.cwd, "frontend/node_modules/.bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    path.join(bin, "lint-staged"),
    `#!/bin/sh\necho '${fakeToken}' > a.txt\ngit add -- a.txt\n`,
    { mode: 0o755 }
  );
  repo.add("frontend/a.txt", "ok\n");
  const { status, output } = repo.commit();
  assert.equal(status, 1, output);
  assert.match(output, /frontend\/a\.txt:1 token/);
});

test("hook runs the check without lint-staged", (t) => {
  const repo = setupHook(t);
  repo.add("a.txt", fakeToken);
  const rejected = repo.commit();
  assert.equal(rejected.status, 1, rejected.output);
  assert.match(rejected.output, /skipping lint-staged/);
  assert.match(rejected.output, /a\.txt:1 token/);
  repo.add("a.txt", "ok\n");
  const { status, output } = repo.commit();
  assert.equal(status, 0, output);
});
