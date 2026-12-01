# Skills

Agent skills: folders with a `SKILL.md` that Claude Code and other agents load on demand.

| Skill | What it does |
|---|---|
| [show-in-comics](skills/show-in-comics) | Turns a large change series (a git range, a branch, a Gerrit chain) into one clickable HTML page for review, zoomed like C4: systems, then containers, then components, with warning marks on risky and irreversible decisions. |
| [write-plan](skills/write-plan) | Writes an execution plan as a living document that an agent or a person can follow from start to finish. |

## show-in-comics

A series of 150 changes does not fit in a reviewer's head. show-in-comics has the agent read the whole series and draw it: what runs, what talks to what, what changed inside each piece, and where a reviewer must look hard. The result is one HTML file with no dependencies. You review it by clicking.

[![A tour of a show-in-comics page: the root view, a drill-down, a line's edges, data flow, sequences, the sequence filter, warnings, and changes](docs/show-in-comics/overview.gif)](docs/show-in-comics/overview.mp4)

The tour shows a page for a series of 151 changes. Select the image to open the [full-size video](docs/show-in-comics/overview.mp4). The service names in the video are made up.

### What the page shows

- **Levels.** The root shows the systems that the series adds or changes, and how they talk. **▸ inside** on a card opens the card into its containers. A container opens into its components.
- **Status.** Each card and each line is added, changed, removed, or unchanged.
- **Warnings.** A ⚠ mark is an irreversible step, a risk, a decision, or an open question. The counts roll up to the cards above. The **Attention** tab lists every warning, the most severe first.
- **Lines.** A line has no label. Select a line to read its edges: the protocol, what the caller writes, what the caller reads back, and the changes behind the edge. Edges between the same two ends share one line and open folded.
- **Data flow.** **Data**, or the `D` key, points each arrowhead where the data goes and fades the lines that move no data.
- **Sequences.** The page draws one sequence diagram for each actor of each view from the same edges. The **Sequences** tab lists all of them. The **Sequence** selector lists every actor on the page and has a search box. The actor you pick fades the cards and the lines outside its sequence, and keeps doing so at every level.
- **Changes.** The **Changes** tab lists every change and filters the list as you type. Each change links to the cards and the lines that cite it.

Each view, selection, and sequence has its own URL fragment, so a link opens the page at that exact place.

### Use it

In Claude Code, ask in words:

```text
Show the changes on this branch in comics.
```

The skill then does five things:

1. It collects the commits of a git range or a Gerrit chain.
2. It draws the root: the systems, the people, and the edges between them.
3. It starts one subagent for each added or changed system. Each subagent reads the diffs and fills in the containers, the components, the data on each edge, and the warnings.
4. It renders the model to one HTML file.
5. It takes screenshots of the page and reads them before it shows you the page.

To see a page without an agent, render the example model:

```bash
skills/show-in-comics/scripts/comics render skills/show-in-comics/examples/small.json -o small.html
```

Then open `small.html` in a browser. The model format is in [references/model.md](skills/show-in-comics/references/model.md).

## Install

Download a skill from the [latest release](https://github.com/TrueNight/skills/releases/latest) and unzip it into your skills folder, `~/.claude/skills/` for Claude Code:

```bash
curl -fsSLO https://github.com/TrueNight/skills/releases/latest/download/show-in-comics.zip
unzip -o show-in-comics.zip -d ~/.claude/skills/
```

Or clone the repository and link the skills you want:

```bash
git clone https://github.com/TrueNight/skills.git
ln -s "$PWD/skills/skills/show-in-comics" ~/.claude/skills/show-in-comics
```

## Requirements

- show-in-comics: bash, git, jq and Node 22.18 or newer (on 23.x, 23.6 or newer). A release zip runs compiled JavaScript; a clone runs the TypeScript directly, with no build step. Screenshots need Chrome or Chromium.
- write-plan: bash.

## Build

Every push and pull request runs [build](.github/workflows/build.yml) on Node 22.18, the current LTS and the current release:
- it lints the shell scripts and type-checks the renderer;
- it renders the example from source and from the compiled build, and the two pages must be identical;
- it validates the plan template.

A `v*` tag publishes a release with one zip per skill.

## License

[MIT](LICENSE).
