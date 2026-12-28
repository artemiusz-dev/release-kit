// Runs release.cjs on throwaway git repositories.
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { bumped, compare, globToRegExp } = require('../release.cjs');

const SCRIPT = path.join(__dirname, '..', 'release.cjs');
const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const git = (dir, ...args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), typeof text === 'string' ? text : `${JSON.stringify(text, null, 2)}\n`);
};
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const commit = (dir, message = 'feat(x): change') => {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
};
const run = (dir, ...args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
};
const passes = (r, pattern) => { assert.equal(r.status, 0, r.out); assert.match(r.out, pattern); };
const fails = (r, pattern) => { assert.equal(r.status, 1, r.out); assert.match(r.out, pattern); };

function makeRepo({ tag = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'release-kit-')));
  made.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 'test@example.com'], ['user.name', 'Test'], ['commit.gpgsign', 'false'],
    ['tag.gpgsign', 'false'], ['core.hooksPath', '/dev/null']]) git(dir, 'config', k, v);
  write(dir, 'release.json', {
    name: 'demo', versionFiles: ['package.json', 'package-lock.json'], shipped: ['src/**'], notShipped: ['**/*.test.js'],
  });
  write(dir, 'src/index.js', 'start');
  write(dir, 'package.json', { name: 'demo', version: '0.3.0', dependencies: { dep: '1.0.0' } });
  write(dir, 'package-lock.json', {
    name: 'demo', version: '0.3.0', lockfileVersion: 3,
    packages: { '': { name: 'demo', version: '0.3.0' }, 'node_modules/dep': { version: '0.3.0' } },
  });
  write(dir, 'CHANGELOG.md', '# Changelog\n\n## 0.3.0 - 2026-11-21\n\n- one\n- two\n\n## 0.2.0 - 2026-11-20\n\n- old\n');
  commit(dir, 'chore(init): start');
  if (tag) git(dir, 'tag', '-a', 'v0.3.0', '-m', 'demo 0.3.0');
  return dir;
}
const describe = (dir) => write(dir, 'CHANGELOG.md', read(dir, 'CHANGELOG.md').replace('\n- \n', '\n- the change\n'));

test('versions bump and compare as numbers', () => {
  assert.deepEqual(['patch', 'minor', 'major'].map((p) => bumped('0.3.4', p)), ['0.3.5', '0.4.0', '1.0.0']);
  assert.ok(compare('0.10.0', '0.9.0') > 0);
});

test('patterns: * stays in a folder, ** crosses folders', () => {
  assert.ok(globToRegExp('src/**').test('src/a/b.js'));
  assert.ok(globToRegExp('**/*.test.js').test('a.test.js'));
  assert.ok(globToRegExp('**/*.test.js').test('src/a/b.test.js'));
  assert.ok(!globToRegExp('src/*').test('src/a/b.js'));
  assert.ok(!globToRegExp('a.js').test('abjs'));
});

