/**
 * Release notes, releases board, git tags and branch work -> next, planned and past releases (b1373 R5, spec 2.2-2.5).
 * Pure: every input is already read and there are no Node imports, so C4MP Lite bundles it.
 */
import type { CommitInfo } from '../history/git';
import { GITHUB_WEB } from '../constants';
import {
  BoardFile, BoardItem, ReleaseItemView, ReleaseMark, ReleasesConfig, ReleaseTarget, ViewRelease, ViewReleases,
} from '../types';
import { escapeRegex } from '../util/text';
import { parseReleaseMarks, RELEASE_MARKS_FILE } from './marks';
import { expandMentions, NotesRelease, parseReleaseNotes, VERSION } from './notes';

export interface ReleaseInput {
  notes: { file: string; text: string } | null;
  board: BoardFile | null;
  tags: { name: string; commit: string; date?: string }[];
  branch: string | null;
  cut: ViewReleases['cut'];          // where "not released" starts; the reader finds it (spec 2.3)
  commits: CommitInfo[];             // the commits after the cut
  commitsLeft: number;
  marksText: string | null;
  config: ReleasesConfig;
  repoUrl?: string;                  // 'https://github.com/<owner>/<repo>', for release page links
  problems?: string[];               // what the reader could not read, one line each
}

type Tag = ReleaseInput['tags'][number];
type From = ReleaseItemView['from'][number];

const READY_KINDS = ['task', 'feature', 'issue', 'bug'];
/** Target kinds whose `where` is an 'owner/repo' of GitHub, with the page of that repo they publish to. */
const REPO_PAGES: Record<string, string> = { repo: '', 'github-release': '/releases', 'homebrew-tap': '', 'scoop-bucket': '' };
const TITLE_VERSION = new RegExp(String.raw`(?<![\w.])${VERSION}(?!\w)`);

const day = (date: string | undefined): string | null => date?.slice(0, 10) ?? null;
const bare = (version: string): string => version.replace(/^v/i, '');

export function tagsByVersion(tags: Tag[], pattern: string | undefined): Map<string, Tag> {
  const out = new Map<string, Tag>();
  for (const p of pattern ? [pattern] : ['v{version}', '{version}']) {
    const [head, tail = ''] = p.split('{version}');
    const re = new RegExp(`^${escapeRegex(head)}(${VERSION})${escapeRegex(tail)}$`);
    for (const tag of tags) {
      const found = re.exec(tag.name);
      if (found && !out.has(bare(found[1]))) out.set(bare(found[1]), tag);
    }
  }
  return out;
}

function addItem(items: Map<string, ReleaseItemView>, item: BoardItem, from: From): ReleaseItemView {
  let view = items.get(item.id);
  if (!view) items.set(item.id, view = { ref: item.id, kind: 'board', title: item.title, status: item.status, from: [] });
  if (!view.from.includes(from)) view.from.push(from);
  return view;
}

/** The date of the newest past release the notes file or a done releases-board item names (spec 2.3, the date cut). */
export function lastReleaseDate(notes: ReleaseInput['notes'], board: BoardFile | null, boardId = 'releases'): string | null {
  const past = notes ? parseReleaseNotes(notes.text, notes.file).releases.filter(r => r.version !== null) : [];
  const done = board?.boards.find(b => b.id === boardId)?.items.filter(i => i.status === 'done') ?? [];
  return [...past.map(r => r.date), ...done.map(i => day(i.closed))].filter((d): d is string => !!d).sort().pop() ?? null;
}

