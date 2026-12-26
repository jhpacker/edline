# edline

Edit the text of HTML pages in place, in your browser. It's made for pages an AI coding
assistant built for you: fix a word, a sentence or a link on the page itself, without opening the
HTML in an editor or asking the AI to make the change and having it rewrite more than you meant.
Each save rewrites only what you changed, in that one file, so `git diff` shows your edit and
nothing else. Your indentation, quoting, entities and line breaks stay exactly as they were.

![The example site in edline: a phrase just made bold, the formatting bar at the bottom](docs/screenshot.png)

One file, no dependencies, Node 18 or later.

edline is made by [Quantable](https://quantable.com), the team behind
[Telltale Bot](https://telltale.bot), which tells you whether each visitor to your site is a
person, an AI agent or a bot. We built edline to edit telltale.bot's own pages.

## Try it

```sh
npx @jpack/edline path/to/your/site
```

Then open <http://localhost:8769/>. From a checkout of this repository, `node edline.js example`
opens a small made-up site to try it on.

Keep the site in version control: every edit is written to its file as you make it.

## Editing

Click any paragraph, heading, list item, table cell, button or link text and type.

| To | Do |
| --- | --- |
| Save | Press Enter, or click anywhere else |
| Cancel the edit | Esc |
| Break the line (`<br>`) | Shift-Enter (in a `<pre>`, Enter) |
| Undo, redo | ⌘Z, ⌘⇧Z |
| Bold, italic, code | ⌘B, ⌘I, ⌘E, or the bar's buttons |
| Add a link, or change one | ⌘K; in a link, an empty address removes it |
| Clear bold, italic and code | The bar's *Clear* |
| Delete the block | The bar's *Delete* |
| Put the deleted block back | ⌘Z with no text being edited, or the bar's *Undo* |
| Follow a link | ⌘-click |
| Browse without editing | Untick *Editing* in the bar |

Use Ctrl instead of ⌘ on Windows and Linux.

Formatting applies to the selection, or takes it off when all of the selection already has it.
With only a caret, it applies to the word around it. Bold and italic write the tags your pages
already use more: bare `<b>` or `<strong>`, `<i>` or `<em>` (`<strong>` and `<em>` when neither
is used). `--bold` and `--italic` choose. The bar's page list has every `.html` and `.htm` file in
the folder.

## Deleting a block

*Delete* removes the block you are editing from the file, as a whole element: its lines when it
sits alone on them, else only the element. Anything you typed in it first is dropped. A table cell
takes its whole row, and what the deletion leaves empty goes with it: a list, a table or a part of
one, a list item that held only the block, a quote, a figure. Never more than that: never a
`<section>`, `<article>`, `<main>`, `<header>`, `<footer>`, `<nav>` or the `<body>`. When more
than the block goes (the rest of a table row, say), it asks first and says what.

*Undo* puts the last deletion on the page back, byte for byte, as long as the text around it is
still in the file. edline keeps what it deleted until it stops; after that, `git diff` shows it.
The page reloads after a deletion and after an undo.

## What a save writes

Say a page has this, written by hand:

```html
<p>Read <a href=/docs>the docs</a> first &amp; often.</p>
```

Select "Read the docs" and press ⌘B. The file then reads:

```diff
-<p>Read <a href=/docs>the docs</a> first &amp; often.</p>
+<p><b>Read <a href=/docs>the docs</a></b> first &amp; often.</p>
```

The link's unquoted `href` and the `&amp;` are untouched. An editor that writes the page back from
the browser's DOM would have rewritten both, and every other tag in the file.

How: each block of text on the served page is numbered. On save, the browser sends the block's
HTML from before and after your edit. The server finds the block in the file (by its number,
checked against its text, or by its text if the file has changed since), then diffs the two
versions token by token, with entities decoded and tags compared as written. Every token your
edit kept stays as the file wrote it; only what changed is written, the way the browser writes it.
If the file and the page no longer line up, nothing is written and the page says so.

## What it doesn't do

- **New blocks.** No new paragraphs, list items or headings, no images, and not the `<title>` or
  meta description. Do those in the HTML.
- **Generated sites.** It edits the HTML files as they are. For a site built by Jekyll, Hugo,
  Eleventy and the like, it would edit the build output: change the sources instead.
- **Server-side code.** PHP and server-side includes are not run, and PHP pages are not opened.
- **The pages' scripts.** They do not run while you edit (a content security policy allows only
  the editor's script), so analytics count nothing and no script rewrites the text you are
  editing. `--scripts` lets them run. Text a script puts on the page cannot be edited either way:
  it is not in the file.
- **Shared parts.** A header or footer copied into every page is edited one page at a time.
- **Hidden copies of the text.** Some pages repeat their text in a JSON-LD block for search engines,
  such as an FAQ's questions and answers. edline changes only the text you see, so update that
  block yourself, or rebuild it with a script before you publish.
- **Pasted formatting.** Pasting inserts plain text.

## Options

```
edline [dir] [options]

  dir               the site's folder (default: the current folder)
  --port <n>        port on 127.0.0.1 (default 8769)
  --bold b|strong   the tag bold writes (default: what the pages use more)
  --italic i|em     the tag italic writes (default: what the pages use more)
  --scripts         let the pages' own scripts run while editing
  -h, --help        this text
  -v, --version     the version
```

## Safety

- It listens on 127.0.0.1 only and answers only requests for `localhost` or `127.0.0.1` at its
  port, so another website cannot reach it through DNS rebinding.
- A save, deletion or undo must come from the editor's own page (its `Origin`) as JSON.
- It serves and writes only files inside the folder: no dotfiles or dotted folders (such as
  `.git` or `.env`), no `..`, and no symbolic link that leads outside.

## Tests

```sh
npm test                 # saves and deletions, byte for byte, and the server's rules
npm install && npx playwright install chromium firefox webkit
npm run test:browsers    # the editor in Chromium, Firefox and WebKit
```

## License

MIT, © 2026 Quantable LLC. See [LICENSE](LICENSE).