test('--prepare writes every version file and the CHANGELOG heading, and commits nothing', () => {
  const dir = makeRepo();
  passes(run(dir, '--prepare', 'minor'), /0\.3\.0 -> 0\.4\.0/);
  const lock = JSON.parse(read(dir, 'package-lock.json'));
  assert.equal(JSON.parse(read(dir, 'package.json')).version, '0.4.0');
  assert.deepEqual([lock.version, lock.packages[''].version, lock.packages['node_modules/dep'].version], ['0.4.0', '0.4.0', '0.3.0']);
  assert.match(read(dir, 'CHANGELOG.md'), /^# Changelog\n\n## 0\.4\.0 - \d{4}-\d\d-\d\d\n[\s\S]*## 0\.3\.0/);
  assert.notEqual(git(dir, 'status', '--porcelain'), '');
  fails(run(dir, '--prepare', '0.1.0'), /not greater/);
  fails(run(dir, '--prepare', 'big'), /takes patch, minor, major/);
});

test('--prepare keeps an Unreleased section on top', () => {
  const dir = makeRepo();
  write(dir, 'CHANGELOG.md', read(dir, 'CHANGELOG.md').replace('## 0.3.0', '## Unreleased\n\n- later\n\n## 0.3.0'));
  passes(run(dir, '--prepare', 'patch'), /0\.3\.1/);
  assert.match(read(dir, 'CHANGELOG.md'), /## Unreleased\n\n- later\n\n## 0\.3\.1[\s\S]*## 0\.3\.0/);
});

test('--prepare works from a subfolder', () => {
  const dir = makeRepo();
  write(dir, 'src/a.js', 'a');
  passes(run(path.join(dir, 'src'), '--prepare', 'patch'), /0\.3\.1/);
});

test('--check-pr: a shipped change needs a version and a described CHANGELOG section', () => {
  const dir = makeRepo();
  const base = git(dir, 'rev-parse', 'HEAD');
  write(dir, 'src/a.js', 'a');
  commit(dir);
  fails(run(dir, '--check-pr', base), /src\/a\.js.*--prepare/s);
  run(dir, '--prepare', 'patch');
  commit(dir);
  fails(run(dir, '--check-pr', base), /section for 0\.3\.1 is empty/);
  describe(dir);
  commit(dir);
  passes(run(dir, '--check-pr', base), /0\.3\.0 -> 0\.3\.1/);
  git(dir, 'tag', 'v0.3.1');
  fails(run(dir, '--check-pr', base), /already exists/);
});

test('--check-pr: docs and tests need no version', () => {
  const dir = makeRepo();
  const base = git(dir, 'rev-parse', 'HEAD');
  write(dir, 'README.md', 'docs');
  write(dir, 'src/a.test.js', 'test');
  commit(dir);
  passes(run(dir, '--check-pr', base), /no release/);
});

test('--check-pr: moving a file out of a shipped folder and non-ASCII names count', () => {
  const dir = makeRepo();
  write(dir, 'src/a.js', 'some content\n'.repeat(20));
  const base = commit(dir);
  fs.renameSync(path.join(dir, 'src/a.js'), path.join(dir, 'a.js'));
  const moved = commit(dir);
  fails(run(dir, '--check-pr', base), /src\/a\.js/);
  write(dir, 'src/файл.js', 'x');
  commit(dir);
  fails(run(dir, '--check-pr', moved), /src\/файл\.js/);
});

test('--check-pr: a stacked branch is compared with its own base', () => {
  const dir = makeRepo();
  write(dir, 'src/a.js', 'a');
  run(dir, '--prepare', 'minor');
  describe(dir);
  const first = commit(dir);
  write(dir, 'src/b.js', 'b');
  commit(dir);
  fails(run(dir, '--check-pr', first), /still 0\.4\.0/);
  run(dir, '--prepare', 'patch');
  describe(dir);
  commit(dir);
  passes(run(dir, '--check-pr', first), /0\.4\.0 -> 0\.4\.1/);
});

test('--check-pr: unknown base and version files that differ fail', () => {
  const dir = makeRepo();
  fails(run(dir, '--check-pr', 'f'.repeat(40)), /fetch-depth: 0/);
  write(dir, 'package.json', { name: 'demo', version: '0.2.0' });
  fails(run(dir, '--version-now'), /versions differ/);
});

test('--auto-tag tags once, pushes, and fails on a shipped change without a version', () => {
  const dir = makeRepo();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'release-kit-remote-'));
  made.push(remote);
  git(remote, 'init', '-q', '--bare');
  git(dir, 'remote', 'add', 'origin', remote);
  run(dir, '--prepare', 'patch');
  describe(dir);
  const head = commit(dir);
  const output = path.join(remote, 'gh-output');
  passes(run(dir, '--auto-tag', '--push', '--github-output', output), /tagged HEAD as v0\.3\.1/);
  assert.equal(git(remote, 'rev-parse', 'v0.3.1^{commit}'), head);
  assert.equal(git(remote, 'cat-file', '-t', 'v0.3.1'), 'tag');
  assert.equal(fs.readFileSync(output, 'utf8'), 'tag=v0.3.1\n');
  write(dir, 'README.md', 'docs');
  commit(dir);
  passes(run(dir, '--auto-tag', '--push'), /already exists/);
  write(dir, 'src/a.js', 'a');
  commit(dir);
  fails(run(dir, '--auto-tag', '--push'), /after v0\.3\.1 without a new version: src\/a\.js/);
});

