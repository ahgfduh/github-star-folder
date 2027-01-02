<div align="center">
  <img src="icons/icon128.png" width="88" height="88" alt="StarShelf Logo" />
  <h1>StarShelf — True Nested Folders for GitHub Stars</h1>
  <p><b>Organize your GitHub Stars into nested folders: drag a repo in and it moves there, instead of piling up at the root.</b></p>

  <p><a href="./README.md">简体中文</a> · <b>English</b></p>
</div>

---

## Why StarShelf?

Once my GitHub Stars grew, GitHub's built-in **Lists** stopped being enough. Lists are really tags: after you add a repository to a list, it still sits in the main `Stars` feed. You can't drag repos into lists, you can't tell which stars are still unfiled, and you're limited to 32 single-level lists.

StarShelf makes your GitHub stars work like a file manager:

- The root view, "Unfiled Inbox", holds only stars you haven't sorted yet.
- Drag a repo onto a folder and it moves there; it no longer shows in its previous location.
- Folders can contain subfolders, with no fixed depth.

After installing, open `https://github.com/stars` (or your own `?tab=stars` page) and you get a folder manager that follows GitHub's light and dark themes.

## How it compares to GitHub Lists

| | GitHub Lists | StarShelf |
| :--- | :--- | :--- |
| Filing model | Tags: a repo added to a list stays in the main Stars list | Cut and move: a repo filed into a folder no longer shows in its previous location |
| Moving repos | Open a dropdown for each repo | Drag and drop; multi-select with Shift or checkboxes |
| Folder depth | One level, up to 32 lists | Nested folders; drag folders into folders |
| Remembering repos | Mostly English repo names | Chinese alias and note, searchable by Chinese keywords |
| Pagination | 30 repos per page, manual paging | Automatically pages through your star history when API quota allows |

A few smaller things:

- On any repository page, a "File into folder" button appears next to the Star button, so you can pick a folder and add a Chinese note right when you star.
- Click the toolbar icon on any page to search your repos by Chinese alias or note.
- Every move can be undone from the toast at the bottom right. Dissolving a folder never unstars anything on GitHub; its repos go back to the parent folder.

## Installation

Works in Chrome and Edge:

1. Download this repository (`Code` → `Download ZIP` and unzip, or `git clone`).
2. Open `chrome://extensions` (or `edge://extensions`).
3. Turn on Developer mode, click Load unpacked, and select the project folder.

Then open your GitHub stars page.

## Preview

![Main UI](./screenshots/main.png)

## Data and privacy

- A Manifest V3 extension with no third-party server and no data collection.
- Everything is stored locally in `chrome.storage.local`, and you can export a `.json` backup at any time.
- Optional: add your own GitHub token to sync a backup to your private Gist and share it across computers. The token is stored locally and is only sent to `api.github.com`.

## Known limitations

- GitHub changes its page markup regularly. The extension reads the star list through DOM selectors, so a major redesign may require selector updates (it currently handles both the newer DOM and the legacy structure).
- Without a token, requests go through the anonymous API, which is limited to 60 requests per hour. With many stars, a sync may be incomplete; it then falls back to paging through the web pages (slower).
- When reading from the DOM, star times are approximated from page order; exact timestamps aren't available.

## Author

[ahgfduh](https://github.com/ahgfduh)

## License

[MIT](./LICENSE)