/** A target with the page it names: its own http(s) address, else the GitHub page of an 'owner/repo' kind. */
function targetPage(target: ReleaseTarget): ReleaseTarget {
  if (/^https?:\/\//i.test(target.where)) return { ...target, url: target.where };
  const page = Object.prototype.hasOwnProperty.call(REPO_PAGES, target.kind) && /^[\w.-]+\/[\w.-]+$/.test(target.where);
  return page ? { ...target, url: `${GITHUB_WEB}/${target.where}${REPO_PAGES[target.kind]}` } : target;
}

function newestFirst(a: ViewRelease, b: ViewRelease): number {
  return (b.date ?? '').localeCompare(a.date ?? '') || (b.version ?? '').localeCompare(a.version ?? '', 'en', { numeric: true });
}

function applyMarks(release: ViewRelease, marks: Map<string, ReleaseMark> | undefined, targets: ReleaseTarget[], problems: string[]): void {
  const skipped = new Set<string>();
  for (const [ref, mark] of marks ?? []) {
    const target = ref.startsWith('target:') ? ref.slice('target:'.length) : null;
    const item = release.items.find(i => i.ref === ref);
    const mentioned = release.mentioned?.find(i => i.ref === ref);
    const name = release.version ?? release.key;
    if (target !== null) {
      if (!targets.some(t => t.id === target)) problems.push(`${RELEASE_MARKS_FILE}: ${ref} is marked for ${name}, but releases.targets has no such id`);
      else if (mark === 'skip') skipped.add(target);
    } else if (!item && !mentioned) {
      problems.push(`${RELEASE_MARKS_FILE}: ${ref} is marked for ${name}, but that release does not list it`);
    } else if (item && release.status !== 'past') {
      item.mark = mark;
    } else if (mentioned) {   // a mark on a mentioned item waits until it is done
      mentioned.pendingMark = mark;
    }
  }
  release.targets = targets.filter(t => !skipped.has(t.id)).map(targetPage);
  if (skipped.size) release.skippedTargets = targets.filter(t => skipped.has(t.id)).map(targetPage);
}

/** null = the repo has no release notes, no releases board item and no version tag. */
export function buildReleases(input: ReleaseInput): ViewReleases | null {
  const { board, config, cut } = input;
  const notes = input.notes && parseReleaseNotes(input.notes.text, input.notes.file);
  const boardId = config.board ?? 'releases';
  const releaseItems = board?.boards.find(b => b.id === boardId)?.items ?? [];
  const tags = tagsByVersion(input.tags, config.tagPattern);
  if (!notes && !releaseItems.length && !tags.size) return null;

  const problems = [...(input.problems ?? []), ...(notes?.problems ?? [])];
  const all = board?.boards.flatMap(b => b.items) ?? [];
  const byId = new Map(all.map(i => [i.id, i]));
  const releaseIds = new Set(releaseItems.map(i => i.id));
  // A releases-board item is a release, never an item of one.
  const work = (id: string): BoardItem[] => {
    const item = releaseIds.has(id) ? undefined : byId.get(id);
    return item ? [item] : [];
  };
  const mentioned = (text: string): BoardItem[] => expandMentions(text).flatMap(work);
  const contents = (release: BoardItem): BoardItem[] =>
    [...release.dependsOn, ...all.filter(i => i.parent === release.id).map(i => i.id)].flatMap(work);
  const mentionedIn = (release: NotesRelease): BoardItem[] =>
    mentioned(release.sections.map(s => [s.heading, ...s.lines].join('\n')).join('\n'));

  // past and planned releases by key; each one's items by ref
  const found = new Map<string, { release: ViewRelease; items: Map<string, ReleaseItemView> }>();
  const start = (key: string, version: string | null, title: string, status: ViewRelease['status'], date: string | null) => {
    const entry = { release: { key, version, title, status, date, sections: [], items: [], targets: [] } as ViewRelease, items: new Map<string, ReleaseItemView>() };
    found.set(key, entry);
    return entry;
  };
  const released = new Set<string>();

  for (const n of notes?.releases ?? []) {
    if (n.version === null) continue;
    const items = mentionedIn(n);
    for (const item of items) released.add(item.id);
    if (found.has(n.version)) {
      problems.push(`${input.notes!.file}:${n.line}: a second section for ${n.version}; skipped`);
      continue;
    }
    const entry = start(n.version, n.version, n.version, 'past', n.date);
    entry.release.sections = n.sections;
    if (n.url) entry.release.url = n.url;
    for (const item of items) addItem(entry.items, item, 'notes');
  }

  const plannedIn = new Map<string, string>();
  for (const listed of releaseItems) {
    const done = listed.status === 'done';
    for (const item of contents(listed)) {
      if (done) released.add(item.id);
      else if (!plannedIn.has(item.id)) plannedIn.set(item.id, listed.id);
    }
    const titled = TITLE_VERSION.exec(listed.title)?.[0];
    const version = titled ? bare(titled) : null;
    const key = version ?? `board:${listed.id}`;
    let entry = found.get(key);
    if (entry?.release.boardItem) {
      problems.push(`releases board: ${entry.release.boardItem} and ${listed.id} both name version ${version}; ${listed.id} is skipped`);
      continue;
    }
    if (!entry) {
      entry = done
        ? start(key, version, version ?? listed.title, 'past', day(listed.closed))
        : start(key, version, listed.title, 'planned', listed.due ?? null);
    } else {
      entry.release.date ??= day(listed.closed);
    }
    entry.release.boardItem = listed.id;
    for (const item of contents(listed)) addItem(entry.items, item, 'board');
  }

  for (const [version, tag] of tags) {
    let entry = found.get(version);
    if (!entry) entry = start(version, version, version, 'past', day(tag.date));
    else if (entry.release.status === 'planned') {
      // a tag means it was released, whatever the board still says
      Object.assign(entry.release, { status: 'past', title: version, date: day(tag.date) });
    } else entry.release.date ??= day(tag.date);
    entry.release.tag = { name: tag.name, commit: tag.commit };
  }

  const releases = [...found.values()].map(({ release, items }) => ({ ...release, items: [...items.values()] }));
  const past = releases.filter(r => r.status === 'past').sort(newestFirst);
  const planned = releases.filter(r => r.status === 'planned').sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'));

  for (const release of past) {
    if (release.url) continue;   // the notes file's own link line
    const tag = release.tag?.name ?? (release.version && (config.tagPattern ?? 'v{version}').replace('{version}', release.version));
    if (config.url) {
      if (!config.url.includes('{tag}')) release.url = config.url;
      else if (tag) release.url = config.url.replace('{tag}', tag);
    } else if (input.repoUrl && release.tag) {
      release.url = `${input.repoUrl}/releases/tag/${encodeURI(release.tag.name)}`;
    }
  }

  // next = the Unreleased notes, the done work of the branch and its commits after the cut
  const unreleased = notes?.releases.filter(n => n.unreleased) ?? [];
  const nextItems = new Map<string, ReleaseItemView>();
  for (const item of unreleased.flatMap(mentionedIn)) addItem(nextItems, item, 'notes');
  const since = day(cut.date ?? undefined);
  for (const item of all) {
    if (item.status !== 'done' || !READY_KINDS.includes(item.kind) || releaseIds.has(item.id) || released.has(item.id)) continue;
    if (since && !(item.closed && item.closed.slice(0, 10) >= since)) continue;
    addItem(nextItems, item, 'branch');
  }
  for (const commit of input.commits) {
    const sha = commit.commit.slice(0, 8);
    const named = mentioned(commit.subject);
    for (const item of named) {
      const view = addItem(nextItems, item, 'branch');
      (view.commits ??= []).push(sha);
    }
    if (!named.length) nextItems.set(`commit:${sha}`, { ref: `commit:${sha}`, kind: 'commit', title: commit.subject, from: ['branch'] });
  }
  for (const view of nextItems.values()) {
    const id = plannedIn.get(view.ref);
    if (id) view.plannedIn = id;
  }
  // an item counts in the release only when it is done; one that only commits name is listed apart (the notes win)
  const waiting = (i: ReleaseItemView): boolean => i.kind === 'board' && i.status !== 'done' && !i.from.includes('notes');
  const items = [...nextItems.values()].filter(i => !waiting(i));
  const mentionedOnly = [...nextItems.values()].filter(waiting);
  const next: ViewRelease[] = [];
  if (unreleased.length || nextItems.size || input.commitsLeft) {
    const url = unreleased.find(n => n.url)?.url;
    next.push({
      key: 'next', version: null, title: 'Next', status: 'next', date: null, ...(url ? { url } : {}),
      sections: unreleased.flatMap(n => n.sections), items, ...(mentionedOnly.length ? { mentioned: mentionedOnly } : {}), targets: [],
    });
  }

  const ordered = [...next, ...planned, ...past];
  const marks = parseReleaseMarks(input.marksText ?? '', RELEASE_MARKS_FILE);
  problems.push(...marks.problems);
  const targets = config.targets ?? [];
  for (const release of ordered) {
    const name = release.version ?? release.key;
    applyMarks(release, marks.marks.get(name), targets, problems);
    marks.marks.delete(name);
  }
  for (const [name, refs] of marks.marks) {
    for (const ref of refs.keys()) problems.push(`${RELEASE_MARKS_FILE}: ${ref} is marked for ${name}, which is not a release here`);
  }

  return {
    branch: input.branch, notesFile: input.notes?.file ?? null, cut, releases: ordered,
    commitsLeft: input.commitsLeft, problems,
  };
}
