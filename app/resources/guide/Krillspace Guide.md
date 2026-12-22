# Krillspace User Guide

[한국어](Krillspace%20Guide.ko.md)

Krillspace is a work app that brings notes, file search and preview, a terminal, chat and a calendar into one window. When you hand a job to the AI, it works across all of them.
This note is created in your notes folder the first time you start the app. You can delete it and recreate it with "Open the user guide" in the command palette (⌘K / Ctrl+K).
You can also ask an AI agent: "Read the Krillspace user guide note and tell me how to do X."

> Shortcut notation: ⌘ (Command) on Mac, Ctrl on Windows. "⌘/Ctrl+K" means ⌘K on Mac and Ctrl+K on Windows.
> You can change every shortcut in **Settings > Keyboard shortcuts**. The ones below are the defaults.
>
> Each shortcut has a **globe button** next to it that turns "works even when the app is in the background" (global) on or off. When it is on, the shortcut works while you use other programs, and other programs cannot use that key combination while Krillspace is running. When it is off, the shortcut works only while the Krillspace window is in front. Quick capture, Quick add event, file search and quick AI question are on by default. If another program already uses the key and the shortcut cannot be registered, you are told next to that shortcut.

---

## 1. Screen layout

| Area | What it does |
| --- | --- |
| Far-left icon strip | Pick the Work, Chat, Notes, Calendar or Plugins (settings, sign-in) screen. A plugin that has its own tab gets a separate tab below. When you start the app, you see the **Work** screen first. **Right-click** the icon strip for **Edit menu** (drag items or use the arrows to reorder, and check **Hide** for each menu. Hidden menus still work through their shortcuts) and **Show names** (turn it off to show only the icons). If you hide the **Files** menu, the "Open files" icon appears at the bottom only while you have a file open. **Click the tab you are on once more to collapse the left list, and again to expand it** (if you click another tab while it is collapsed, you go to that screen and it expands). The **bell** at the bottom collects notifications (chat mentions, threads and new posts; AI replies that finished while you were on another screen; terminals waiting for you or finished; calendar reminders; team AI guideline changes). The count of new notifications shows on the bell, and clicking a notification in the window it opens takes you there. Notifications are cleared when you quit the app. The gear below it is Settings |
| Left list | The list for the current screen (on the Work screen, the materials the AI sees; for Notes, the note tree; for Files, search results; for Chat, the channel list) |
| Tab strip | Open notes and files. Pinned tabs stay on the left, and the rest scroll horizontally when they overflow |
| Main area | The Work screen (the conversation with the AI and its results, the box for handing off jobs below, and Today or a side-panel plugin on the right), the note editor, file preview, chat |
| Bottom (or right) panel | Terminal |

Hover over an icon to see its name. Drag the border between the left list and the main area to change the width, and double-click it to restore the original width.

**Tutorial**: The first time you open the Work tab and the Chat tab, the screen dims and the buttons light up one at a time to show what each does. Move on with **Next** and **Back** (or → ←), and close with **Skip** or Esc. To see it again, click the 💡 (light bulb) button in the row above the Work tab, or in the channel name row in Chat. If you have no workspace yet, the Chat tab first shows a short tutorial on what a workspace is and how to create or join one. Once a workspace exists and channels appear, a separate one-time tutorial covers channels, messages, forms and so on.

### The #, @ and / rules (the same everywhere in the app)

