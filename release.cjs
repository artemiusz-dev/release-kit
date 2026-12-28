#!/usr/bin/env node
// One release scheme for every repository (Node standard library only). Settings: release.json in the
// repository root. Run it from inside the repository:
//
//   --prepare patch|minor|major|X.Y.Z   write the version into versionFiles, add the CHANGELOG heading
//   --check-pr <base>                   CI on a PR: shipped changes need a greater version and a CHANGELOG section
//   --auto-tag [--push]                 CI on main: tag the version (annotated, on HEAD) if it has no tag yet;
//                                       fails when shipped files changed after the tag without a new version
//   --verify-tag vX.Y.Z                 the tag matches versionFiles and CHANGELOG.md
//   --notes X.Y.Z                       print its release notes from CHANGELOG.md
//   --version-now                       print the current version
//
// Options: --repo <dir> (default: the current repository), --github-output <file>.
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const VERSION_LINE = /("version"\s*:\s*")([^"]+)(")/;
const SECTION = /^## (\d+\.\d+\.\d+) - \d{4}-\d{2}-\d{2}\s*$/;

class ReleaseError extends Error {}

function git(repo, args, { check = true } = {}) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (check && r.status !== 0) {
    throw new ReleaseError(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  }
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

// ---- settings

function loadConfig(repo) {
  const file = path.join(repo, 'release.json');
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ReleaseError(`cannot read release.json: ${err.message}`);
  }
  const strings = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string' && s);
  if (typeof raw.name !== 'string' || !raw.name) throw new ReleaseError('release.json: "name" is required');
  if (!strings(raw.versionFiles) || !raw.versionFiles.length) {
    throw new ReleaseError('release.json: "versionFiles" must list at least one JSON file');
  }
  if (!strings(raw.shipped) || !raw.shipped.length) {
    throw new ReleaseError('release.json: "shipped" must list at least one pattern');
  }
  if (raw.notShipped !== undefined && !strings(raw.notShipped)) {
    throw new ReleaseError('release.json: "notShipped" must be a list of patterns');
  }
  const config = { ...raw, notShipped: raw.notShipped || [] };
  for (const glob of [...config.shipped, ...config.notShipped]) {
    if (/^\.?\/|\/$|[{}[\]?!]/.test(glob)) {
      throw new ReleaseError(`release.json: pattern "${glob}" is not supported. Write paths from the repository ` +
        'root with * and ** only, for example "src/**"');
    }
  }
  return config;
}

// A pattern that matches nothing would switch the version check off without a sign.
function requireLivePatterns(repo, config) {
  const files = git(repo, ['ls-files', '-z']).out.split('\0').filter(Boolean);
  const dead = config.shipped.filter((g) => !files.some((f) => globToRegExp(g).test(f)));
  if (dead.length) throw new ReleaseError(`release.json: "shipped" patterns match no file: ${dead.join(', ')}`);
}

// `*` stays inside one path segment, `**` crosses segments, `**/` also matches nothing.
function globToRegExp(glob) {
  const source = glob.replace(/\*\*\/|\*\*|\*|[.+?^${}()|[\]\\]/g, (m) => {
    if (m === '**/') return '(?:.*/)?';
    if (m === '**') return '.*';
    if (m === '*') return '[^/]*';
    return `\\${m}`;
  });
  return new RegExp(`^${source}$`);
}

function isShipped(config, file) {
  const matches = (globs) => globs.some((g) => globToRegExp(g).test(file));
  return matches(config.shipped) && !matches(config.notShipped);
}

// ---- versions

function parse(version) {
  const m = SEMVER.exec(version || '');
  if (!m) throw new ReleaseError(`version must look like 1.2.3 (got ${JSON.stringify(version)})`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compare(a, b) {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

function bumped(version, part) {
  const [a, b, c] = parse(version);
  const next = { major: `${a + 1}.0.0`, minor: `${a}.${b + 1}.0`, patch: `${a}.${b}.${c + 1}` }[part];
  if (!next) throw new ReleaseError(`--prepare takes patch, minor, major or X.Y.Z (got ${JSON.stringify(part)})`);
  return next;
}

// npm keeps the version of a lockfile twice: at the top and in packages[""].
const isLockfile = (file) => path.basename(file) === 'package-lock.json';

function versionsIn(file, text) {
  const data = JSON.parse(text);
  return isLockfile(file) ? [data.version, data.packages?.['']?.version].filter((v) => v !== undefined) : [data.version];
}

const readVersions = (repo, config) =>
  config.versionFiles.flatMap((file) =>
    versionsIn(file, readJson(repo, file)).map((version) => ({ file, version })));

function currentVersion(repo, config) {
  const all = readVersions(repo, config);
  const odd = all.find((v) => v.version !== all[0].version);
  if (odd) {
    throw new ReleaseError(`versions differ: ${all[0].file} has ${all[0].version}, ${odd.file} has ${odd.version}`);
  }
  parse(all[0].version);
  return all[0].version;
}

function withVersion(file, text, version) {
  let next;
  if (isLockfile(file)) {
    const data = JSON.parse(text);
    data.version = version;
    if (data.packages?.['']) data.packages[''].version = version;
    next = `${JSON.stringify(data, null, /^[ \t]+/m.exec(text)?.[0] || 2)}\n`;
  } else {
    next = text.replace(VERSION_LINE, `$1${version}$3`);
  }
  if (versionsIn(file, next).some((v) => v !== version)) {
    throw new ReleaseError(`cannot set the version in ${file}: the first "version" in it must be the top-level one`);
  }
  return next;
}

function readJson(repo, file) {
  try {
    return fs.readFileSync(path.join(repo, file), 'utf8');
  } catch {
    throw new ReleaseError(`cannot read ${file}, listed in versionFiles`);
  }
}

function jsonAt(repo, rev, file) {
  const r = git(repo, ['show', `${rev}:${file}`], { check: false });
  if (!r.ok) return null;
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
}

// The version on the base of a PR, or null when the base has none. The base may keep it in other files.
function versionAt(repo, config, rev) {
  if (!git(repo, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { check: false }).ok) {
    throw new ReleaseError(`cannot find the base commit ${rev}; check out with fetch-depth: 0`);
  }
  const baseFiles = jsonAt(repo, rev, 'release.json')?.versionFiles;
  for (const file of [...(Array.isArray(baseFiles) ? baseFiles : []), ...config.versionFiles]) {
    const version = jsonAt(repo, rev, file)?.version;
    if (SEMVER.test(version || '')) return version;
  }
  return null;
}

// ---- changelog

function rawChangelog(repo) {
  try {
    return fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8');
  } catch {
    throw new ReleaseError('CHANGELOG.md is missing: create it with a "# Changelog" heading');
  }
}

// [{ version, body }] in file order. Headings inside fenced code blocks do not count.
function changelogSections(repo) {
  const sections = [];
  let current = null;
  let fence = null;
  for (const line of rawChangelog(repo).split(/\r?\n/)) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
    if (!fence && line.startsWith('## ')) {
      const version = SECTION.exec(line)?.[1];
      current = version ? { version, body: [] } : null;
      if (current) sections.push(current);
    } else if (current) current.body.push(line);
  }
  return sections.map((x) => ({ version: x.version, body: x.body.join('\n').trim() }));
}

const changelogVersions = (repo) => changelogSections(repo).map((x) => x.version);

function changelogSection(repo, version) {
  const found = changelogSections(repo).find((x) => x.version === version);
  if (!found) throw new ReleaseError(`CHANGELOG.md has no '## ${version} - YYYY-MM-DD' section`);
  return found.body;
}

function requireSection(repo, version) {
  if (!/[\p{L}\p{N}]/u.test(changelogSection(repo, version))) {
    throw new ReleaseError(`the CHANGELOG.md section for ${version} is empty: describe the change`);
  }
}

// ---- commands

const tagExists = (repo, tag) => git(repo, ['tag', '-l', tag], { check: false }).out !== '';
const list = (files) => files.slice(0, 5).join(', ') + (files.length > 5 ? ', ...' : '');
// --no-renames: a file moved out of a shipped folder counts as a change to it. -z: names stay unquoted.
const changedFiles = (repo, range) =>
  git(repo, ['diff', '--name-only', '--no-renames', '-z', ...range]).out.split('\0').filter(Boolean);

// The greatest vX.Y.Z tag in the history of HEAD that is lower than `below` (any, when not given).
function latestReleased(repo, below) {
  return git(repo, ['tag', '-l', 'v*', '--merged', 'HEAD']).out.split('\n')
    .map((t) => t.slice(1))
    .filter((v) => SEMVER.test(v) && (!below || compare(v, below) < 0))
    .sort(compare)
    .pop();
}

// The checks read the working tree but judge HEAD, so the two must agree.
function requireCommitted(repo, config) {
  const files = [...config.versionFiles, 'CHANGELOG.md', 'release.json'];
  const dirty = git(repo, ['status', '--porcelain', '--', ...files]).out;
  if (dirty) throw new ReleaseError(`commit these files first:\n${dirty}`);
}

function requireFullHistory(repo) {
  if (git(repo, ['rev-parse', '--is-shallow-repository']).out === 'true') {
    throw new ReleaseError('the checkout is shallow; check out with fetch-depth: 0');
  }
}

function requireNothingUnreleased(repo, config, tag) {
  const shipped = changedFiles(repo, [tag, 'HEAD']).filter((f) => isShipped(config, f));
  if (shipped.length) {
    throw new ReleaseError(`shipped files changed after ${tag} without a new version: ${list(shipped)}. ` +
      'Run release-kit with --prepare patch|minor|major and commit');
  }
}

function requireNewest(repo, version) {
  const latest = latestReleased(repo);
  if (latest && compare(version, latest) <= 0) {
    throw new ReleaseError(`version ${version} is not greater than the released v${latest}`);
  }
}

function prepare(repo, config, target) {
  const current = currentVersion(repo, config);
  const version = SEMVER.test(target) ? target : bumped(current, target);
  if (compare(version, current) <= 0) {
    throw new ReleaseError(`${version} is not greater than the current version ${current}`);
  }
  // Everything is computed before the first write, so a failure leaves the files as they were.
  const writes = config.versionFiles.map((file) => [file, withVersion(file, readJson(repo, file), version)]);
  if (!changelogVersions(repo).includes(version)) {
    const text = rawChangelog(repo);
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const heading = `## ${version} - ${new Date().toISOString().slice(0, 10)}\n\n- \n\n`.replace(/\n/g, eol);
    // Above the newest release, below an "## Unreleased" section if there is one.
    const at = text.search(/^## \d/m);
    writes.push(['CHANGELOG.md',
      at < 0 ? `${text.trimEnd()}${eol}${eol}${heading}` : text.slice(0, at) + heading + text.slice(at)]);
  }
  for (const [file, text] of writes) fs.writeFileSync(path.join(repo, file), text);
  return `${current} -> ${version}; describe the change under '## ${version}' in CHANGELOG.md`;
}

function checkPr(repo, config, base) {
  requireFullHistory(repo);
  requireCommitted(repo, config);
  requireLivePatterns(repo, config);
  const after = currentVersion(repo, config);
  const before = versionAt(repo, config, base);
  if (before !== null && after !== before) {
    if (compare(after, before) <= 0) throw new ReleaseError(`version ${after} is not greater than ${before} on the base`);
    if (tagExists(repo, `v${after}`)) {
      throw new ReleaseError(`tag v${after} already exists: another change released it. Bump again with --prepare`);
    }
    requireNewest(repo, after);
    requireSection(repo, after);
    return `${before} -> ${after}; v${after} is tagged when this reaches main`;
  }
  if (before !== null) {
    const shipped = changedFiles(repo, [`${base}...HEAD`]).filter((f) => isShipped(config, f));
    // Without a tag yet, the version is released by whatever reaches main first; a repository that is
    // just adopting release-kit has no release.json on the base and may start with its current version.
    const adopting = !tagExists(repo, `v${after}`) && jsonAt(repo, base, 'release.json') === null;
    if (shipped.length && !adopting) {
      throw new ReleaseError(`shipped files changed but the version is still ${before}: ${list(shipped)}. ` +
        'Run release-kit with --prepare patch|minor|major, describe the change in CHANGELOG.md and commit both');
    }
  }
  // The same demands as on main, so that a green PR does not turn main red.
  requireSection(repo, after);
  if (tagExists(repo, `v${after}`)) {
    requireNothingUnreleased(repo, config, `v${after}`);
    return `no shipped files changed; version stays ${after}, no release`;
  }
  requireNewest(repo, after);
  return `version ${after} has no tag yet; v${after} is tagged when this reaches main`;
}

function autoTag(repo, config, { push }) {
  requireFullHistory(repo);
  requireCommitted(repo, config);
  requireLivePatterns(repo, config);
  const version = currentVersion(repo, config);
  const tag = `v${version}`;
  if (tagExists(repo, tag)) {
    requireNothingUnreleased(repo, config, tag);
    return { tag, message: `${tag} already exists, nothing to tag` };
  }
  requireNewest(repo, version);
  requireSection(repo, version);
  git(repo, ['tag', '-a', tag, '-m', `${config.name} ${version}`]);
  if (push) {
    const pushed = git(repo, ['push', 'origin', `refs/tags/${tag}`], { check: false });
    if (!pushed.ok) {
      git(repo, ['tag', '-d', tag]);
      // Two pushes to main close together: the other run was first with the same version.
      if (git(repo, ['fetch', '--no-tags', 'origin', `refs/tags/${tag}:refs/tags/${tag}`], { check: false }).ok) {
        const older = git(repo, ['merge-base', '--is-ancestor', tag, 'HEAD'], { check: false }).ok;
        if (older) requireNothingUnreleased(repo, config, tag);
        return { tag, message: `another run has just tagged ${tag}, nothing to tag` };
      }
      throw new ReleaseError(`cannot push ${tag} (the job needs contents: write):\n${pushed.err}`);
    }
  }
  return { tag, message: `tagged HEAD as ${tag}${push ? ' and pushed it' : ''}` };
}

// The version's section, plus the sections of versions that reached main together with it and got no tag.
function notes(repo, version) {
  const own = changelogSection(repo, version);
  const previous = latestReleased(repo, version);
  if (!previous) return own;
  const between = changelogSections(repo)
    .filter((x) => compare(x.version, previous) > 0 && compare(x.version, version) < 0 && !tagExists(repo, `v${x.version}`));
  return [own, ...between.map((x) => `## ${x.version}\n\n${x.body}`)].join('\n\n');
}

function verifyTag(repo, config, tag) {
  const version = currentVersion(repo, config);
  if (tag !== `v${version}`) throw new ReleaseError(`tag ${tag} does not match the version ${version}`);
  requireSection(repo, version);
  return `${tag} matches ${config.versionFiles.join(', ')} and CHANGELOG.md`;
}

function main(argv) {
  const values = {};
  const flags = new Set();
  const COMMANDS = ['prepare', 'check-pr', 'auto-tag', 'verify-tag', 'notes', 'version-now'];
  const withValue = new Set(['prepare', 'check-pr', 'verify-tag', 'notes', 'repo', 'github-output']);
  try {
    for (let i = 0; i < argv.length; i++) {
      const key = argv[i].replace(/^--/, '');
      if (argv[i].startsWith('--') && withValue.has(key)) {
        if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new ReleaseError(`--${key} needs a value`);
        values[key] = argv[++i];
      } else if (['--auto-tag', '--push', '--version-now', '--help'].includes(argv[i])) flags.add(key);
      else throw new ReleaseError(`unknown argument ${argv[i]}; see --help`);
    }
    const chosen = COMMANDS.filter((c) => flags.has(c) || values[c] !== undefined);
    if (flags.has('help') || (!chosen.length && !argv.length)) {
      const lines = fs.readFileSync(__filename, 'utf8').split('\n').slice(1);
      console.log(lines.slice(0, lines.indexOf("'use strict';")).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
      return 0;
    }
    if (chosen.length !== 1) throw new ReleaseError('give exactly one command; see --help');
    const start = path.resolve(values.repo || process.cwd());
    const repo = git(start, ['rev-parse', '--show-toplevel']).out;
    const config = loadConfig(repo);
    const say = (message) => console.log(`release: ${message}`);
    switch (chosen[0]) {
      case 'prepare': say(prepare(repo, config, values.prepare)); break;
      case 'check-pr': say(checkPr(repo, config, values['check-pr'])); break;
      case 'verify-tag': say(verifyTag(repo, config, values['verify-tag'])); break;
      case 'notes': console.log(notes(repo, values.notes)); break;
      case 'version-now': console.log(currentVersion(repo, config)); break;
      default: {
        const { tag, message } = autoTag(repo, config, { push: flags.has('push') });
        say(message);
        if (values['github-output']) fs.appendFileSync(values['github-output'], `tag=${tag}\n`);
      }
    }
    return 0;
  } catch (err) {
    if (!(err instanceof ReleaseError)) throw err;
    console.error(`release: ${err.message}`);
    return 1;
  }
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { bumped, compare, globToRegExp, isShipped, withVersion };