test('--auto-tag leaves no local tag when the push fails', () => {
  const dir = makeRepo({ tag: false });
  git(dir, 'remote', 'add', 'origin', path.join(dir, 'missing'));
  fails(run(dir, '--auto-tag', '--push'), /cannot push v0\.3\.0[\s\S]*missing/);
  assert.equal(git(dir, 'tag', '-l'), '');
});

test('--verify-tag and --notes', () => {
  const dir = makeRepo();
  passes(run(dir, '--verify-tag', 'v0.3.0'), /matches/);
  fails(run(dir, '--verify-tag', 'v0.2.0'), /does not match/);
  assert.equal(run(dir, '--notes', '0.3.0').out, '- one\n- two\n');
  fails(run(dir, '--notes', '9.9.9'), /no '## 9\.9\.9/);
});

test('bad arguments and settings are explained', () => {
  const dir = makeRepo();
  fails(run(dir, '--nope'), /unknown argument/);
  fails(run(dir, '--prepare'), /needs a value/);
  fails(run(dir, '--notes', '0.3.0', '--version-now'), /exactly one command/);
  write(dir, 'release.json', { name: 'demo', versionFiles: [], shipped: ['src/**'] });
  fails(run(dir, '--version-now'), /versionFiles/);
});

const release = (dir, part) => {
  assert.equal(run(dir, '--prepare', part).status, 0);
  describe(dir);
  return commit(dir, 'chore(release): bump');
};

test('--prepare changes nothing when CHANGELOG.md is missing', () => {
  const dir = makeRepo();
  fs.rmSync(path.join(dir, 'CHANGELOG.md'));
  fails(run(dir, '--prepare', 'patch'), /CHANGELOG\.md is missing/);
  assert.equal(JSON.parse(read(dir, 'package.json')).version, '0.3.0');
});

test('--prepare keeps tabs and CRLF', () => {
  const dir = makeRepo();
  write(dir, 'package-lock.json', `${JSON.stringify(JSON.parse(read(dir, 'package-lock.json')), null, '\t')}\n`);
  write(dir, 'CHANGELOG.md', read(dir, 'CHANGELOG.md').replace(/\n/g, '\r\n'));
  passes(run(dir, '--prepare', 'patch'), /0\.3\.1/);
  assert.match(read(dir, 'package-lock.json'), /^\t"version": "0\.3\.1"/m);
  assert.doesNotMatch(read(dir, 'CHANGELOG.md'), /[^\r]\n/);
});

test('--check-pr: adopting release-kit starts from a base without a version', () => {
  const dir = makeRepo({ tag: false });
  git(dir, 'rm', '-q', 'release.json', '--cached');
  const config = read(dir, 'release.json');
  fs.rmSync(path.join(dir, 'release.json'));
  const pkg = JSON.parse(read(dir, 'package.json'));
  write(dir, 'package.json', { ...pkg, version: undefined });
  write(dir, 'package-lock.json', { name: 'demo', packages: { '': {} } });
  const base = commit(dir);
  write(dir, 'release.json', config);
  write(dir, 'package.json', pkg);
  write(dir, 'package-lock.json', { name: 'demo', version: '0.3.0', packages: { '': { version: '0.3.0' } } });
  commit(dir);
  passes(run(dir, '--check-pr', base), /v0\.3\.0 is tagged when this reaches main/);
});

test('--check-pr demands what main will demand', () => {
  const untagged = makeRepo({ tag: false });
  write(untagged, 'CHANGELOG.md', '# Changelog\n');
  const a = commit(untagged);
  write(untagged, 'README.md', 'x');
  commit(untagged);
  fails(run(untagged, '--check-pr', a), /no '## 0\.3\.0/);

  const drifted = makeRepo();
  write(drifted, 'src/a.js', 'a');
  const b = commit(drifted);
  write(drifted, 'README.md', 'x');
  commit(drifted);
  fails(run(drifted, '--check-pr', b), /after v0\.3\.0 without a new version/);
});

test('--check-pr: moving the version to another file does not skip the check', () => {
  const dir = makeRepo();
  const base = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'mv', 'package.json', 'src/package.json');
  write(dir, 'release.json', { name: 'demo', versionFiles: ['src/package.json'], shipped: ['src/**'] });
  commit(dir);
  fails(run(dir, '--check-pr', base), /still 0\.3\.0/);
});

test('uncommitted versions and shallow clones are refused', () => {
  const dir = makeRepo();
  run(dir, '--prepare', 'patch');
  fails(run(dir, '--auto-tag'), /commit these files first/);
  fails(run(dir, '--check-pr', 'HEAD'), /commit these files first/);
  commit(dir);
  const clone = `${dir}-shallow`;
  made.push(clone);
  git(dir, 'clone', '-q', '--depth', '1', `file://${dir}`, clone);
  fails(run(clone, '--auto-tag'), /shallow/);
});

test('--auto-tag refuses a version below the latest release', () => {
  const dir = makeRepo();
  git(dir, 'tag', 'v0.10.0');
  release(dir, 'patch');
  fails(run(dir, '--auto-tag'), /0\.3\.1 is not greater than the released v0\.10\.0/);
});

test('--notes adds versions that reached main without a tag, and ignores headings in code', () => {
  const dir = makeRepo();
  release(dir, 'minor');
  release(dir, 'patch');
  write(dir, 'CHANGELOG.md', read(dir, 'CHANGELOG.md').replace('- the change\n', '- one\n\n```md\n## Example\n```\n\n- two\n'));
  commit(dir);
  passes(run(dir, '--auto-tag'), /v0\.4\.1/);
  assert.equal(run(dir, '--notes', '0.4.1').out,
    '- one\n\n```md\n## Example\n```\n\n- two\n\n## 0.4.0\n\n- the change\n');
});

test('unsupported and dead patterns are refused', () => {
  const dir = makeRepo();
  for (const glob of ['src/', './src/**', 'src/*.{js,ts}']) {
    write(dir, 'release.json', { name: 'demo', versionFiles: ['package.json'], shipped: [glob] });
    fails(run(dir, '--version-now'), /not supported/);
  }
  write(dir, 'release.json', { name: 'demo', versionFiles: ['package.json'], shipped: ['lib/**'] });
  commit(dir);
  fails(run(dir, '--check-pr', 'HEAD'), /match no file: lib/);
});

test('--auto-tag accepts that another run pushed the same tag first', () => {
  const dir = makeRepo({ tag: false });
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'release-kit-remote-'));
  made.push(remote);
  git(remote, 'init', '-q', '--bare');
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'tag', '-a', 'v0.3.0', '-m', 'the other run');
  git(dir, 'push', '-q', 'origin', 'v0.3.0');
  const first = git(remote, 'rev-parse', 'v0.3.0');
  git(dir, 'tag', '-d', 'v0.3.0');
  passes(run(dir, '--auto-tag', '--push'), /another run has just tagged v0\.3\.0/);
  assert.equal(git(remote, 'rev-parse', 'v0.3.0'), first);
  git(dir, 'tag', '-d', 'v0.3.0');
  write(dir, 'src/late.js', 'x');
  commit(dir);
  fails(run(dir, '--auto-tag', '--push'), /after v0\.3\.0 without a new version: src\/late\.js/);
});
