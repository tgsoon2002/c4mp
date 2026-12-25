# C4MP Lite: read a repo's plan and board in the browser

Written for: people who open a repo's plan and board on a phone or a computer, with no install.

C4MP Lite is a web page: https://tgsoon2002.github.io/c4mp/lite/

## What Lite is

Type `owner/repo` (or the address of the repo's main page on GitHub) and press Open. Lite shows that repo's architecture map
and its board, the same way `c4mp serve` draws them.

## What it reads

- Only the `.c4mp` folder of the repo (or the old `.c4pm`): the plan and the board. It finds the folder by itself.
  If the repo has several, Lite asks you to choose a project. If it has none, you get a "no plan" error.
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
3. Repository access: "Only select repositories", then pick the repo.
4. Permissions: press "+ Add permissions", search "Contents", tick it, then set Contents to "Read-only". GitHub adds
   "Metadata: Read-only" by itself.
5. Press "Generate token", copy it, paste it in the Token field.

Where it is kept: in this browser (`localStorage`) until you press "Forget token". It is sent only to GitHub. Do not use
Lite with a token on a shared computer. Press "Forget token" (on the form, or in the settings panel) to remove it.

## The layout

- Top bar: logo and name, "Tree", the gear (settings), the view switch and search.
- Tree: shows or hides the architecture tree.
- Settings (the gear): the Repo section holds the loaded commit (short sha and time), "Check for new commits", "Other
  repo", "Forget token" and the Branch list. "About this map" is in the same panel.
- Board: a strip at the bottom, "Tasks" and the board name. Tap it, or drag it up, to open the board; drag down or tap to close.
- View menu: one button in the board opens a small menu: Timeline, Kanban, List, Dashboard.
- One tap or click only selects a box or a card. A double tap or double click opens a preview sheet at the bottom (drag its
  handle up for full height, down or Esc to close; "Zoom in" opens a box that has children).

## Check for new commits

In the settings, Repo section. Lite asks GitHub for the newest commit of the branch. If it is the one you loaded you see
"Up to date". If not, Lite reads the plan again and reloads, keeping your view and selection.
