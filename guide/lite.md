# C4MP Lite: read a repo's plan and board in the browser

Written for: people who open a repo's plan and board on a phone or a computer, with no install.

C4MP Lite is a web page: https://tgsoon2002.github.io/c4mp/lite/

## What Lite is

Type `owner/repo` (or the address of the repo's main page on GitHub) and press Open. Lite shows that repo's architecture map
and its board, the same way `c4mp serve` draws them.

## Picking a repo from your list

With a token you do not have to type the repo's name.

1. Paste a token in the Token field and press "Add token". The token appears in the list with the GitHub login it belongs
   to. Add more than one if you like; "Remove" takes one away.
2. "Find a repo" lists every repo your tokens reach, newest push first, each with the logins that reach it. Type to filter
   the list (name or owner). Press Enter or "Search GitHub" to search GitHub as well; that also finds public repos, with or
   without a token.
3. Press a repo to open it. Lite looks for its plan only then; a repo without one says "no plan here".

A fine-grained token lists only the repos granted to it, and an organization's repos need a token made for that
organization.

## What it reads

- Only the `.c4mp` folder of the repo (or the old `.c4pm`): the plan and the board. It finds the folder by itself.
  If the repo has several, Lite asks you to choose a project. If it has none, you get a "no plan" error.
  The "Releases" tab, when you open it, also reads the release notes file, the tags and the commits (below).
- One branch. It opens the default branch. To use another, open the settings (the gear), go to the Repo section and pick
  it from the Branch list. The default one is marked "(default)".

## What it does not do

- It does not scan code. There is no code-level view.
- It is read-only. Nothing is written to the repo.

## The token

Public repos need no token. Give one when the repo is private, or when GitHub's limit for reading without a token is used up.

How to make one (the form shows the same steps under "How to get a token"):

1. Open https://github.com/settings/personal-access-tokens/new (GitHub > Settings > Developer settings > Personal access
   tokens > Fine-grained tokens > Generate new token).
2. Name it (for example "C4MP Lite") and pick an expiry (90 days is fine).
3. Resource owner: you, or the organization that owns the repos. Repository access: "Only select repositories", then pick
   the repos.
4. Permissions: press "+ Add permissions", search "Contents", tick it, then set Contents to "Read-only". GitHub adds
   "Metadata: Read-only" by itself. A read-only token is the one to use: Lite never writes.
5. Press "Generate token", copy it, paste it in the Token field.

Where it is kept: nowhere. Lite saves no tokens: not in the browser's storage, not in a cookie, not on a server. A token
is in the page's memory for this visit only and is sent only to GitHub. A reload or a closed tab forgets it, so keep your
tokens in your own notes or password app and paste them when you need them. "Forget tokens" in the settings panel drops
them at once. A token that an older Lite saved in this browser is deleted the first time the new page loads.

Because a reload forgets the tokens, the page does not reload by itself while it holds one, and you paste the token again
after "Other repo", after choosing another branch, or in a view that opens in its own window.

Lite does keep the last plans it read on this device, so a plan opens at once next time. A plan of a private repo is among
them. They never hold a token. A plan that was read with a token is shown again only after GitHub confirms that the token
you pasted now can read the repo, so it does not open offline. Plans read without a token open at once. "Forget tokens" and
"Remove" empty them all; on a shared computer, pressing one of the two before you leave is still a good habit.

## The layout

- Top bar: logo and name, "Tree", the gear (settings), the view switch and search.
- Tree: shows or hides the architecture tree.
- Settings (the gear): the Repo section holds the loaded commit (short sha and time), "Check for new commits", "Other
  repo", "Forget tokens" and the Branch list. "About this map" is in the same panel.
- Board: a strip at the bottom, "Tasks" and the board name. Tap it, or drag it up, to open the board; drag down or tap to close.
- View menu: one button in the board opens a small menu: Timeline, Kanban, List, Dashboard, Releases.
- One tap or click only selects a box or a card. A double tap or double click opens a preview sheet at the bottom (drag its
  handle up for full height, down or Esc to close; "Zoom in" opens a box that has children).

## Releases tab

The board has a fifth view, "Releases": the next release, the planned ones and the past ones, with their notes and items.
A repo with release notes and no board shows this view alone.

- Nothing is read until you open the tab. The first open makes at most 3 requests to GitHub (the notes file, the tags,
  and the commits after the last release; without a token the notes file costs none).
- The result is kept on the device with that commit's plan, so opening the tab again costs no request.
- "Not released" starts at the newest version tag the branch contains, else after the date of the last release
  (approximate). `c4mp` on your computer can do better without a tag, because it reads the git log.
- A private repo is read with the token in the page's memory.
- Lite only reads: you cannot mark items in or skip here.

`c4mp guide ai`, section "Releases", says which files are read and how to set them.

## Check for new commits

In the settings, Repo section. Lite asks GitHub for the newest commit of the branch. If it is the one you loaded you see
"Up to date". If not, Lite reads the plan again and reloads, keeping your view and selection.