| Symbol | Meaning | Example |
| --- | --- | --- |
| **#** | **Points to** materials and places: channels, messages, forms, notes, shared notes, files, events, plugin data, project conversations | `#deploy › Forms › Deploy approval`, `#deploy › Messages › that post from last night` |
| **@** | **Points to** a person | `@minsu` in chat (sends a notification), or "tasks about this person" for the AI |
| **/** | **Does** something | `/table` in a note, `/briefing` in the Work tab, `/form` in chat |
| **:** | Emoji (chat) | `:smile` |

- The **#** picker narrows down like opening folders: type `#`, type `deploy` to find the channel, press → to go inside and pick `Forms`, then press Enter on `Deploy approval`. One chip (`#deploy › Forms › Deploy approval`) is attached.
- Keys: ↑↓ choose, → go in, Enter attach, ← or Backspace on an empty field go up, Tab change the period, Esc close (the symbol you typed stays as text).
- In the boxes where you hand work to the AI (the Work tab, quick question, the DB AI box), what you pick is attached as a chip, and the AI reads only the scope the chip names. Attach a form chip and say "post it with this", and the AI fills in that form and posts it (after your approval). In the chat input box, `#` becomes a link to that place, and to write a form yourself, use `/form`.
- The **?** button next to the input box (and the ? above the picker) shows these rules.

---

## 2. Using the app without a mouse

### The three most important keys

| Key | What it does |
| --- | --- |
| **⌘/Ctrl+K** | Command palette. Type what you want to do and run it (for example "new note", "source", "terminal right", "settings"). You can also find notes, files and chat here (actions and commands are listed first, search results below them) |
| **F6** / Shift+F6 | Move between areas: left list → tab strip → main area → terminal |
| **⌘/Ctrl+F** | Jump straight to the search box of the current tab (note search on a note tab, file search in the file view) |

Most features without a shortcut are in the command palette, and when a command has a shortcut, it is shown next to the line.

### Choosing a screen

| Key | What it does |
| --- | --- |
| ⌘/Ctrl+1 | Work |
| ⌘/Ctrl+2 | Chat |
| ⌘/Ctrl+3 | Notes |
| ⌘/Ctrl+4 | Calendar |
| ⌘/Ctrl+5 | Plugins |
| ⌘/Ctrl+\\ | Collapse or expand the left list |
| ⌘/Ctrl+, | Settings |

### Searching

| Key | What it does |
| --- | --- |
| ⌘/Ctrl+F | Search in the current tab |
| ⌘/Ctrl+Shift+F | File search window (appears even when the app is in the background) |
| ⌘/Ctrl+P | Open the file view (search and preview inside the app) |
| ⌘/Ctrl+Shift+C | Go to chat |

In lists, choose with ↑↓ and open with Enter. In the file list, Space opens a "peek" tab (in italics), and choosing the next file replaces that tab.

### Tabs

| Key | What it does |
| --- | --- |
| ⌘/Ctrl+Shift+] / [ | Next or previous tab (in chat, next or previous channel) |
| Ctrl+PageDown / PageUp | Next or previous tab |
| Mac Ctrl+1~9, Windows Alt+1~9 | Go to the tab with that number |
| ⌘/Ctrl+W | Close tab |
| ⌘/Ctrl+N | New note |
| ⌘/Ctrl+Shift+E | Quick add event (write it in one line and the app understands the date and time. Appears even when the app is in the background) |

Right-click a tab for "Pin tab" and "Close other tabs". A pinned tab is not closed by a middle click and stays at the left of the tab strip.

### Terminal

| Key | What it does |
| --- | --- |
| Ctrl+\` | Open or close the terminal |
| Ctrl+Shift+\` | New terminal |
| Ctrl+Tab / Ctrl+Shift+Tab | Next or previous terminal |
| ⌘/Ctrl+Alt+D | Split right |
| ⌘/Ctrl+Alt+Shift+D | Split down |
| ⌘/Ctrl+Alt+→ / ← | Neighboring pane |
| ⌘/Ctrl+Alt+N | New terminal group |
| ⌘/Ctrl+Alt+↓ / ↑ | Neighboring group |

### Other

You can try quick AI question, quick file search, quick add event and quick capture one at a time, with explanations, from **Help > Quick features guide** (they are also in Settings > Keyboard shortcuts).

| Key | What it does |
| --- | --- |
| ⌘/Ctrl+Shift+Space | Quick capture (appears even when the app is in the background) |
| ⌘/Ctrl+Shift+A | Go to the hand-off box on the Work screen (hand a job to the AI) |
| ⌘/Ctrl+Enter | Send the text in the hand-off box to the AI |
| Esc | Close a menu or window, clear the search box |

### Where you still need the mouse

The menu that appears when you hover over a chat message (reply, react, make a task), right-click menus, picking a cell in the calendar, and dragging tabs to move them have no single-key way to open yet.
Some of these (new event, create channel and so on) can be done from the command palette.

---

## 3. Notes

- A note is a **`.md` file in the notes folder**. The default notes folder is `Documents/Krillspace/Notes`, and you change it in **Settings > General**. If another editor or an AI changes the file, the app reflects it right away.
- Notes are saved when you stop typing. There is no save button.
- **Preview/Source**: Switch with the button at the top right of the note (eye / `</>` icon). In preview, Markdown symbols are hidden on lines without the cursor and shown as formatting.
- **Quick insert**: Type `/` at the start of a line or after a space to open a menu of things to insert: heading, list, task, table, code block, today's date, today's events, note link, file or image, chat message link, and more.
- **Material links (#)**: Type `#` in the middle of text (after a space) to search materials across the whole app and insert one as a link (when you pick one, the # turns into the link. With Esc, the # stays as text). A `#` at the start of a line is a Markdown heading, so the search window does not open. In note text, `@` is just a character.
- **Code blocks**: At the right of the first line of a code block there is a **type picker** and a **copy button**. When you pick a type (Bash, PowerShell, SQL, C#, JavaScript, Python, JSON and so on), its name is written after the ``` on the first line and the code gets syntax colors. Writing ```sql yourself does the same (short names such as sh, cs and yml are recognized too). The copy button copies only the code. You can also drag to select text in the code and copy it.
- **mermaid diagrams**: If you set a code block's type to `mermaid` (```mermaid), the preview draws its text as a diagram such as a flowchart or sequence diagram. Click the diagram or move the cursor into the block to see the source and edit it. If the syntax is wrong, one line explaining why appears where the diagram would be. It works the same in shared notes and the MD file view. Diagrams are drawn on this computer (no internet needed), and links or scripts inside a diagram do not run. When you export to PDF, the diagram goes in as code, not as a picture.
- **Links**: Hover over a link and a button such as "Open note" appears. ⌘/Ctrl+click also opens it. Links keep working when you rename or move a note.
- **Export as PDF**: The PDF button in the note header.
- **Find in a note**: The magnifier button in the note header opens a find window above the text. Type what you are looking for and every match is highlighted. Move between matches with Enter (next) and Shift+Enter (previous). You can search with case sensitivity, regular expressions or whole words, and type replacement text to replace one at a time or all at once. Click the button again or press Esc to close. MD files and text files (code, settings and log files such as .txt, .cs, .json, .log) opened from the Files tab have the same button (they are view-only, so there is no replace). Text files show line numbers and, for known languages, syntax colors. Cmd/Ctrl+F goes to the note search on the left.
- Drag a note in the note list onto a folder to move it.

## 4. Files

- **File search window** (⌘/Ctrl+Shift+F): A small search window appears even when the app is in the background. Type a name and press Enter to open it in the app's file view; ⌘/Ctrl+Enter opens it in the default app, ⌘/Ctrl+Shift+Enter shows it in its folder, ⌘/Ctrl+C copies the link, ⌘/Ctrl+Shift+C copies the path, and ⌘Y on Mac is Quick Look. Drag a row into a note or chat to insert a link. Esc closes it.
  - Narrow and sort results with the **type buttons** under the search box (All, Documents, Images, Video, Audio, Archives, Folders; change with Tab), **Modified** (Today, Last 7 days, Last 30 days, This year) and **order** (Best match, Recently modified, Name, Largest first). What you pick in the search window is remembered the next time you open it.
  - Matched characters in the name are highlighted. If there are many results, "Show more" at the bottom lets you see up to 200.
  - When the search box is empty, **recently opened files** and **recent searches** appear.
  - **Right-click** a row for a menu with Open, Show in folder, Copy link and Copy path. Hover over the icon buttons below to see what each does and its shortcut. The ? button is help for search terms.
  - If another program (for example "Find in Files" in a code editor) uses the same key, this app takes it over. You can change or turn it off in **Settings > Keyboard shortcuts**.
- Open the file view with **Files** in the left menu or ⌘/Ctrl+P. If you don't need it in the menu, right-click the icon strip > **Edit menu** and check Hide for Files. "Open files" then appears only while you have a file open.
- **The file view is an explorer** (it splits into panes like Q-Dir and finds as you type like Everything).
  - **Left list**: Click an item and the current pane of the explorer in the middle goes straight to that folder.
    - **Favorites**: Folders you add yourself with the pin button in the path bar.
    - **Places**: Home, Desktop, Documents, Downloads, the folders chosen in Settings > File search, and connected disks (on Mac under `/Volumes`, on Windows drives such as C: and D:).
    - Below that, pinned files, recently opened files and recent search terms. When you type a search term, matching **notes** and **chat attachments** also appear here, in their own sections.
    - The folder the current pane is showing is highlighted in the list.
  - **Splitting panes**: The buttons in the top row choose one pane, two side by side, two stacked, or four. The pane you click is the "current pane" (with a blue border).
  - Switching to another tab and back, or quitting and restarting the app, keeps the pane layout and the folders and tabs open in each pane (folders deleted in the meantime are dropped).
  - **In each pane**: tabs on top (+ for a new tab, or right-click a folder > Open in new tab), below them back, forward, up and refresh buttons and the **path bar** (click to go to that folder), a pin (favorites) button, a new folder button, and at the far end **that pane's search box**. The bottom row shows the number of items and the count and total size of the selection.
    - **Pasting a path to go there**: Click an empty part of the path bar (not a folder name), or press ⌘/Ctrl+L (also Alt+D on Windows), to edit the path as text. Write something like `D:\UCHEFD\source\tasks\REQ-20261218-01`, `/Users/me/Documents`, `~/Documents`, or `\\server\share\folder` and press Enter to go there. You can also click the path bar and paste right away. Surrounding quotes, a trailing `\` or `/`, and `file://` addresses are accepted. If you enter a file path, it goes to the folder containing that file and selects the file. Esc cancels.
  - **Browsing inside a folder**: Open a folder by double-clicking or pressing Enter. A single click on a file shows it briefly in the right preview, and a double click or Enter keeps it as a tab. View hidden files with "Show hidden files" below.
  - **Search**: Type in the search box at the end of each pane's path bar (when empty it shows the current folder name, such as "Search in Box"), and the current tab of that pane changes to the results (with a folder column). When the pane is narrow, only the magnifier shows (hover to see "Search this folder"), and clicking it expands the search box. ⌘/Ctrl+F goes to the search box of the current pane. Esc or "Back to …" in the path bar returns you to the original folder.
    - Where to search is the **This folder | Everywhere** switch on the right side of the search box, and the highlighted one is in use. **This folder** (default) searches inside the current folder; in the filter row that opens below the path bar when you click the search box, turning off **Include subfolders** (on by default) searches only directly inside that folder. **Everywhere** searches all the places set in settings (see "Where to find file names" below). For the filters (type, modified, size), picking only a type (for example Documents) lists everything of that type.
    - When searching down into subfolders: if the app's name index contains that folder, it searches the index directly. If not, it narrows Spotlight on Mac, or Everything on Windows, to that folder, and if that is not possible, it scans the folder itself. When it scans a very large folder directly, it finds only part of it and tells you so.
    - **Search is separate for each tab.** Even if you click another pane or another tab, the earlier tab's results and search box stay (for example, the first tab of the left pane shows "estimate", the second tab shows "contract", and the right pane shows a folder). A searching tab shows its search term and a magnifier where the tab name would be. Where to search and the filters are also separate per tab, and closing a tab discards its search. A new tab opened with + starts with an empty search.
    - When there are many tabs, they get narrower and then scroll sideways (the mouse wheel scrolls too). The + button is always at the right end of the tab strip.
  - **Table**: Click a header to sort by that column (click again to reverse, and once more for the original order), and drag the border between headers to change the column width. When a pane is narrow, the Kind, Modified and Size columns are dropped in turn so the name stays visible.
  - **Managing files**
    - **Drag** onto another pane (or a folder row, or the path bar) to **move**, and hold ⌥ (Ctrl on Windows) while dropping to copy.
    - Copy or cut with ⌘/Ctrl+C and X, then paste in the target folder with ⌘/Ctrl+V. The right-click menu also has "Copy to / Move to the other pane".
    - F2 renames, ⌘/Ctrl+Shift+N makes a new folder, and Delete (⌘⌫ on Mac) **moves to the trash**. There is no way to delete permanently.
    - If the same name exists, copy and move avoid it with "name (2)". For files you moved or renamed in the app, links in notes follow along.
  - **Right preview**: It appears when you open a file, you change its width by dragging the border, and you hide it with the button at the right of the top row. When no file is open, it collapses and the explorer uses the full width.
  - **Selecting several**: ⌘/Ctrl+click for one at a time, Shift+click or Shift+↑↓ for a range, and ⌘/Ctrl+A for all. The right-click menu opens, copies, moves, trashes, copies links, copies paths or pins them all at once.
  - Keys: ↑↓ move, Page Up/Down, Home/End, Space peek, Enter go in or open as a tab, ⌘↑ (Alt+↑ on Windows) parent folder, ⌘[ ⌘] (Alt+← → on Windows) back and forward, ⌘/Ctrl+Enter default app, ⌘/Ctrl+Shift+Enter show in folder, ⌘/Ctrl+Shift+C copy path, ⌘Y on Mac Quick Look, Esc clear the selection.
- **Opening files with Krillspace**: When you install it, Krillspace tells the OS it can open Markdown files (.md). Right-click a file in Finder or File Explorer and choose "Open With" > Krillspace: the app comes to the front and the file opens in the **Files** preview (even if it is outside the notes folder). To always open them with Krillspace, on a Mac use Get Info > Open with > Change All; on Windows use Open with > Choose another app > Always use this app. The app never makes itself the default. To keep it as a note, click "Copy into notes" above the preview (the original stays as it is). On Windows this works only when you installed with the installer (exe); if you unzip the zip, Krillspace does not appear in the list.
- Choose **where file names are searched** in **Settings > File search**.
  - **Only the folders below**: Searches only the "Folders to scan" in settings, using a list of names the app builds. If you picked folders yourself, this is the setting from the start.
  - **All of this computer**: Searches the whole computer with Spotlight on Mac, or Everything on Windows (if it is installed and running).
    - If Everything is missing or off on Windows, **the app indexes file names on the drives itself** (all local disks; it skips the Windows folder, the Recycle Bin, system folders and each user's AppData). The first time takes a few minutes, and until then only the folders to scan are searched. Once it is built, results appear as you type, and files that change while the app is running are reflected right away.
    - If you want to use the app's index even when Everything is present, turn on **Use the app's own index even if Everything is installed** in Settings → File search (visible when where to search is "All of this computer"). When it is on, Everything is not used.
    - The index uses only a few dozen bytes per file (around 50MB for a million files). It is locked with this device's storage key and used right away the next time you turn it on, and changes made while it was off are rescanned in the background and reconciled.
- **Where it searches** is shown by a small label in the top row of the file view ("All of this computer" or "N folders"). Clicking the label opens that setting.
  - If you searched "Everywhere" and nothing came up, the results area shows where it searched, along with "Choose folders to search".
  - **Content** search in documents always searches only the documents in the "Folders to scan".
- Search terms: a name, `ext:pdf;docx` (extensions), `path:folder`, `"a name with spaces"`, `type:doc` (kind: doc, image, media, zip, code), `folder:` (folders only), `dm:today`, `dm:7days`, `dm:2026-11`, `dm:>2026-11-01` (modified date), `size:>10mb`, `size:1mb..5mb` (size). A date, size or folder condition alone does not search, so add a name or an extension.
- The app previews images, PDF, video, audio, text files, Word, Excel, PowerPoint and Hangul (hwp, hwpx) inside the app.
- "Add to note" in the preview inserts a link to that file in the note you viewed last. The link follows the file if you move it.
- Attachments and notes posted in chat also appear in file search.

## 5. Terminal

- It is a real shell inside the app (a login shell on Mac, PowerShell on Windows; change it in **Settings > Terminal**).
- It has tabs, split panes and groups (grouping tabs by job). When you restart the app, the layout and folders come back (programs that were running do not restart).
- The dot before a tab: a blue dot means working, an orange dot means waiting for you, and a green dot means it finished while you were not looking.
- **Copy and paste**: drag to select text, then right-click > **Copy**, **Paste**, **Select all**. On Mac use ⌘C and ⌘V. On Windows, **Ctrl+C** copies when text is selected (with nothing selected it still stops the program). Ctrl+Shift+C also copies, and **Ctrl+V** or Ctrl+Shift+V pastes. Inside programs that use the mouse, such as claude, hold Option (Mac) or Shift (Windows) while dragging to select.
- ⌘/Ctrl+click a file path in terminal text to open that file in the preview.
  - Even when a narrow terminal splits a long path across two lines, it is treated as one path.
  - Even when the path is incomplete (broken at a space in a folder name, or relative to a different folder), the app looks for a file with the same name under that terminal's folder and opens it. If several files share the name, it picks the one whose path overlaps the most, then the one modified most recently.
- File paths in the AI tab conversation and in the quick AI question window answers are also opened by clicking, in the same way (relative to the work folder where that conversation ran). Pictures the AI shows with `ui_show` in a Work tab conversation open under the answer. Documents, notes, tables and reports stay under the answer as cards and also stack as tabs in the "Preview" panel on the right of the Work tab, without changing screens. Switch between them by clicking the tabs, and read notes and files right there. For a note, use "Show in the Notes tab" (opens that note as a tab in the Notes tab without copying it) and "Show in the Files tab" (the Files tab goes to the folder containing that note file and selects it); for a file, use "Show in the Files tab". For other links such as channels and events, click "Open in its tab". Markdown text can be saved as a note. Up to 8 tabs are kept, and when you close them all, the icon at the top disappears. Right-click a tab for **Close tab**, **Close other tabs**, **Close tabs to the right** and **Close all tabs**; a middle click also closes it. What an AI started in the terminal shows still appears in the preview panel on the right of the screen, as before.
- In the Work tab, a **note or file link** in an AI answer, when simply clicked, opens in the "Preview" panel on the right without changing screens. **⌘ (Ctrl on Windows) + click** opens it in the Notes tab or Files tab.
- Click the path under the name in the file preview header to copy the file's full path.
- The file preview header shows only Find (Markdown and text files), Full screen and Open. The rest (Show in the Notes tab, Show in the Files tab, Insert link in note, Copy into notes, Copy link, Quick Look, Show in Finder / Explorer) are in the ⋯ "More actions" menu at the far right.
- **Full screen view**: Click the full screen button (↗↙) in the header of a note, a file preview or a panel the AI showed, and that panel covers the whole app window. Click it again or press Esc to return it to its place (the text you were writing and the scroll position are kept).
- Clicking a note file inside the notes folder in the Files tab no longer switches to the Notes tab. It shows in the right preview. To edit it, click "Show in the Notes tab". The note header in the Notes tab also has a "Show in the Files tab" button.
- **MD files outside the notes folder are also viewed in the Notes tab**: In the Files tab list, right-click a `.md` file > **Show in the Notes tab** (also in the ⋯ menu of the preview) to open the file in place, without copying, as a tab in the Notes tab (read-only; a note inside the notes folder opens as a note you can edit). To make it a note you can edit, use "Copy into notes".
- Links in an MD file preview work with a simple click. A link written with a relative path, such as `[Next](next%20doc.md)` or `../folder/doc.md`, is looked up relative to the folder containing that file and opened (as a note if it is a note in the notes folder). If the file does not exist, you are told.

## 6. Chat and workspaces

### Creating a workspace

1. In **Settings > Account & workspaces**, click "Create workspace".
2. Choose a name and a **group password** (at least 4 characters). The group password is not stored in the app, so remember it separately.
3. The device that created it becomes the **admin device**. In "Invite" in the workspace settings window, copy the **invite code** and send it to the people who will join. Tell them the group password **by a different route** from the invite code (by voice, or in another messenger).

### Joining

1. In **Settings > Account & workspaces**, click "Join with invite code".
2. Enter the invite code and the group password.
3. On the same network, you can leave "Member device address" empty and the app finds it by itself. On a different network, you connect through a signaling server or a shared folder (see chapter 7 below).

### What you can do in chat

- Channels (public and private), DMs, thread replies, reactions, mentions, pinning, editing and deleting
- **Message tool row**: Hover over a message and a small tool row appears at its upper right (react, reply, pin, more). Edit, delete, create an event, make a task, save to notes and copy link are in **More (three dots)** or the right-click menu. Even if you narrow the thread panel, the tool row appears inside the panel.
- **Pinned messages**: A pinned message gets a light background and "Pinned by ○○" above it. Click the pin button in the channel header to open the list of pinned messages, and click a message in the list to **jump to it and briefly highlight it** (for an old message, it loads earlier messages to reach it; for a reply, it also opens the thread).
- Messages from the same person within 5 minutes are grouped without repeating the name (hover to see the time at the left), and a divider appears when the date changes.
- File attachments, and the channel's **shared notes** (notes several people edit together)
- Sharing events (the event button in the input box), and creating events and tasks from messages
- Reply to an event card posted in chat with Going, Maybe or Not going. To see who chose what, click the list button on the card and view it in the window
- Group channels into sections, and right-click a channel to pin it
- **Leaving a channel and removing it from my list**: Right-click a channel and leave, and it moves to "Archived / left channels" under the list (it is hidden on this device only, and no one is notified). There, right-click the channel you left and choose **Remove from my list** to remove it from that list too.
  - When you open a channel you left (whether from the list or through a #channel or message link), you do not see its conversation or tabs, only the "Rejoin" prompt. When you rejoin, you read and write as before.
  - Only **my list on this device** is removed. The channel and its messages stay as they are and remain visible to others. Only a channel admin can delete the channel itself, in the channel settings.
  - To undo it, use the button at the right of the "Archived / left channels" row to open the **Channels removed from my list** window, and either put the channel back in my list or rejoin it right away.
- **Channel tabs**: There is a tab strip above the channel. The first one, "Messages", is the conversation as it is now, and "+" adds a tab.
  - **Note**: Choose notes from that channel. With one, clicking the tab opens it right away; with several, a list appears and the note you pick opens in that tab.
  - **Link**: Enter a site address (the name can be left empty). With several, you choose from a list. Choose **Open links in**: **Your browser** (the browser you normally use) or **App browser** (a small browser window inside the app. Logins stay in the app on this device, so it suits internal sites you log in to once and keep using, such as groupware or a service desk). For a tab visible to everyone, your choice applies to the other people in the channel too (apps version 0.2.19 and below open it in the default browser).
  - **Plugin**: Shows the screen of a plugin that has a channel tab place in that tab. People who do not have that plugin see a prompt to install it.
  - For each tab, choose **Only me** (it exists only on this device and does not appear on other devices) or **Everyone in this channel**. Tabs visible to everyone are added and edited by people who can post in that channel (only admins, in a channel only admins can post to). A tab with an eye icon is one only you see.
  - Hover over a tab and a pencil button appears to edit or remove it. You can have up to 10 of each kind.
- **Form messages**: The form button in the input box shows the list of forms for that channel. Pick one, fill in the fields and send, and it is posted to the channel as a card (this works in replies too).
  - **New form**: Set the name and fields in "New form" in the list. For fields, choose from one-line text, long text, date, date and time, checkbox (choose several) and pick one, and turn on "Required" for fields that must be filled in.
  - For each form, choose **Only me** (it exists only on this device) or **Everyone in this channel**. A form for everyone is created and edited by people who can post in that channel. Hover over a form in the list and a pencil button appears to edit or delete it.
  - You cannot edit a form message you sent (delete it and send again). Editing or deleting a form does not change messages already sent.
  - In an older version of the app without forms, the same content appears as text.
  - **Person field**: The field type "Person" is a box where you pick people from that channel (for example, an approver). The people you pick are mentioned in that message.
- **Workflow (response buttons on a form)**: If you turn on **Workflow** when making a form, messages sent with that form get response buttons (Approve and Decline at first).
  - **Who responds**: If you choose a person field (one that must be filled in) as the "responders", only the people named there can click. If you do not choose one, anyone in that channel can respond.
  - **Next step for each button**: Set up to 5 steps in order: reply in the thread, post to another channel (together with the card of the original request), open a link, or open another form (fields with the same name are filled in when it opens). To branch, give each button a different step; to chain stages, use "Open another form" to open the next form (which also gets a workflow).
  - **Channel to post to**: You can have it post to a channel different from where the form was filled in (for example, #approvals).
  - **One response**: It asks once before you click, and after someone responds, the button area records who responded with what. It cannot be changed. If two people click almost at the same time, only the first one is kept.
  - Because there is no server, the next step is done by **the app of the person who clicked the button**, under that person's name. So the responder must be able to post in the channel it posts to.
- Chat input box: Enter sends, Shift+Enter makes a new line

### Roles

Admins change settings and manage people. Members read and write. Read-only members can only read.
Changing roles, removing members, revoking devices and changing the group password can be done only on the admin device.

### Leaving a workspace

Click **Leave** at the bottom of the workspace settings window. It asks once and then you leave.
- When you leave, you are removed from the member list, and this workspace's conversations, shared notes and files are **deleted from this device**. Files in the shared folder are left as they are. Messages you wrote remain for other people.
- It removes you from the members when the admin device is on, and at that point this device's data is deleted. If the admin device has not been seen for more than a week, the data is deleted anyway.
- An **admin** must first hand over admin to another member with "Hand over admin" in the member list, and then leave.
- In a workspace where you are the only one left, leaving is the same as deleting it.
- To get back in, you need a new invite code.

---

## 7. Three ways devices connect

Krillspace has no central server. Devices exchange records with each other to stay in sync, and there are three ways to do it.
**You do not pick one. All three run at the same time**, and a record that arrives by any route is verified by its signature and sequence number and enters only once.

| Route | How | Good for | Do both devices need to be on at the same time? |
| --- | --- | --- | --- |
| **Direct connection** | Connects straight to the other device's listening port (default 47801) over TLS. On the same network, LAN discovery finds it by itself | The same office, the same Wi-Fi | Yes |
| **WebRTC** | Exchanges connection info through a signaling server, then punches through NAT. If that fails, a TURN server relays | Different networks, such as home and office | Yes |
| **Shared folder** | Each device appends its records to a folder such as Google Drive, Dropbox, OneDrive or a NAS, and the other devices read it | When they are not on at the same time, or when ports and firewalls are all blocked | **No** |

### Direct connection setup

- **Settings > Network**: Set the listening port and LAN discovery (you must restart the app after changing them).
- If they are on the same network and cannot find each other, add the other device's address in the workspace settings window. Example: `192.168.0.12:47801` (the port shown in "Invite" on the other device).
- On Windows, the firewall asks the first time whether to allow incoming connections. You must allow it for other devices to connect.

### WebRTC setup (between different networks)

The admin sets this in **Connection servers** in the workspace settings window. The values are synced to all members.

- **Signaling server**: Only passes connection info so two devices can find each other. The content is encrypted, so the server cannot read it. Without a signaling server, connection info is exchanged through the shared folder, which takes longer.
- **STUN server**: Only tells each device its public IP address. No messages or files pass through it. You can turn on "Also use public STUN servers (Google, Cloudflare)".
- **TURN server**: Relays the connection when a strict company firewall prevents a direct connection. It passes traffic encrypted, so the TURN server cannot read the content either.
- An invite code made after you set a signaling server also contains the signaling server address, so the person joining does not need to enter it separately.

### Shared folder setup

1. Create a folder that only workspace members can see in Google Drive, Dropbox, OneDrive, a NAS or similar, and share it with the members.
2. On each device, in the workspace settings window, choose that folder (the location synced to this computer) with **Shared folder > Choose a folder**.
3. Now devices exchange records through that folder even if they are not directly connected.

What to know about the shared folder:

- **The folder alone** is enough for chat (messages, replies, reactions, edits and deletes, mentions), attachments, shared notes, channels, member management, key rotation, and new people joining (when the admin device is watching that folder).
- **What the folder alone cannot do**: "typing…" and online indicators, the "Busy" indicator (signals for moments that are not stored), and adding my own device (the two devices must verify each other directly).
- It is as slow as the drive app is at moving files. Usually a few seconds to about a minute. If something does not arrive, check the sync status in the drive app.
- Everything written to the folder is encrypted. Neither the drive company nor anyone else who can see the folder can read the content, and a private channel can be opened only by that channel's members.
- If you removed someone from the workspace, remove them from the folder sharing as well.
- Many attachments take up drive space.

### Which combination to use

| Situation | Recommendation |
| --- | --- |
| One office, the same Wi-Fi | Direct connection alone is enough (no setup) |
| Several places, such as home and office | Signaling server + public STUN. If the company firewall is strict, add TURN |
| You do not want to run a server, or you are on at different times | Shared folder |
| Most robust | All three. Direct connection at the office, WebRTC outside, and the shared folder for what happened while devices were off |

---

## 8. Calendar

- **My calendar**: Create events inside the app without a plugin (stored on this device only).
- **Attaching an event to a project**: You can attach any event to a project, whether it is in my calendar or in Google or Outlook. Click an event in the Calendar tab and a **Project** row appears under the cell; pick a project with **+** to attach it and remove it with **×**. You can attach one event to several projects.
  - If you ask the AI in a project conversation in the Work tab to create an event, it is attached to that project automatically (events created in a conversation of the default project are not attached).
  - You can also choose a **project** in Quick add event and in the add event form (you do not have to).
  - The app does not change events in the service. What you attach is recorded inside the notes folder (`.krillspace/calendar-projects.json`), and it follows if you move the notes folder or share it with other devices. Content such as event titles is not recorded.
  - Events not attached to any project collect in the events and deadlines widget of the **default project**, where you can pick a project and attach them (see "Events and deadlines" below).
- **Quick add event** (⌘/Ctrl+Shift+E or "Quick add event" in the command palette): Write it in one line and the app reads the date, time and length and keeps the rest as the title. How it read your text is shown right below, and Enter adds it. ⌘/Ctrl+Enter opens the add form with those values filled in (when you want to add a place or reminder).
  - After adding, "Event added" with the title and time appears briefly at the lower right of the screen. Click **Open** to open that event. If it cannot be added (no title, a service error and so on), the reason appears in red text inside the window and what you wrote stays.
  - If you press ⌘/Ctrl+Shift+E while using another program, a small window appears where you can write right away. After you add, "Event added" shows briefly in that window and it closes by itself. If you want it only in the app window, turn off the globe on that row in Settings > Keyboard shortcuts.
  - Examples (the Korean ones are input the app parses; glosses in parentheses): "내일 오후 3시 회의" (tomorrow 3 pm meeting), "12/20 14:00-15:30 설계 검토" (12/20 14:00-15:30 design review), "금요일 10시 반 면접 1시간" (Friday 10:30 interview, 1 hour), "다음주 월요일 종일 워크숍" (next Monday all-day workshop), "3일 후 마감" (deadline in 3 days), "tomorrow 3pm sync for 30 min"
  - If there is no AM or PM, times from 1 to 6 are taken as PM (if you add a leading 0, as in 09:00, it is taken as written). With no time, it is all day, and with no end, it is one hour. If a time written without a date has already passed today, it is set for tomorrow.
  - When the app is in the background, pick Event (⌘/Ctrl+3) in quick capture (⌘/Ctrl+Shift+Space) and write it the same way, and it is added right away.
- **Connected calendars**: When you turn on the Google Calendar or Outlook plugin, those events appear too.
- **Multi-day events**: An event spanning two or more days (all-day or timed) is not cut up by day but shown as one bar. When it crosses into a new week, it continues on the next week's row, and clicking the bar opens the event.
- **Month view height**: By default, a week with many events gets taller to fit them (a week with none stays short), and the calendar scrolls if it overflows, so every event is shown without being cut off. If you turn on **Simple view** (the shrink icon) in the top row, the calendar fits the screen height, and events that do not fit in a cell show as "+N more". The app remembers your choice.
- **Reminders**: Choose a reminder time for each event (default 10 minutes before).
- **Hold notifications during an event**: During an event, chat notifications are held back instead of shown. You can turn off "hold notifications" for each event, and while they are being held, click the event status button in the left icon strip (a bell with a slash) to release them right away or to see the held notifications.
- You can share an event to chat, or make a note from an event (**Create event note**).

## 9. AI integration

Krillspace does not call AI models directly. **An AI agent that you run in the app's terminal** (for example Claude Code) connects to the app and works with your notes, files, chat and calendar.

1. Open the terminal (Ctrl+\`).
2. In the terminal panel, use "Set up AI connection" (or "Create the AI agent connection file" in the command palette) to create `.mcp.json` in your notes folder.
3. Run the agent in that terminal. The app's tools (find, read and write notes; find and read files; chat; calendar and so on) now appear.

- **Choosing an agent and checking the install**: The app's AI features hand work to **Claude Code** or **Codex** (the OpenAI Codex CLI). Choose one under **Settings > AI** in "Agent". That program must be installed and signed in on this computer (notes, chat, calendar, tasks and search work without it). Below the choice you see whether it is installed, its version, and whether it is signed in.
  - Install Codex with Node.js (npm): `npm install -g @openai/codex`. Sign in with `codex login`. The app uses this computer's Codex settings as they are. The MCP servers, skills, subagents, slash commands and hooks you added to a project are passed in by the app for that conversation only (it does not change `~/.codex`). An old version without `codex app-server` cannot receive them, so update to a newer version.
  - If a task ends with "The agent's sign-in has expired", the login token changed, for example because you signed in again somewhere else. Sign in again in the terminal (for Claude Code, run `claude` and then `/login`; for Codex, run `codex login`) and send the request again. If it already works in the terminal, just send it again.
  - If a task ends with "This account cannot use the chosen model", the model set in the project's ✏️ model field (empty means the agent's default) or in the agent's own settings file is not available on your account. Clear or change the project's model. If the project has no model, edit or remove the `model` line in `~/.codex/config.toml` for Codex or `~/.claude/settings.json` for Claude Code (the app does not change those files).
  If the agent is not installed, you see the install command for this computer (Mac or Windows). **Install in terminal** puts that command into a new terminal tab (you press Enter yourself), and the ↗ button next to it opens the official install guide in your browser. After installing, check again with ↺. The Work tab shows the same notice on one line.
- **Letting the AI operate websites for you**: Ask something like "Sort out what came in today on the service desk" or "File this as a ticket with this content". The AI then reads pages, clicks and enters text in the **app browser** (a browser window inside the app that keeps your sign-ins).
  - An approval window appears for each site and shows, step by step, what the AI wants to do on which site. **Allow once** covers that one step only. If you choose **Allow this site for this task**, this conversation (or terminal) is not asked about that site again until you quit the app. If the AI moves on to another site, it stops and asks again.
  - The window opens behind the one you are using, and a blue arrow (a virtual mouse) shows what it clicks. It does not use your mouse or keyboard, so you can keep doing other work.
  - Press **Stop** under the address bar, or close the window, and it stops at once. Any permission you gave for this task is cancelled too.
  - The AI does not handle sign-in, passwords, card numbers, verification codes or file pickers. Enter them yourself in that window and then tell the AI to continue. You also have to click any confirmation dialog the site shows.
  - Instead of sending screenshots, the app gives the AI only the text of the page, and after a click it gives only what changed. This uses fewer tokens. If you also say what you are looking for ("only the printer ticket"), the AI reads just that part and uses fewer still.
  - **Taking pictures of a page**: Ask "Capture this page and show me", "Capture the whole page" or "Capture just the price table". The picture appears under the answer (on the phone too). It is saved as a PNG in the `screenshots` folder of the project's work folder (or the notes folder if there is no work folder). The bottom of a very long page may be cut off.
  - To block this entirely, go to ⚙️ (**Project settings**) in the project panel > **What AI can use** and set **App browser** to blocked.
- **Approval**: Reading happens right away. Writing (editing a note, sending a message and so on) runs only after you allow it in an approval window in the app. The approval window waits for 2 minutes, and if there is no answer the action does not run. If you stop the AI before that, the window disappears. If you choose "Always allow in this project", you are not asked again in that project only (other projects still ask). Take it back with the trash button under **Always allowed** below that project in the Work tab, or in **Settings > AI**. Changing project settings has no "Always allow" and asks every time.
  - What the AI (Claude Code) in the Work tab does in the work folder (reading and editing files, running commands) runs without asking as far as you chose under **On its own** in the project's ✏️. Anything beyond that is asked in the same approval window. Example: in a project set to "App tools + read files in the folder", if the AI tries to write `plan.md`, the "Create or overwrite a file" approval window shows the file name and content. You can remember file writes and edits with "Always allow". Running commands differs from command to command, so it asks every time. Codex CLI does not use this approval window and does nothing outside the range you chose.
  - **Choosing the AI per conversation**: On the start screen of a new conversation, choose **Claude Code** or **Codex** to handle that conversation. At first, the one chosen in Settings > AI is selected. It is fixed when you send the first message and cannot be changed afterwards (only that AI remembers what was said before). If you change the setting, existing conversations continue with their original AI. In a project that mixes both AIs, the conversation list on the left shows which AI each one uses. You can also choose it in **New conversation** on the phone. Once a conversation has started, its title row shows the AI and the model it actually used, for example "Claude · Opus 5.5" (on the phone, under the title). The model name appears after the AI receives the first message.
  - **Changing the model midway**: Click the AI's name in the title row to see the models that AI can use. The one you pick is used for that conversation only, starting with your next message, and the conversation so far carries on. **Default** is the model entered in the project's ✏️, or if there is none, the default model of Claude Code or Codex. On the phone, tap the name under the title. The model name you enter in the project's ✏️ applies only to the AI chosen in settings.
  - **Pictures and files the AI shows**: When the AI makes a picture or finds a file to show you, it appears under the answer. Pictures open right there (side by side if there are several), and clicking one enlarges it; use ←→ to move between them. Documents, notes and text appear as cards with their names, and clicking one opens it in the "Preview" panel on the right. They stay in the conversation, so you can see them again later. Files and notes open the original, so they no longer open if the original is deleted. Only files in the work folder and the notes folder can be shown, and the app does not load pictures from web addresses: the AI has to save the picture as a file first. The phone shows the same under the answer.
  - **Artifacts**: If you ask for something to keep or keep editing (for example "Make a page that shows this month's schedule at a glance" or "Draw this flow as a flowchart"), the AI creates it as an artifact and shows it in the panel beside the conversation. It can be a web page, a document, a flowchart, a picture or code.
    - To change it, ask in the conversation. Each change creates a new version, and the **‹ ›** buttons at the top let you view and restore earlier versions (the latest 50).
    - The icons at the top let you view the source, copy, save as a file, save as a note (documents and flowcharts), and delete.
    - An artifact button stays under the turn that created it. The box icon above the Work tab collects everything that was made. At first it shows everything made in the current project, regardless of conversation. Turn on **Every project** to see other projects' artifacts too. Things you ask for in the terminal are collected here as well.
    - On the phone, collect and view them from the stacked-paper icon above the **Work** tab, in full screen.
    - The program inside an artifact runs in a separate sandbox that cannot reach the app's data or the internet. So it cannot load pictures or live data from outside sites, and anything you type into it is erased when you close it. If you click a link inside, the app shows the address and asks whether to open it in the browser.
  - **Conversation mode**: Choose it per conversation with the mode button (shield icon) in the input box. A new conversation starts in **Normal**, and the mode you choose stays with that conversation.
    - **Normal**: As described above, the AI does by itself what the project settings allow and asks for anything else in an approval window (Codex does not ask and does not do it).
    - **Plan only**: The AI changes nothing and only answers with a plan. It blocks, without asking, not only editing files and running commands but also app features that change notes, chat or the calendar. If you click **Go ahead with this plan** under the answer, the conversation switches to Normal and "Go ahead with the plan above" is sent in the same conversation to carry it out. Codex has no plan mode, so it is made to plan in a read-only state.
    - **Without asking**: It edits files and runs commands without asking. Use it only in folders you trust. App features such as posting to chat or editing notes still show an approval window in this mode.
    - Only a person changes the mode. The AI cannot change it by itself. Tasks you hand over with ✨ and that end up as a result card always run in Normal. For schedules, you choose the mode per schedule (see **Schedules** below).
- **AI access per workspace**: In **Settings > AI**, you decide for each workspace whether the AI can see chat.
- **Work screen** (⌘/Ctrl+1, the app's first screen): This is where the AI lives.
  - Type a request in the top box, such as "Prepare for tomorrow's meeting" (⌘/Ctrl+Shift+A jumps straight there). The app runs the agent in the background, and your message and its answer pile up as a **conversation** of the current project. If you send a follow-up, the AI remembers the earlier conversation and carries on (Claude Code's conversation resume). The project's prompt buttons go to the same conversation.
  - One project can have several conversations (one per request). In the **Work** list on the left, a project's conversations appear under it, and clicking one switches to it (if it belongs to another project, the current project changes too). Start a new one with **New conversation** at the top (or **+** below the input box).
  - **Collapsing and expanding**: Use the project name or the chevron (›) on the right to collapse or expand a project. Clicking the project name or the plugins, MCP servers and always-allowed actions under it does not change the project, so you can expand another project just to look, and the conversation you were viewing stays as it is. Under a project, **Plugins**, **MCP servers**, **Conversations** and **Always allowed** are all collapsed at first, and each row shows how many items it holds (the conversations row shows a dot if one is answering or unread). Click a row to expand it. The **+** on the conversations row opens a new conversation while the row stays collapsed. The stacked-chevron button in the **Work** title row does **Expand all** (it also expands groups of projects you create later) and **Collapse all**. The collapsed state is remembered on this device.
  - Each conversation runs separately. While one conversation is answering, you can give instructions in another. A conversation that is answering shows a blue dot, and one that finished while you were not looking shows a green dot (if another project has such a conversation, a dot appears next to that project's name). You can stop one with the stop button.
  - **Adding instructions while it works**: If you send a message while the AI is answering, it does not start a new turn. The message goes into the work in progress (for example "Put it in a table" or "Skip the remaining steps"). The AI reads it at its next step, takes it into account and carries on. The message you sent appears small under your message in the conversation as "Sent while working", with its current state next to it: **Waiting** (sent, the AI has not picked it up yet), **Passed on** (the AI got it and works it into this answer) or **Not confirmed** (the answer finished before the AI said it got it; if the answer does not reflect it, send it again). If the answer had just finished and the message could not be passed on, it appears as "Not passed on", so send it again. A message with a file attached can be sent only after the answer finishes. This works with both Claude Code and Codex (for Codex, you need a newer version with `codex app-server`; with an old version, send after the answer finishes).
  - **Waiting for background work**: If the AI leaves subagents or long commands running in the background and answers first, the turn does not end until that work finishes, and it shows "Waiting for work running in the background". The time keeps counting and you can still stop it. When the work finishes and the AI writes more, that answer is added below the earlier one. What the AI and its subagents write while working appears only as a faint line under the answer, not in the answer. While it waits you cannot add instructions to the AI, so a message you send then waits above the input box as "Sends when the AI finishes" and goes as a new turn when the turn ends (click x to keep it in the box instead).
  - **Step list**: When you hand over work with several steps, the AI splits it into steps and shows them as a list above the answer. A finished step gets a green check, the step in progress is shown in bold, and the top line shows how far it has got, for example "Steps 2/5". The list stays in the conversation after the answer finishes, and you can click the top line to collapse or expand it. The AI decides whether to split the work, so simple questions have no list. This works with both Claude Code and Codex.
  - **Handed-off work**: When the AI hands work to subagents or runs commands in the background, they appear one per line in the same box, with "Handed off 1/3" at the top. They are indented under the steps with a line on the left, so you can tell they are work the AI handed off. A subagent shows its kind (Explore, for example) in small type next to its name, and while it works, a faint line below shows the last thing it wrote. Work in progress shows the last tool it used and how many tools it has used on the right; finished work shows a green check and how long it took (a red x if it failed, a dashed circle if it was stopped). Handed-off work appears even when the AI makes no step list. For now this works only with Claude Code.
  - In the header above the conversation, rename it with ✏️ (for example "Site A / Kim / Batch delay") and fold it as **Done** with ✓. A folded conversation is not deleted. It stays in the list under "Done n" (where n is the count), and you can open it to bring it back or just keep talking in it. The trash button deletes the conversation.
  - **Pinning conversations**: Pin a conversation you open often with the pin button in the header above the conversation (or the pin that appears when you hover over it in the list on the left). A pinned conversation sits at the top of the list with a pin, and it is not deleted when old conversations are cleared because there are too many. Folding it as done removes the pin.
  - Conversations remain after you restart the app (they are locked to this device). If you change the project's work folder, the next message starts fresh.
  - Set how long a task may run under **Settings > AI > Long tasks**, so long tasks are not cut off. The default is "Stop only if the agent hangs" (20 minutes), which is a timeout for one task you handed over. While the agent reads, writes and runs commands, it is left alone however long that takes. It is stopped only when the agent itself puts out nothing for 20 minutes (for example a command that hangs). Pausing the conversation yourself does not count. "Stop after a set time" stops the task once that many minutes have passed since it started, even if it is still working, and "Don't stop" leaves it until it finishes (use the stop button if it seems stuck). When a task is stopped, the conversation shows the reason, and you can tell it to continue.
  - When an agent (Claude Code or Codex) hits its **usage limit**, that turn appears as a card. The card shows the time the limit resets (as reported by the agent), a **Continue automatically when the limit resets** checkbox, and a **Try again** button at the bottom right. If you check the box, the app sends the same message to the same conversation 1 minute after the reset time (the app must be running). If you leave it unchecked, nothing happens until you press Try again later. After you restart the app it forgets what to resend, so write it again in the input box and send it. The same card appears in the phone's Work tab, where you can also check the box or try again (the PC app does the sending).
  - Set how many conversations to keep under **Settings > AI > AI conversations**. The default is 200 per project. When you exceed it, starting a new conversation deletes the oldest ones first (folded ones first). If you turn off **Delete old conversations automatically**, all of them stay until you delete them yourself. You can always delete a conversation yourself: with the trash in the conversation header, or with the trash that appears when you hover over a conversation in the list on the left.
  - **Ask the AI quickly**: While you use another program, press the global shortcut (Windows Ctrl+Alt+Space, Mac ⌃⇧Space; change it in Settings > Shortcuts) and a small window opens. Type a question and press Enter to ask it in a **new conversation** of the current project. The answer appears right in that window. If you type more, it continues that conversation.
    - **Tab**: Switch project (filter by name). This does not change the app's current project.
    - **↑↓**: Pick one of that project's conversations in progress. Type and press Enter to ask in that conversation. Press Enter on an empty box to open that conversation.
    - **⌘/Ctrl+Enter**: Open that conversation in the app's AI tab. **⌘/Ctrl+N**: New question. **Esc**: Go back one step, and close at the last step.
    - **Attaching files and pictures**: Paste into the box (screenshots too) or drag onto the window. To drag a file in from another program, first turn on the **pin** below. With the pin on, the window stays open even when you click elsewhere.
    - If the pin is off, the window hides when you click elsewhere, but the AI keeps answering. Press the shortcut again and the conversation you were viewing comes back as it was. If an answer finishes while you are looking at neither the app nor this window, you get a system notification (clicking it opens that conversation).
    - If the AI tries to change something, an approval window appears in the app window, and the quick question window shows "The AI is waiting for your approval in the app" (click it to go to the app window).
  - **Screen layout**: There is only one scroll area, in the middle. At the top are the current project and the view picker (**Conversation**, **One-off Q&A**), and at the bottom is the input box, always in the same place. The input box does not move however long the conversation gets, and a long answer makes the screen longer instead of scrolling inside the answer. When a new answer arrives, the view moves to the bottom, unless you are reading further up, in which case it stays. The input box starts as one line and grows as you type. Suggestions and prompt buttons sit on one line above it (scroll sideways if there are many). If you open the terminal large and the space gets short, the suggestions line folds away to leave room for the conversation.
  - **Where to put Today**: The Today panel (pending approvals, today's events, tasks, unread conversations) sits on the right by default. Move it **left, right, up or down** with the four buttons in its header. Placed above or below, the cards become a low strip side by side. Drag the border between the Today panel and the conversation to resize it (the width when it is at the side and the height when it is above or below are remembered separately), and double-click the border to go back to the default size. The position, size and open or closed state are remembered on this device.
  - **Conversation** view: This is the current conversation of the current project. **One-off Q&A** view: This is for asking once and getting an answer, without it turning into a conversation. Things that run once and end, like today's briefing and event preparation, and tasks handed over with ✨ in chat, notes or the calendar, pile up here as cards (the tab shows the count, and handing over a new one switches to this view). The terminal opens only when you click "Continue in terminal". The clock button in the top bar is **AI activity**, and the alarm clock button is **Schedules**.
  - **Reading answers**: AI answers appear with headings, lists, tables and code blocks. Tables are shown with aligned columns (scroll sideways if wide). Code blocks show their type (for example bash, sql) and syntax colors, and a copy button appears when you hover over them. Links to notes and channels and file paths in an answer open when you click them, as before.
  - **Attaching material when you hand work over**: Drag files or pictures onto the input box or anywhere in the conversation above it, or paste into the input box (screenshots too), and they are attached. You can also pick files with the clip button (8 at a time, and up to 10MB each for dragged or pasted ones). Type **#** or click the # button to open the material and place picker (see "# @ / rules"). If you choose a channel, a **channel and period** (today, last 3 days, 7 days, 30 days, 6 months or 1 year; change it with Tab) is attached, and the AI reads only that channel for that period. With → you can go into a channel and attach a **single message** or a **form** (for example `#deploy › Forms › Deployment approval`). If you type text, it searches notes, shared notes, files, events, messages and plugin data across the whole app. **@** attaches a person, and **/** picks a suggestion or prompt and hands it over right away. The **/** list also shows this project's slash commands: the project's own as `/name`, and those of plugins this project uses as `/pluginID:name` with the plugin's name, followed in grey by what to write after it (argument-hint) and the description. Picking a command does not send it; it puts it at the start of the input box, so add what follows (a ticket number, say) and send. Channels in workspaces where AI access is off, and channels hidden from the AI, appear dimmed and cannot be picked. You can also drag a note or file from a list and drop it in. What you attach shows as a tag above the box, and × removes it. The AI reads attached files directly and reads attached material with the app's tools. After sending, the turn keeps a record of what you attached.
  - **Seeing and undoing what the AI changed**: When the AI edits or creates a note, creates or edits a task or event, or posts to chat, a **Changed** row appears under that turn (the result card). For an edited note, the eye button shows a line-by-line before and after comparison (red lines were there before, green lines are what the AI wrote), and the ↺ button **undoes** it: an edited note goes back to its previous content, and notes, tasks and events the AI created and messages it posted are deleted (notes go to the trash). If you edited further after the AI's change, it asks first before undoing. The rows in **AI activity** have the same undo button. Deleting, renaming and moving, and files the agent edited directly in the work folder, are not covered by undo. The latest 200 entries are locked to this device, and clearing AI activity clears them too.
  - **Schedules**: Click the alarm clock button in the top bar to open the schedule list. With **+**, set a name, the request, the project and when to start. While the app is running, it makes that request to the AI at that time. The answer piles up in that project's conversation (one per schedule, with ⏰ before the name) and you get a notification. There are four ways to start.
    - **At a set time**: Choose a time and a repeat. **Every week** lets you choose weekdays (if you choose none, it runs every day). **Every month** lets you choose a date (1st to 31st, last day) or a weekday of a week (first to fourth, last week). A day the month does not have (like the 31st) runs on the last day of that month. When choosing by date, turn on **On a weekend, the Friday before** and a date that falls on Saturday or Sunday runs on the Friday before (for example a monthly report on the last weekday of each month). If the app was closed at that time, it runs once when you open it within 12 hours.
    - **At a set interval**: Choose an interval from 15 minutes, 30 minutes, and 1, 2, 3, 6 and 12 hours. If you turn on **Only between**, it runs only within that time range (for example 9:00 to 18:00 gives 9:00, 9:30, ..., 18:00), and if you choose weekdays it runs only on those days. Each run uses the AI, so the interval cannot be shorter than 15 minutes. If the previous run is still going, that turn is skipped. Turns missed while the app was closed are not made up; it waits for the next one.
    - **Mode**: For schedules at a set time or interval, choose **Normal**, **Without asking** or **Plan only** per schedule. A schedule can run while you are away, so if it needs to ask, the request is denied after 2 minutes and the AI writes what it was about to do in its answer. **Without asking** does not ask about editing files and running commands, but app features such as posting to chat go without asking only if you chose **Always allow** in the approval window. A schedule with a chosen mode shows that mode in its row.
    - **#, @ in the request**: As in the Work tab, specify channels, messages, forms, notes and files with # and people with @, and they are attached as chips and saved with the schedule. A channel's period (last 7 days, this month, **Last month** and so on) is measured from the day the schedule runs. If you attach a channel with "Last month" to a schedule that runs on the 1st of each month, it always reads the previous month's posts. A schedule with a channel, message, form or person attached reads what other people wrote, so it runs carefully as described below.
    - **When an event reminder goes off**: When a reminder set on an event goes off, the app hands over a task and tells the AI about that event (for example gathering preparation material 10 minutes before an event). You can pick only events whose title contains a given word.
    - **When a message arrives in a channel**: When someone else posts in a chosen channel (only posts that mention me, or all posts), the app hands over a task. It runs at most once every 5 minutes, and you can pick only channels in workspaces where you let the AI see chat.
    - A task started by an event reminder or a channel post, and a schedule with a channel, message, form or person attached by # or @, runs carefully because it reads what other people wrote: even actions you set to "Always allow" ask for approval every time they make a change, and for files it does not ask only up to reading, and asks every time for anything else (such as writing). It also ignores the mode you chose and always runs in Normal. Tasks that run at a set time or interval, and **Run it now**, are the same as handing over directly in the Work tab, and run in the chosen mode.
    - **Run only once**: If you turn this on when creating a schedule, it turns itself off after running once (it is not deleted, so you can turn it on and use it again). For a schedule at a set time, pick a **date** instead of weekdays and it runs once at that time on that day. You cannot save a time that has already passed. If the app was closed then and more than 12 hours have passed, it does not run and stays off, and the row shows the reason (AGENT-0028). **Run it now** does not count as the one run.
    - Each row has on/off, open the result conversation, run it now, edit and delete. Schedules are created and edited only on this screen (the AI cannot create schedules by itself).
  - **Unsent text stays**: What you were writing in the input box and the material you attached stay per project, so they are still there when you visit another tab or switch projects and come back (they are cleared when you quit the app).
  - **Posting with a channel's form**: If you say something like "Post it as a deployment approval", the AI reads the form registered in that channel and posts that form filled in instead of a plain message (an approval window appears before it posts). Only people create and edit forms.
  - **Suggestions**: Right above the input box, buttons show tasks you can hand over right away based on today's situation (today's briefing, prepare for the next event, sort out missed conversations, sort out overdue tasks). The project's prompts are on the same line.
  - **Today** (the right panel): What is waiting for you (approvals), today's events, remaining tasks and unread conversations stand beside the conversation, so they stay visible even as you scroll the conversation down. Click a row to go there, and use the AI button on an event or channel row to hand over event preparation or a summary of missed conversations. You can mark a task done right here. Close and open the panel with the button at the right end of the top bar (it remembers that you closed it, and if something is waiting for you while it is closed, the button shows a red dot).
  - The Today panel only gathers data the app already has and does not call the AI. The AI summary runs only when you click "Brief me on today".
  - **What the AI can see** on the left shows the notes, conversations (AI access on or off per workspace), events, tasks, files and MCP servers the AI can read.
- **Projects**: A project bundles what the AI uses when you hand it work (guidelines, work folder, model and so on) for one kind of work.
  - **Creating**: Click the + next to **Work** on the left of the AI tab and choose a folder, and you are done. A project named after the folder is created, and the memory note is turned on too.
  - **Choosing**: In the project list on the left of the Work tab, pick one of that project's conversations or open a new conversation, and you work in that project. The app remembers it, so tasks handed over from the ✨ menu in conversations, notes and the calendar also run in this project (the top of the ✨ menu and of the note's ask-the-agent menu shows "Project" and the current project; pick another there and the current project changes, the same as picking it in the Work tab). A terminal opened in a project's work folder works as that folder's project.
  - **Two places**: The project panel has two buttons, ✏️ and ⚙️. ✏️ **Guidelines and AI settings** sets what this project gives the AI (guidelines, CLAUDE.md, skills, subagents, slash commands, the MCP servers to connect, hooks, and what plugins add). ⚙️ **Project settings** sets the project itself (name, work folder, model, what it may do on its own, which features it uses, memory note, prompts, and export, import, copy and delete of the whole project). You edit guidelines only in ✏️.
  - **Editing**: Click ✏️ in the project panel above the AI tab to see the guidelines and **this project's AI settings** (CLAUDE.md, skills, subagents, slash commands, the MCP servers to connect, hooks).
    - **Where it is stored**: What you create or edit here is kept not in the work folder but in **this project's place inside the notes folder** (`.krillspace/ai/<project>/`, a hidden folder), and is passed to the agent each time you hand work over in this project. **Files in the work folder are not changed.** If you move or back up the notes folder, they go with it.
    - **What already exists in the work folder** is shown with a "Work folder" label. Claude Code reads that on its own in that folder. If you edit and save a skill, subagent or command from the work folder here, a **copy for this project** is created (labeled "This project"), and when the names match, that copy is used. If you send the copy to the trash, the work folder's one is used again.
    - **CLAUDE.md** is shown as two separate files. The "Work folder" CLAUDE.md is view only, and in "This project" CLAUDE.md you write only what to add or change. Both are read at run time, and the agent is told to follow this project's if they differ.
    - **Guidelines** are saved in the app settings and attached when you hand over work.
    - **MCP servers to connect**: See in one place the servers to connect along with this project when it runs.
      - **This project's servers**: Add one with **+** by entering a name and one line (the command that starts the server, or the `https://` address of a remote server; for a server that needs a key, also a name and value in the **Key (if needed)** field), and remove it with the trash button. If you need to enter more, such as environment variables or headers, edit the list as text (JSON) with the pencil button (invalid JSON is not saved). Values such as keys entered here are stored as plain text in the notes folder, so do not put secrets in it if you share the notes folder with others.
      - **Servers of the work folder**: These are the servers written in the work folder's `.mcp.json` and in your Claude Code settings (view only). In tasks handed over in this project, the agent uses those tools without asking (the app's approval window is not involved). For a folder you did not set up yourself (such as a repository you got from someone else), turn off **Connect to these servers in this project**. When it is off, only this project's servers and the app's servers are connected.
      - **Servers added to the app**: These are servers you added yourself in Settings > MCP servers. Check the ones this project uses. If you choose none, it follows the default project, and if the default project chose none either, it uses all of them.
    - **Hooks**: Commands that run by themselves on this computer at set moments while the agent works. For example, if you attach `npx prettier --write .` to "After a tool runs + Edit|Write", the agent tidies the formatting each time it edits a file, and if you attach a check command to "Before a tool runs + Bash" and make it exit with code 2, that command is blocked.
      - **This project's hooks**: Add one with **+** by entering when (before or after a tool runs, when a request is sent, when an answer is finished, when a conversation starts or ends and so on), which tool (only for tool events; empty means every tool) and the command, and remove it with the trash button. Things like a time limit are edited as text (JSON, in the shape of Claude Code's `hooks`) with the pencil button. A wrong shape is not saved, and a project can have up to 100. They are kept in `hooks/hooks.json` in this project's place in the notes folder, and the work folder's settings are not changed.
      - They apply to tasks handed over in this project (Claude Code and Codex) and to `claude` in the project's work folder terminal. They do not apply to a `codex` you start yourself in a terminal.
      - Codex asks the user whether to trust a hook it sees for the first time, but the app tells it that the hooks put into this project are trusted for that conversation only. Codex has no "When a notification appears" (`Notification`), so that hook does not run. `Edit|Write`, which hooks the tools that edit files, also fires in Codex, but the input the command receives is a bundle of the edited content (`apply_patch`) instead of a file path.
      - Any command you enter runs with your permissions. Add only commands whose meaning you understand, and always look over hooks you got from someone else before you turn them on.
      - **The work folder's hooks**: Shows how many hooks there are for each event, as written in the work folder's `.claude/settings.json` and in your Claude Code settings (view only). Claude Code runs them on its own in that folder, and to change them you edit those files.
    - **What plugins add**: When a plugin this project uses adds guidelines, skills, subagents, commands, MCP servers or hooks for the AI, they appear at the very bottom under "Added by plugins" with a dotted marker (view only). They go together into tasks handed over in this project and into `claude` in the terminal, and the plugin ID is put before a skill's name. To remove them, remove that plugin from the project's plugin list. If an MCP server with the same name also exists in this project, this project's is used.
    - What you create in the **default project**'s ✏️ goes into every project.
    - **Differences when handing work to Codex**: Skills and subagents appear by name only, without the front matter. The model written in a subagent (such as `sonnet`) is not used, and if the tools include nothing that edits or runs commands, it is made read-only.
    - If you start `claude` yourself in a **terminal** opened in the project's work folder, this project's skills, subagents, commands and servers are put in too (a server list you changed after opening the terminal applies from a new terminal).
    - If that file was changed elsewhere after you opened it, it does not overwrite it and tells you.
    - Things to know: Claude Code always reads the work folder's settings on its own, so you cannot remove or hide them in the app (it only tells it to use the copy with the same name). The work folder's hooks and permission rules are not edited in the app.
  - Name, work folder, model, the range of what it can do without asking, the features it uses (allow, read only, ask every time or block for notes, conversations, calendar and so on), memory note and prompts are set in the **Project settings** window that opens with ⚙️ in the project panel. If you no longer need this project, delete it in the same window (the files in the work folder and this project's AI settings kept in the notes folder remain).
  - **Copy from another project**: Click the copy button at the top of the project settings window, and choose the project to copy from and the items (guidelines, prompts, AI settings files, model, the plugin tab above the project, the MCP servers to connect, hooks, what it may do on its own, the features it uses, MCP servers you added yourself; choose the ones you want). AI settings files are CLAUDE.md, skills (including their attached files), subagents and slash commands. What that project keeps and what is in that project's work folder are both brought in and **kept as this project's** (CLAUDE.md files are joined into one), and nothing is written to this project's work folder. If a prompt, file or server with the same name already exists, it is left as it is and skipped. If you choose "Replace it with the copied one", it is replaced with what you copied and the current content is lost (guidelines and model are always replaced). For hooks, only that project's are added next to this project's hooks (the same hook is not added twice), and the work folder's hooks and permission rules are not copied. The MCP servers to connect, hooks and the item that sets what the AI can do are off at first.
  - **Exporting and importing as a file**: Click the **Export this project to a file** button at the top of the project settings window and the export box opens. Click **Export** to save this whole project as one file (JSON). It contains the name, guidelines, prompts, model, what it may do on its own, the features it uses, and the text of CLAUDE.md, skills, subagents and slash commands, exactly as the agent sees them when running in this project (this project's and the work folder's combined; for the same name, this project's wins, and CLAUDE.md files are joined). This project's hooks are included too. What plugins add, the work folder's hooks, the permission rules in settings.json and your own `~/.claude` settings are not included. The receiving side uses the **Import project settings from a file** button, and the app keeps everything as that project's (nothing is written to the work folder). If you check **Include the MCP servers to connect**, the settings of this project's servers and the work folder's servers are included. In that case values written in the settings, such as keys, go into the file as they are, so check before giving it to someone. Folder paths, memory notes, files attached to skills and the sign-ins of MCP servers you added yourself are not included. The **plugins it uses** (name and version, including widgets above the conversation) and the **servers you added in Settings > MCP servers** (name and address or command) are always recorded. Plugin files, the values entered into them and the servers' keys are not included. The receiving side creates a project, picks the file with the folder-shaped button in that project's settings window, and then chooses the items to import. What is imported is also kept as that project's. As with copying, the MCP servers, hooks and the item that sets what the AI can do are off, so if the file was made by someone else, check it before you turn them on (MCP servers and hooks can run commands on this computer).
  - **What is missing after importing from another computer**: If a plugin the imported project uses is not on this computer or is off, or if an MCP server it uses cannot be found on this computer (it looks for a server with the same address or command), the import result lists them together with buttons that go to **Settings > Plugins** and **Settings > MCP servers**. In the project's Plugins and MCP servers lists in the Work tab, dimmed rows also show "Missing", "Off", "Not running" and "Not set up". If you install or turn on the plugin, it is used at once, and if you add the same MCP server, it attaches to that project by itself. If you do not need one, hover over the row and remove it with ×. The values you enter into a plugin (addresses, tokens) are not in the file, so click a plugin that shows a red dot and enter them again.
  - **All AI settings**: In **Settings > AI > AI settings file**, export and import all of this device's AI settings (every project, the list of work folders, the built-in requests) as a file. Importing adds the file's projects (a project that already exists is replaced by the one in the file), and nothing is deleted. Work folders that do not exist on this computer are left out, and the default project's "What AI can use" is not changed. The MCP servers a project used are matched to this computer's servers by name and address, and plugins and servers that are missing are reported together, as when you import a single project.
  - **Asking the AI to do it**: You can also say to the AI in a conversation or terminal, "Put this project's guidelines into that project too" or "Copy A's project settings to B". The AI reads the project list and settings (guidelines, prompts, CLAUDE.md, skills and so on, both this project's and the work folder's) and edits the name, guidelines, model, prompts and AI settings files, or moves them to another project. Files the AI edits or moves are also kept as that project's in the notes folder, and files in the work folder are not changed. An approval window appears each time it edits. The AI cannot change or copy the MCP servers to connect, hooks, what it may do on its own, the features it uses or the work folder location, so you do those yourself (MCP servers and hooks in the project panel's ✏️, the rest in the project settings window).
  - The **default project** is a project that exists without you creating it. The default project's "My instructions" and the AI settings you create in its ✏️ attach to every project, and its choice of features to use and of MCP servers you added yourself is the base for whatever other projects do not set themselves.
  - **Memory note**: A note that lets the agent remember in the next conversation what it learned in this project. When you turn it on, a note ("Memory - project name") is created in the "AI memory" folder of the Notes tab, and the agent reads that note first each time it starts work in this project. When something comes up that it should know next time (rules you set, information it often needs), it appends to the note, and it asks first each time it appends. You can read and edit it yourself, and if you turn it off, it is just no longer read and the note stays.
  - What **skills, subagents and slash commands** are:
    - Skill: A written guide for how to do one kind of task. The agent reads and follows it by itself when the task matches "when to use" (for example, how to write a weekly report).
    - Subagent: A helper agent that takes only one kind of task. While working, the agent hands that part off to it (for example, a reviewer that only reviews code).
    - Slash command: A frequently used request saved under a name. If you type `/name` to the agent in the terminal, the saved text goes in as the request as it is (for example, if you save "Review the files I changed" as review, it is `/review`).
  - The result card shows which project it ran in.
- **Channels and projects**: If you come to the Work tab while looking at a channel, an **Attach #channel** suggestion appears above the input box. It is not attached automatically, so a channel's team guidelines do not get mixed into work unrelated to that channel. If you click it, or attach a channel (or one of its messages or forms) with #, the work becomes that channel's work and the team guidelines and team prompts are attached ("Following the #channel team guidelines" is shown). The AI follows these guidelines in every answer of that conversation and in the posts and forms it puts in that channel. Even for work started elsewhere, when the AI reads a channel or posts to it, it also receives that channel's team guidelines. In the AI tab of the channel settings, you set the same team guidelines and prompts for everyone in the channel.
- **Order in which guidelines are attached**: My guidelines → project guidelines (and the memory note) → workspace team guidelines → channel team guidelines. The work folder's CLAUDE.md takes precedence over these guidelines.
- **What you are looking at now**: The AI can know the note, file, channel and thread you have open, so you can ask something like "Summarize this thread".
- **MCP servers you added yourself**: If you add an MCP server in **Settings > MCP servers**, the app connects to it and passes its tools to the agent (you choose which ones each project uses in the project panel's ✏️).
- **Choosing MCP servers (like plugins)**: In the list on the left of the Work tab, under the current project, **MCP servers** sits between **Plugins** and **Conversations**. It shows the servers this project uses (dot: green = connected, yellow = connecting, red = sign-in needed or failed), and the gear opens the picker.
  - **Built-in**: Servers run by the service itself. If you check one, it is turned on in the app and this project uses it. The first time, click **Sign in** in Settings > MCP servers and allow it in the browser (the token is locked to this device).
    - **Atlassian (Jira, Confluence)**: A remote server made by Atlassian (`https://mcp.atlassian.com/v1/mcp`). It is used only within your own Atlassian permissions, and tools that change something go through approval.
  - **Servers added to the app**: Local servers (started by a command) and remote servers (reached by an address) that you added yourself in Settings > MCP servers. You choose per project with a checkbox. The ＋ button next to the group title (add a server yourself) opens Settings > MCP servers.
  - **Servers attached by plugins**: Servers that a plugin used in this project attaches. In the list, the plugin name is shown on the right. To remove one, remove that plugin under project > Plugins. If a value the plugin needs is empty, it is shown with a red dot and **Values needed**, and clicking it opens that plugin's window where you can enter the value.
  - **Servers of this project only**: Servers added in the project panel's ✏️, which this project always uses.
  - **Narrowing down per conversation**: Click the 🔌 button above the conversation (next to 🧩) to see the servers this project uses. Uncheck the ones you do not need in this conversation, and they drop out of this conversation only.
  - At the top of Settings > MCP servers there is also a **Built-in MCP servers** list that you can turn on and off. For built-in servers you cannot edit the name or address or delete them (you can only turn them off).
  - Only Jira and Confluence **Cloud** (addresses like `company.atlassian.net`) work. Products installed on your company's own servers (Data Center) do not.
  - Tasks handed to Codex also receive **this project's own servers** and the servers attached by plugins. However, SSE-type servers are left out because Codex cannot connect to them, and Codex does not read the work folder's `.mcp.json`. For a remote server that needs a browser sign-in, add it as a **server you added yourself** and sign in from the app.
  - **Asking the AI to fill it in**: If it is hard to write yourself, tell the AI in a conversation or terminal, "Add the ○○ MCP server to the app". The AI fills in the add form in Settings > MCP servers and opens it. You check the contents, enter secret values such as tokens yourself, and click **Save**, and only then is the MCP server created. The AI cannot save or turn it on, and it does not receive the secret values.
- **If MCP servers are new to you (how to find and add one)**: The same content appears in the project panel's ✏️ under "MCP servers to connect", and by expanding the **If MCP servers are new to you** row in Settings > MCP servers.
  - **What it is**: An MCP server adds tools to the AI (design tools, issue trackers, databases and so on). You rarely build one yourself. Services have already made them, and in the app you only write how to reach one.
  - **Two kinds**: A server reached by an **address** (`https://…`) is already running on the service's side, so nothing runs on this computer. A server written as a **command** (for example `npx -y package-name`) is downloaded to this computer and started whenever it is needed, then shut down when it finishes (you do not have to start it yourself). `npx` needs Node.js and `uvx` needs uv installed. Type `node --version` in the terminal to check whether it is there.
  - **Where to find one**: The help pages of the service you want to use are the most accurate (search the web for "(service name) MCP"). They list the address or command to copy. Lists you can browse are the official MCP server list (registry.modelcontextprotocol.io) and GitHub's MCP server list (github.com/mcp), and the buttons in the guide open them in your browser.
  - **How to add one**: In the project panel's ✏️, click **+** next to "This project's servers", give it a name, and paste the whole address or command. In Settings > MCP servers, click **Add an MCP server** and choose "Address (HTTP)" for an address or "Run a command" for a command, and fill it in.
  - **If you need a key (API key, token)**: Enter the key you got from the service along with it. For a server reached by an address, it is sent as a header, and in most cases the name is `Authorization` and the value is `Bearer ` followed by the key (follow the name given in the service's help). For a server started by a command, it is passed as an environment variable with the name given in the help. In the project panel's ✏️, you enter the name and value in the **Key (if needed)** field when adding (stored as plain text in the notes folder), and in Settings > MCP servers you add it under "Headers" or "Environment variables" (stored locked on this device). If you want the key locked, add the server in Settings. For a server that asks you to sign in instead of using a key, add it in Settings > MCP servers and then click **Sign in**.
  - **The easiest way**: Tell the AI "Find the ○○ MCP server and add it to the app", and it finds it and fills in the form (see "Asking the AI to fill it in" just above).
  - **Be careful**: A command-type server is a program that runs on this computer with your permissions. Add only ones made by sources you trust.
- **Using it on a phone (Settings > Mobile)**: You use this PC's Krillspace in your phone's browser. There are five tabs at the bottom. The work runs on the PC, so the PC and the app must be on.
  - **Work**: View a project's conversations. Read answers, send messages (if the AI is working, this adds instructions to that work) and stop it. With 📎 you can attach photos and files (up to 10MB, large photos are shrunk) when you hand work over (you cannot attach to a message that adds instructions while it works).
    - **Mode**: Tap the shield icon in the message box to choose **Normal**, **Plan only** or **Without asking**. It is the same mode as on the PC and is kept for each conversation. Under an answer made in **Plan only**, tap **Go ahead with this plan** to switch to Normal and carry out the plan.
    - **Step list**: When the AI splits work into steps, the same list as on the PC appears above the answer, and steps are checked off as they finish. Work the AI handed off (subagents, commands run in the background) also appears under it in the same way.
    - **Schedules**: Tap the clock icon at the top to see the schedule list. It is the same list as on the PC. Create one with **New schedule**, tap a schedule to edit or delete it, turn it on and off with the switch, and run it right away with **Run it now**. In the request box, type `#` (or the **#** button) to pick and attach a channel, note, file or event, and type `@` to pick a person. Tap the **›** on the right of a channel to choose a form or message inside it.
  - **Chat**: View the workspace's channels and DMs. Unread counts are shown, and opening one marks it read. Post text, photos and files, and view and write replies. Tap a picture to see it larger, and attachments that are not pictures open on the PC.
    - **Tags**: Same as on the PC. Type `@` and people and groups show above the input box, type `#` and channels and shared notes show, and you tap to insert one. Tapping a `#name` in a sent post opens that channel or note.
    - **Forms**: Tap the form icon next to the input box, or type `/` at the very start of the text and choose **Send a form**. Fill in the fields and send, and it is posted as a card, and response buttons such as approval can be tapped on the phone too. Creating and editing forms is done on the PC.
  - **Calendar**: View the next 2 weeks of events from today by date (a week at a time with ‹ ›). Tap an event to see its place, meeting link, attendees and memo. It is read only.
  - **Notes**: Read your own notes (in order of last edited, with search) and the workspace's shared notes. Tapping a link inside a note goes to that note or channel. Editing is done on the PC.
  - **Files**: Find files on the PC by name and content. The places searched are the same as the PC's Files tab (Settings > Files). If you type nothing, documents and photos edited in the last 30 days show. Photos, PDF, Word, Excel and PowerPoint show directly, and for Hangul (hwp, hwpx) documents only the text shows. **Save** downloads to the phone (up to 100MB), and **Give to the AI** attaches that file to a new conversation (up to 50MB). Editing and deleting are done on the PC. Tapping a file link in a note or conversation opens files outside the searched places too.
  - The AI's approval requests float at the top on any tab, and you answer with Allow or Deny.
  - The phone screen follows the PC's **Settings > General > Theme** (a connected phone changes right away). With **Follow system**, it follows the phone's own setting.
  - **How phones connect**: At the top of Settings > Mobile, choose **Tailscale** or **Relay server**. Only the one you choose is used. If you change it, phones connected the other way are disconnected, and if you change it back, they attach again. The list of connected phones and the count (up to 5 per method) are separate too, so the same phone is connected once per method.
  - **Tailscale**: Install **Tailscale** on this PC and the phone, sign in with the same account and turn it on (free). The app accepts phone connections only inside the Tailscale network. There is no server in the middle.
  - **Relay server**: If installing Tailscale on the phone is hard, run a small **relay server** under your own account, choose **Relay server** in How phones connect, and enter its address and token. How to run one on Cloudflare's free plan is in **How to set up a relay server** in that section (`app/relay-cloudflare/README.md` in the repository). Once entered, the QR code points to the relay address, so it opens even if the phone does not have Tailscale. The relay server only carries locked messages and cannot read the conversation, and the token lets only your PC attach to that relay. You see the status by the color of the dot: green is connected, orange is unreachable (it keeps retrying) or the token is wrong, and an empty dot means there is no connected phone or QR code, so it has not attached yet.
  - **Connecting**: In Settings > Mobile, click **Connect a phone** and a QR code appears. Scan it with the phone camera and Krillspace opens in the phone browser and connects. The QR code works for 5 minutes and only once. You can connect up to 5 phones per connection method.
  - **Using it like an app**: In the phone browser's share menu, tap **Add to Home Screen** and it opens from an icon. On an iPhone, the Home Screen app remembers things separately from Safari, so the first time you open it, "Not connected to the PC yet" appears. On the PC, click **Connect a phone** and enter the **connection code** shown under the QR code (XXXXX-XXXXX, one time for 5 minutes) on that screen, and it connects. After that it attaches right away without a code (with the key remembered on this phone).
  - **Closing disconnects**: If you close the app or Safari on the phone or switch to another app, the phone pauses the page and the connection drops, and the PC's list shows "Not connected" too. When you open it again, it attaches right away and reloads the screen you were viewing.
  - **Notifications**: Turn them on with the bell above the **Work** tab on the phone. You get a notification when the AI finishes work, when it waits for approval, and when someone mentions you in chat or replies to your thread (it follows the PC's channel notification settings), and tapping it opens that conversation or channel. It does not send them while you are looking at the app on the PC or looking at it on that phone. When you turn it on, one confirmation notification arrives. The PC and Krillspace must be on for notifications to arrive.
    - It works **only on a phone opened over https**. The relay server is https by default. For Tailscale, turn on **Also use https** in Settings > Mobile and reconnect the phone with a new QR code. If it is your first time, first turn on MagicDNS and HTTPS Certificates under DNS in the Tailscale admin console. When you get a certificate, this PC's Tailscale name is left in the public certificate records. A phone connected over http can still be used as is (only notifications do not work).
    - On an iPhone you can turn it on only from iOS 16.4 and only in an **app added to the Home Screen**.
    - The notification text is locked with the phone's key and goes through the phone browser's notification server (Apple, Google and so on). That server cannot read the content. The text shows on the lock screen, so to hide it, turn off previews in the phone's settings.
  - **Disconnecting from the phone**: Tap the exit icon at the far top right of each tab and then tap **Disconnect**. The connection saved on the phone is erased and the phone disappears from the PC's phone list. To use it again, create a new QR code or connection code on the PC. Work you handed to the AI continues on the PC.
    - When the PC is off, you can also disconnect from the "off" screen or from **Disconnect** on the "Reconnecting" strip (when it lasts more than 5 seconds). In that case the old phone stays in the PC's phone list, so delete it in Settings > Mobile.
  - **On the phone**: Choose a project at the top, then tap a conversation or start with **New conversation**. A conversation started on the phone also stays in the PC's conversation list. If a request is waiting for approval, it shows at the top, and just like the PC's approval window you choose among **Allow once**, **Always allow**, **Allow this site for this task** and **Deny** (what shows depends on the request). You can answer on either the PC or the phone.
  - **Safety**: Everything between the phone and the PC is end-to-end encrypted with the key in the QR code. The connection key is locked on this PC, and if you lose a phone, delete that phone from the list in Settings > Mobile (it disconnects at once). On the phone you cannot change project or channel settings or edit notes.
  - Backup files do not include connected phones. On a new PC, connect the phones again.

## 10. Plugins

- In **Settings > Plugins** you install plugins from a folder and turn them on and off. Before installing, the app shows where the plugin appears, what it wants to do (permissions), and its signature.
- Built-in plugins: Google Calendar, Outlook, GitHub, Atlassian (Jira, Confluence), Request Board, Schedule & Deadlines, Databases.
- Where a plugin appears depends on its type. One plugin can use several places at once.

| Place | Where you see it | Examples |
| --- | --- | --- |
| Settings screen | **Plugins** in the left icon bar (⌘/Ctrl+5), then the plugin. Connection settings and sign-in only | Sign-in for Google Calendar, Outlook, GitHub |
| App tab | The plugin gets its own tab in the left icon bar (up to 6) | GitHub (your PRs and issues), Jira (Atlassian: your issues and pages), Databases |
| Channel tab | Add it with "+" in the tab row above a channel (see "Channel tabs" below) | Request Board (the requests in that channel) |
| Project tab | In the **Work** tab, in the tab row above the project (next to "Conversation" and "One-off Q&A"). It appears when the project uses the plugin (see "Plugins in the Work tab" below) | A board or list for that project |
| Side panel | Click the icon in the top row of the **Work** tab and it opens beside the conversation (where the "Today" panel goes) | A reference screen you keep open next to the conversation |
| Project settings | In the **Work** tab, project in the left list > **Plugins**, click the plugin and a window opens | Values used only in that project. Databases (the data sources this project's AI can use) |
| Widget above the conversation | Turn it on with the plugin button above the conversation in the **Work** tab, and it always shows above that conversation | Work status board, progress |
| Input box extension | The plugin button next to Attach in the Work tab's delegate box, the chat input box, and the row above a note | Insert a form or template, paste a query result |
| Data integration | No screen of its own. It is mixed into the Calendar tab, the task list and global search | Events and tasks from Google Calendar and Outlook, tasks from GitHub |

- **Schedule & Deadlines**: Shows that project's events and deadlines (D-day) for today and this week above the conversation in the Work tab.
  - Turn on: In the built-in list in Settings > Plugins, turn on **Schedule & Deadlines**. If the project uses this plugin (in the project's plugin list), check it under the plugin button above the conversation > **Widgets above the conversation** (it then shows in all of that project's conversations).
  - In a project's conversation you see only the events attached to that project. Click **+** to see events from the next 2 weeks that are not attached to any project, and attach one with **Add to this project**.
  - **Deadline**: Click the flag (⚑) next to an event to mark it as a deadline. It then shows in the top row as D-n. All-day events with "마감" (Korean for deadline), "deadline" or "due" in the title count as deadlines automatically. The flag is kept on this device only.
  - In the **Default project** conversation you see this week's events that are not attached to a project yet, and you pick a project for each row.
  - **Possible meeting times**: Pick it from the plugin button next to the input box in the Work tab, chat or notes, and a window opens. It shows the free slots as long as the meeting, over the next 5 weekdays within the hours you set (9 to 18 by default). Check the times you want to suggest and click **Insert**, and they go into the input box as an "Possible meeting times:" list (you press send yourself). Event titles are not included.
- **Request Board**: Collects a channel's requests (form messages with response buttons) into one channel tab.
  - Turn on: In the built-in list in Settings > Plugins, turn on **Request Board**, and in "Allowed workspaces" check the workspaces to read (once).
  - Add: "+" above the channel > **Plugin** > **Workflow requests**. You can add it for yourself only or for everyone in the channel (others also need to turn it on in their own app to see the content).
  - View: Use the buttons at the top to pick **My turn**, **Waiting**, **Done** or **All**. Requests waiting for you come first. Each row shows its state (pending, or the response that was given), the form name, a one-line summary, who asked whom, and how long it has been waiting or who responded and when.
  - Click a request to go to its message. You respond with the message's buttons (the board is view only). When someone responds, the board reloads by itself.
  - You can also ask the AI, "Are there requests in this channel for me to approve?", and it reads the same data to answer.
- **GitHub**: Connection settings and sign-in are in the Plugins tab. The PR and issue lists are in the GitHub tab in the left bar.
- **Atlassian (Jira, Confluence)**: Connects to your company's Jira and Confluence Cloud with an email and an API token (this is separate from the MCP server above. You can use both).
  - Turn on: In the built-in list in Settings > Plugins, turn on **Atlassian for Krillspace**.
  - Connect: On the Atlassian screen in the Plugins tab, enter your company address (for example `company.atlassian.net`) and save. At id.atlassian.com go to Account settings > Security > **Create and manage API tokens**, create a token with "Create API token", and enter your Atlassian email and that token in the **Atlassian API key** row at the top of the screen. The token is locked in this device's keychain and sent only to your company address. You change or delete it in the same place.
  - View: The **Jira** tab in the left bar shows your unfinished assigned issues and the Confluence pages you touched. Click **Note** to make a note from the content. Your issues also appear in the app's task list (mark them done in Jira), and Confluence pages appear in global search (`CmdOrCtrl+K`).
  - AI: It can search (JQL) and read issues, and search and read Confluence pages and spaces. Adding comments, creating issues, and creating, editing or trashing Confluence pages ask for your approval every time. An edit adds to the end of the page unless you ask to rewrite it, and the earlier version stays in the page history in Confluence. Trashing does not delete for good: you can restore the page from the space's trash.
- **Databases**: An app tab for browsing and querying MSSQL, MySQL/MariaDB, PostgreSQL and InfluxDB (1.x, 2.x). Turn on **Databases** in Settings > Plugins and a tab appears in the left bar.
  - **Add a data source**: Click + at the top left, enter the name, type, host, port (default if empty), user, password and database, run **Test connection**, then save.
    - **Always enter the database.** If you don't know the name, enter the connection details and click **Show databases** next to the Database field. The databases that account can open are listed, and the one you pick goes into the field.
    - **Folder**: Pick the folder to put it in (the top level is allowed).
    - Encryption: "Encrypt (don't verify the certificate)" is the default. If you pick "Encrypt and verify the certificate", you can enter your company's CA certificate (PEM).
    - **SSH tunnel**: When checked, it connects through an SSH server (private key file or password). It remembers the key of the SSH server from the first connection, and if the key changes later, it does not connect and tells you.
    - The password is locked in this computer's key store. For a data source you only query, use a **read-only account**. The connection test tells you if the account can change data.
    - **InfluxDB**: Under type, pick **InfluxDB 1.x (InfluxQL)** or **InfluxDB 2.x (Flux)**. If you leave the port empty it is 8086, and encryption is off at first (InfluxDB uses http by default). The database (bucket) can be left empty, and then it shows everything that account can see.
      - 1.x: Enter the user and password (you can leave them empty if the server has authentication off). Queries from the AI and plugins allow only `SELECT`, `SHOW` and `EXPLAIN`, and block `SELECT … INTO` and statements that change data. These queries are also sent in a way the server refuses writes (GET), so there are two layers of protection.
      - 2.x: Enter the **organization (org)** in the user field and the **API token** in the password field. Use a **token with read access to the bucket only**. In 2.x the server cannot make a query read-only, so the app relies on blocking Flux that writes (`to()`, `wideTo()`) and Flux that sends data out (imports of the `http`, `sql`, `csv`, `secrets` and notification packages, and `host` or `token` arguments that point to another server). If a column is named `to`, read it as `r["to"]`.
      - In the tree, the database (bucket) shows where schemas go, and measurements show where tables go. When you pick a measurement you can see its tag and field list and the last 1 hour of data, 100 rows. There are no temporary tables or procedures.
      - A query you write yourself in a query tab runs as is, like SQL. Before it runs, 1.x `DROP` and `DELETE`, and 2.x `to()`, ask once.
  - **Queries you write yourself run as written**: In a query tab, not only SELECT but also INSERT, UPDATE, DELETE, creating tables, adding columns, and editing or deleting procedures and functions all run (each statement applies immediately, with auto-commit).
    - **Statements that cannot be undone ask once**: If there is a DROP, TRUNCATE, or a DELETE or UPDATE without WHERE, the app shows that SQL and asks you to confirm before running. If you cancel, it does not run.
    - Whether you can change something depends in the end on the **permissions of the account you entered in the data source**. For a data source you only query, use a read-only account.
  - **The AI can only query**: SQL used by the AI in the AI panel, the Work tab and the terminal is checked before it runs, and statements that change data (INSERT, UPDATE, DELETE, TRUNCATE, DROP, CREATE and so on) are blocked with a reason. There are three exceptions.
    - **Temporary tables**: MSSQL `#name` and table variables, and PostgreSQL and MySQL temporary tables, can be created, filled and dropped. MSSQL `##global temporary tables` (those of other connections), and aliases or CTE names that start with `#`, are blocked (because they could be used to edit a real table as if it were temporary).
    - These are also blocked in AI queries: functions that read server files or write over another connection (the same with a schema prefix or quotes), lock functions and table lock hints, MSSQL names in other databases or linked servers (`db.schema.table`), MySQL names that point to a database outside this data source (`otherdb.table`, `SHOW TABLES FROM otherdb`, including system databases such as `mysql` and `sys`. `information_schema` is allowed), implicit transactions, and PostgreSQL `SET search_path`. Procedure arguments accept values only (strings, numbers, variables and so on). If a connection fails, the server's message (address, account name) is shown on screen only, and the AI gets only an error code.
    - **Checked procedures**: The AI runs only procedures that are allowed for it. It asks first every time it runs one.
    - **Checked functions**: Of the functions you created in the database (user-defined functions), only the checked ones can be used in the AI's queries. Built-in functions such as UPPER and COUNT do not matter. If you write only the name without a schema, functions with that name must be checked in every schema where they exist (because the server decides which one is called).
    - **Where to check them**: Click the ✓ button on the data source row (or right-click > Procedures and functions the AI may run) and a window opens. Procedures and functions are grouped by schema, and checking a schema or a "Procedures" or "Functions" group checks everything inside it. Combine **Select all shown** with the name filter to check only, for example, "those starting with usp_Report". To change just one in the tree, use right-click > Let the AI run it, or the **Let the AI run it** checkbox above the definition tab (checking does not collapse the tree).
  - **Data source explorer**: Folders and data sources appear on the left like an explorer.
    - Use the folder button to make a new folder, and drag data sources or folders into other folders. Drop on an empty area to move to the top level.
    - When you hover over a folder, the buttons **Add a data source here**, **New folder inside**, **Rename** and **Delete folder** appear. If you delete a folder, the data sources inside move up to the parent folder (data sources are not deleted).
    - Click a data source and its object tree opens below it. Click again to collapse. On hover, the buttons **Settings**, **Procedures and functions the AI may run** and **Refresh** appear (a double click also opens settings).
  - **Browsing**: In the tree under a data source, each schema shows its tables, views, procedures, functions and triggers. Click a table to open its columns, or click a procedure or similar to open its definition, in a new tab. When you hover over a row, the buttons "Show the first 100 rows", "Paste the name into the query window" (inserts the name at the cursor in the current query tab) and "Show the definition" appear.
  - **Right-click menu**: Right-click a row in the tree to see what you can do with that object.
    - Table: Show the first 100 rows, Count rows, Show the definition, **Add a column…**, Write INSERT statement, Rename…, Insert or copy name, **Empty the table…**, **Delete…**
    - Procedure or function: **Edit the definition**, Write execute statement (opens a new tab with the argument slots filled in), Let the AI run it, Insert or copy name, Delete…
    - Schema or a group such as "Tables" or "Procedures": **New table, view, procedure or function…**, the check window, Refresh. Data source row: New query tab, New table, the check window, Refresh, Settings.
    - Add column, New table and Rename do not run right away. They open the SQL to edit in a new tab. Fix the names and types, then run it. Truncate and Delete run right away after a confirmation window.
  - **Editing definitions**: When you open a procedure, function, view or trigger, its definition opens ready to edit (it is shown rewritten as `ALTER` for MSSQL, `DROP … IF EXISTS` + `CREATE` for MySQL, and `CREATE OR REPLACE` for PostgreSQL). After editing, press ▶ (⌘/Ctrl+Enter) to apply it, and the result shows below.
  - **Search**: Enter two or more characters in the search box at the top left to search names, bodies (the contents of procedures, functions, triggers and views) and column names. A body match also shows the matching line.
  - **Query tabs**: Add a tab with +. ⌘/Ctrl+Enter runs the statement at the cursor (a block separated by blank lines), and ⌘/Ctrl+Shift+Enter runs the whole tab. If you have a selection, only that runs. Results show up to 1000 rows. Click a cell and press ⌘/Ctrl+C to copy it, or copy everything with the button below.
    - Right-click a tab to see **New query tab, Duplicate, Rename, Pin, Close, Close other tabs, Close tabs to the right, Close all tabs**. Double-clicking the tab name also renames it. A middle click closes it.
    - **Pinned tabs** show first with a pin, and stay when you use Close other tabs or Close all tabs. A query tab's text, name and pin are kept when you reopen the app.
  - **AI panel on the side**: To the right of the DB tab, you ask the AI about the data source you picked ("Find the procedure that cancels an order and explain it", "Write a query for last month's sales").
    - The AI uses only that one data source and only the database tools (it does not use other tools such as notes or files in this conversation). It only queries, and it asks first every time it runs a checked procedure. It also cannot use user-defined functions that are not checked.
    - The results it receives are limited to "Rows sent to the AI" in the data source settings (200 by default).
    - If an answer contains SQL, a **Put the SQL in a new query tab** button appears. It only puts it there. You press run yourself.
    - **Bring in a project conversation**: Type **#** in the input box or click the # button, then pick in the order **Work conversations › project › conversation**. Projects come first (with the number of conversations for each), and when you click a project only its conversations show. That conversation (up to the last 30 turns) is sent with your next question so you can continue the work.
  - **Using it in a project**: For the AI in the Work tab and terminal to use databases, you must pick the **Databases** plugin in that project.
    - In the **Work** tab, project in the left list > **Plugins** gear, check **Databases**. The AI of a project that has not picked it gets no database tools at all.
    - Click project > Plugins > **Databases** and a window opens for choosing the data sources this project's AI can use. Pick "All data sources (including ones added later)" or "Only the checked data sources". If the AI tries to use a data source that is not checked, it is blocked.
    - On top of that, the project permissions (Settings > AI tool permissions) "Database" row still applies.
    - The AI panel next to the DB tab is separate from this, and always uses only the one data source picked in that tab.
- **Plugins in the Work tab**: For each project you pick the **plugins to use**. Only the AI tools of the picked plugins are given to that project's AI. Of the built-in plugins, Databases uses this place (project settings).
  - **Picking**: In the Work tab's left list, under the current project, there are **Plugins** and **Conversations**. Click the ⚙︎ next to Plugins and a window for picking opens.
    - **What you pick in the Default project is used in all projects.** Other projects pick more on top of that (what was picked in the Default project is checked and locked). Use "Same as the Default project" to go back.
    - Installing or turning on a plugin in Settings does not attach it to a project by itself. Pick it with ⚙︎ in the project where you will use it, and then it shows in that project and the AI uses it. To use it in all projects, pick it in the Default project.
    - Only the plugins you use show in the project tab, side panel, widgets and input box buttons, and **the project's AI also uses only the tools of the plugins in use.** The skills, guidelines and MCP servers a plugin gives the AI also go only into projects that use that plugin (the install window and the list in Settings > Plugins show what it adds. A plugin that adds an MCP server can start a program on this computer, so install only ones you trust).
    - Click a plugin in the list and a single window shows **what that plugin adds to this project**: the values to enter, the MCP servers it attaches, the AI settings it adds, the plugins it works with, and the plugin's project settings.
    - **Values to enter**: Values the plugin takes, such as an address or token. If you enter them in the Default project they are used in all projects. Other projects clear "Use the value of the Default project" and enter their own. Secret values are kept in the keychain and are not shown again (to change one, enter a new value and save). If a required value is empty, a red dot shows next to the plugin in the list, and MCP servers that use that value are not attached.
    - **Plugins it works with**: Some plugins only run when another plugin (for example Jira or Databases) is present. If you check such a plugin in the picking window, the plugins it needs are checked too ("Needed by ○○"). If a needed plugin is missing or off, the plugin stays idle, and the reason shows in Settings > Plugins and in this window.
  - **Project tab**: If the project uses the plugin, a tab appears in the tab row above the project. When you pick the tab, the plugin takes the whole center (where the conversation goes), and **Conversation** takes you back.
  - **Side panel**: The plugin's icon appears in the top row of the Work tab (next to the Today icon). Click it to open it beside the conversation, and click again to close. Only one side panel shows at a time: click Today to switch to Today, or click a plugin icon to switch to that plugin. Moving it and resizing it work the same as the Today panel.
  - **Per conversation**: The plugin button in the row above the conversation view opens a menu with two groups. In **Plugins in this conversation** you add or remove plugins for this conversation only (plugins that only have AI tools, such as Google Calendar, are also picked here, and the AI uses only the tools of the picked plugins). **Widgets above the conversation** lists only the plugins this conversation uses that have a widget, and only the checked ones show above the conversation. This check is **remembered per project**, so it looks the same in all conversations of that project (including new ones). If it gets cluttered, clear the check to hide it. Click the chevron (or the name) in a widget's header row to collapse it so only the header row is left and the conversation area gets wider. Click again to expand. What you collapse stays collapsed in all conversations on this device. What you pick in a new conversation becomes that conversation's when you send the first message.
  - **Filling the text to delegate to the AI**: A plugin in the Work tab can fill text into the delegate box. It only fills it in and does not send. You read it and click send yourself.
- **Input box plugins**: A plugin with an input box extension gets a plugin button next to Attach in the input box. Click it and pick a plugin, a window opens, and the text the plugin produces goes into the input box (you press send yourself).
  - **Work tab**: It shows the plugins that conversation uses.
  - **Chat**: Pick which to use in the workspace settings under **Input box plugins**, then for each channel pick again from those in the channel's right-click menu under **Input box plugins…**. This applies to this device only.
  - **Notes**: There is a button in the row above the note, and the text goes in at the cursor.
- **Plugins that use another plugin's tools**: For a plugin to use the tools of another plugin such as the database plugin, you grant a permission at install time such as "Use the 'db' plugin's tools the same way as the AI".
  - The rules are the same as when the AI uses them. Queries run as they are, and anything that changes data (for example running a checked procedure) asks every time in a "Plugin 'name' wants to run this" window.
  - The database blocks (query only, checked procedures only, rows sent to AI) still apply, and the connection address and account are not given to the plugin.
  - If a plugin asks for the tools of another plugin together with the permission to send to outside addresses, the install window shows a warning. Install it only if you trust where it sends.
- **Connection info**: A plugin that signs in to a service has a "Connection info" row at the top of its settings screen.
  - If the plugin came with the value (client ID), there is nothing to enter. You sign in right away.
  - If it did not, an input field shows. Follow the instructions on the screen, and enter the client ID you made in that service (and the secret too, depending on the service) and save. The built-in plugins (Google Calendar, Outlook, GitHub) are in this case now.
  - Even if it came with a value, you can replace it with your own using the ✏️ button, and the ↺ button returns it to the value it came with. Changing it signs you out of that service, so sign in again.
  - The values you enter are locked on this device only and are not shown on the plugin screen.
- **Data a plugin provides**: When a plugin offers its own data (for example issues or a customer list) to the app, you can find and use it in other parts of the app.
  - When you delegate to the AI in the Work tab, find and attach it with **#**. It also shows up as "Plugin" in note link insertion and quick search (⌘/Ctrl+K).
  - Click that link and the content shows as text in a small window. If there is an original address, there is an **Open the original** button.
  - Plugins also exchange data with each other. A plugin reads data only if the plugin that provides it allows that plugin, and only if the reading plugin was granted the "Read data provided by plugin ○○" permission at install time.
- **Plugins and AI schedules, projects**: A plugin that was granted the permission can read events, tasks, the project list and AI schedules, and can create AI schedules (the install window shows that permission).
  - A schedule made by a plugin gets a **Plugin ○○** label in the schedule list. Because the plugin wrote the text it delegates, it always runs **with extra care**: it asks for approval each time it changes something, and it only reads files.
  - A plugin edits and deletes only the schedules it made. It cannot touch schedules you made. If you delete the plugin, the schedules it made are turned off.
- **Site sign-in (reading web pages)**: A plugin that reads an internal site that has no API (such as a service desk reached through groupware) shows the permission "Read web page text of ○○ in the app's browser, which keeps you signed in" in the install window.
  - The sites show under **Site sign-in** below that plugin in Settings > Plugins. Click the globe button and the site opens in the **App browser** (a small browser window with an address bar and back, forward and reload). Sign in there and close the window, and the app remembers the sign-in on this device. You can also go elsewhere by typing another address in the address bar. When a plugin asks for a sign-in, the app asks first and then opens the App browser. The window title always shows the address that is open now, so check where you are typing.
  - A plugin reads only the page text of the sites it was allowed. It cannot type, click or submit, and it does not receive passwords or cookies. Your Chrome does not need to be running, so it can also read in jobs that run on a schedule.
  - If the sign-in has ended, or your company SSO asks you to sign in again, the plugin reports "Sign-in required" (PLUGIN-0050), and the app opens that page in the App browser (behind your current window so it does not cover what you were using). Sign in there, then ask again. The app also leaves the page open in the App browser when it could not read it in time, so you can check what it shows. You can also tell the AI, "Open that address in the App browser", and it opens it (it only opens the page, and you sign in yourself). You do two-factor authentication yourself each time.
  - The logout button deletes the sign-in for that site left on this device.
- **Making a plugin**: At the bottom of Settings > Plugins, click the **Development guide** button next to "Install from folder…" (or "Open the plugin development guide" in the command palette) and the **plugin development guide** opens as a note.
  It contains the format, permissions and examples, so if you show this document to the AI and say what you want to build, it makes the plugin folder for you. Turn on developer mode and add the folder you made with "Install from folder…".
  If the manifest (plugin.json) is wrong, the install window shows what to fix below it.
  - If a plugin is granted the permission **Read the project's work folder** (`work.read`, since 0.2.23), it can read files inside the work folder of a project that uses it (read only, and not outside the work folder or the notes folder). Plugins that collect work folder documents on a screen, such as a progress screen, use it. The install window shows this permission.

## 11. Account and safety

- **Recovery key**: Shown once, the first time you run the app. It is not stored on this device, so write it down in a safe place. You use it to get your account back if you lose the device.
- Every record is signed, and chat and shared notes are locked with the workspace key (the channel key for private channels) as they travel.
- Settings are separate on each device and are not synced with other devices.

## 12. Backup and moving to another PC

In **Settings > General > Backup and restore** you back up this PC's Krillspace into **one file**, and on a new (or reset) PC you restore everything as it was with that file and your **recovery key**. To follow the steps in order, open the **Moving to another PC** guide (the button in the same place, the Help menu, or the command palette).

| What goes in the backup | What does not |
| --- | --- |
| Settings, shortcuts, events and tasks, pins | Logs, diagnostics bundles |
| The **notes folder** and added notes folders (including attachments) | The search index (rebuilt on the new PC) |
| **Workspaces**: chat, channels, shared notes, attachments, keys | The auto-backup folder setting (separate for each PC) |
| AI projects and conversations, artifacts, scheduled jobs, "Always allow" | The data location setting (the new PC uses its default location) |
| Installed plugins and their values, MCP servers and their keys and sign-ins | Old backup files |
| This device's keys and the recovery key bundle (so the new PC continues as the same device) | |

- **Lock**: The whole backup file is **locked with the recovery key.** Even if you put it in a team drive, nobody can open it without the recovery key. So you need the recovery key to make a backup, and you must not keep the recovery key in the same place as the backup file.
- **It works for one person too**: Chat and channels are restored from the backup file as they are, not fetched from other devices, so everything comes back even if you are alone in the workspace.

### When you move or reset a PC

1. **Old PC**: Check where you wrote down the recovery key. If you don't have it, make one first. The recovery key is the long string (`WA1-XXXX-…`) shown only once, in the "Store your recovery key" window the first time you started the app.
2. **Old PC**: In **Moving to another PC > Make the backup file**, click **Back up and stop this PC**.
   - When the backup is done, the app restarts, and on this PC it does not open the workspace. This is because chat gets tangled if the new PC and the old PC both write records as the same device.
   - If you decide not to restore on the new PC, go back with **Use this PC again** on the lock screen.
3. Put the file you made (`.krillbackup`) in your team drive (Google Drive, Dropbox, OneDrive, NAS) or copy it to a USB drive. **Check that the drive app has finished uploading before** you reset the PC.
4. **New PC**: Install and start Krillspace. In the recovery key window that appears first, click **Restore from a backup file** (if you closed it, use the restore button in Settings > General > Backup and restore).
5. Pick the backup file you downloaded, enter the recovery key, and click **Restore and restart**. The app restarts and everything is back as it was.
   - Notes are unpacked into the new PC's notes folder (Documents > Krillspace > Notes) if it is empty, and otherwise into a new folder next to it.
   - Settings and data already on the new PC are not deleted. They are moved aside into a `before-restore-…` folder in the app data folder.
6. Turn on auto-backup separately on each PC. If an MCP server or plugin asks you to sign in again, sign in once more.

### If you lose the recovery key

The app does not keep the recovery key, so it cannot show it again. Instead, make a new key with **Create a new recovery key** in **Settings > General > Backup and restore** (or **Lost it? Create a new one** in step 1 of the Moving to another PC guide).

- Write down the new key and enter its last four characters, and then it changes. If you close before that, nothing changes.
- Backups you make from now on are locked with the new key. **Backup files made earlier open only with the old key**, so make a new backup right after you create the new key.
- Workspaces you have already joined keep working on this PC. The old key can no longer be entered on this PC, and other PCs that were tied to the old key stay as they are.

### Regular backups

- **Make the backup file** (the download icon) saves the current state to a file while you keep using this PC.
- If you turn on **Back up automatically every day** and pick a folder such as Google Drive, it backs up to that folder once a day. It keeps only the latest 3 and sends older ones to the trash. Even if the PC suddenly breaks, you can restore from the newest file in that folder.
- Chat and notes written after a backup are not in that backup. If the old PC is still alive and you restore a new PC from an old backup, the two PCs will write records separately as the same device, so do not use Krillspace on the old PC.

## 13. App updates

**Settings > General > App update** shows the current version and whether there is a new one.

- **Update automatically** (on by default): It checks whether a new version is out shortly after you start the app, and then once a day.
  - **Windows (app installed with the installer)**: It downloads the new version and tells you at the bottom of the window. Click **Restart to update** to install right away, or if you don't, it installs when you quit the app.
  - **Mac**, and **apps run from an unzipped folder**: It tells you a new version is out, and **Open the download page** lets you download it in the browser (on a Mac the app is not signed, so it cannot replace itself).
- If you **turn off** automatic updates, it checks nothing by itself. It checks only when you click the **check button** (the round arrow) next to the version, and on the Windows installer version you must click the **download button** to get it.
- When it checks for updates, the only thing the app sends is a request for the "new version info file". It does not send notes or account information.
- If it says "a build with no place set for new versions", it is an installer you built yourself or a version whose release repository is not set yet. In that case, download from the Releases page yourself.

**Start automatically when the computer starts**: Turn on "Start Krillspace when I log in to this computer" under **Settings > General > Startup** and the app launches when you log in. This value is recorded on the computer (OS), not in the app.

- Mac: Because the app is not signed, the first time you may have to allow Krillspace in **System Settings > General > Login Items**. If permission is needed, the settings screen tells you so.
- Windows: Even if you close the window, it stays in the notification area (tray) and runs in the background.

## 14. When something goes wrong

- **Settings > Diagnostics**: Version, copy diagnostics, make a diagnostics bundle. A diagnostics bundle does not include note contents, keys or absolute paths.
- If you can't see another device: Check that it is the same workspace, that the Windows firewall allows the app, and, if it is on a different network, whether there is a signaling server or a shared folder.
- If things don't arrive through the shared folder: Check that the drive app is syncing that folder, and that both devices picked the same folder.
