<div align="center">

<img src="app/resources/icon/icon.png" width="112" alt="Krillspace icon">

# Krillspace

**An all-in-one workspace for getting work done with AI agents**

Notes, team chat, calendar, a file explorer and a terminal are in one app, and the AI looks things up in them as it works.<br>
Folders, guidelines, conversations and schedules are kept separate for each project, and plugins add more screens and AI tools.<br>
It runs on your PC with no server behind it, and you can pick up the same conversations on your phone.

English · [한국어](README.ko.md)

[![Latest release](https://img.shields.io/github/v/release/hwRyu/krillspace?label=release&color=2f6fde)](https://github.com/hwRyu/krillspace/releases/latest)
![macOS · Windows](https://img.shields.io/badge/PC-macOS%20%C2%B7%20Windows-555)
![Phone: web app (PWA)](https://img.shields.io/badge/phone-web%20app%20(PWA)-2f9e62)
![Claude Code · Codex](https://img.shields.io/badge/AI-Claude%20Code%20%C2%B7%20Codex-d97757)
[![GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)

[**Download**](https://github.com/hwRyu/krillspace/releases/latest) · [Highlights](#highlights) · [On your phone](#on-your-phone) · [AI features](#ai-features) · [Built-in tools](#built-in-tools) · [Getting started](#getting-started) · [FAQ](#faq)

<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">
<img src="docs/images/hero.png" width="880" alt="The Work screen on a PC with the phone screen beside it. Both show the AI's answer after it read the meeting notes, the channel and the to-dos to prepare for a design review">
</picture>

</div>

To get an AI to prepare for a meeting, you usually have to paste in the last meeting notes, copy the chat, and type out the schedule. In Krillspace you write "Prepare for the design review tomorrow". The notes, chat and calendar are in the same app, so the AI looks up what it needs.

It uses the AI agent installed on your PC. **Claude Code** and **Codex** are supported today. The interface is available in English and Korean.

## What you can ask for

| You write | You get |
| --- | --- |
| "Prepare for the design review tomorrow" | A table of topics and open decisions, taken from the meeting notes, channel and to-dos |
| "Make a one-page deploy status board" | A web page with progress bars and a checklist, opened next to the conversation |
| "File a service desk request for account access" | The form filled in and submitted in the app browser |
| "Post this as a deploy approval" | A form with approval buttons posted to the channel |
| "Sum up what was posted overnight", scheduled for 8:50 on weekdays | A summary and a notification every weekday at that time |

## Highlights

- The AI searches your notes, chat, calendar, to-dos and the files on your PC. You don't paste material into each conversation.
- Krillspace keeps its own index of file names and searches as you type. Finding a name in an index of one million files takes less than 0.01 seconds. On Windows it searches the whole PC without a separate search program such as Everything.
- Notes are `.md` files in your folder. Tables and flowcharts are drawn as you edit, files, events and chat messages can be linked, and the AI can summarize or continue the note you have open.
- There is no phone app to install. Scan a QR code to open Krillspace in the browser, and add it to the home screen to use it like an app (PWA). It connects through Tailscale or a relay server in your own account.
- Krillspace runs no servers. Team chat is encrypted and sent between your teammates' PCs. There is no per-seat fee.
- The AI asks for approval before it edits a note, posts a message or clicks a button on a website. You can undo its note edits and the events it creates.
- It runs on the AI agent subscription you already have, without an API key. If you hit a usage limit, it can continue automatically once the limit resets.
- Schedules start the AI at a set time, on a meeting reminder or when someone mentions you in a channel.
- Browser control is built in. Without a browser extension or a browser MCP server, the AI can open and read sites, fill in forms and take screenshots.
- Plugins add screens and AI tools. You can also add MCP servers, skills and hooks from inside the app.

## On your phone

On your PC, open Settings > Mobile, choose how to connect, and scan the QR code with your phone's camera. The phone connects to the app on your PC, so the PC and Krillspace have to be running.

<p align="center">
<img src="docs/images/phone-work.png" width="208" alt="Work tab on the phone: a conversation with the AI on the PC">
<img src="docs/images/phone-approval.png" width="208" alt="Answering an approval request on the phone: the site and each step are listed">
<img src="docs/images/phone-schedules.png" width="208" alt="Schedules on the phone: morning briefing, weekly report draft, meeting prep, reply drafts">
<img src="docs/images/phone-artifact.png" width="208" alt="An artifact on the phone: the deploy status page">
</p>
<p align="center">
<img src="docs/images/phone-chat.png" width="208" alt="Chat tab on the phone: a deploy approval with Approve and Reject buttons">
<img src="docs/images/phone-form.png" width="208" alt="Filling in the deploy approval form on the phone">
<img src="docs/images/phone-calendar.png" width="208" alt="Calendar tab on the phone: two weeks of events">
<img src="docs/images/phone-files.png" width="208" alt="Files tab on the phone: documents recently changed on the PC">
</p>

| Tab | What you can do |
| --- | --- |
| Work | Continue conversations from the PC, start new ones, add instructions or stop the AI midway, review a plan before it runs, attach photos, approve requests, add and edit schedules |
| Chat | Post messages and photos, mention people with `@`, link channels and notes with `#`, send and approve forms |
| Files | Find files on the PC, view photos, PDF, Word, Excel and PowerPoint, save them to the phone, hand them to the AI |
| Calendar, Notes | Read two weeks of events and your notes |

Your phone gets a notification when the AI finishes, when it is waiting for approval, and when someone mentions you. Notifications need an https connection. On iPhone they also need iOS 16.4 or later and the app added to the home screen.

Editing notes and files, changing settings and designing forms are still PC only.

### Tailscale or a relay server

<img src="docs/images/phone-connect.png" width="640" alt="Mobile settings: a choice between Tailscale and a relay server, with a QR code and a connection code">

| | Tailscale | Relay server |
| --- | --- | --- |
| On the phone | Tailscale app | Nothing |
| On the PC | Tailscale | Node.js, to deploy the server |
| Setup | Sign in with the same account | Deploy once to your own Cloudflare account ([how to](app/relay-cloudflare/README.md)) |
| Connection | A private network between your devices | Through the server you deployed |
| Address | http, https | https |

The relay is serverless and runs on Cloudflare Workers, so there is no machine to look after. It is designed so that one person's use fits in the free plan.

Both ways are end-to-end encrypted (ChaCha20-Poly1305) with a key carried in the QR code. The relay can't read the contents. If you lose your phone, remove it from the list on your PC to cut it off.

## AI features

[Adding instructions midway](#adding-instructions-midway) · [Artifacts](#artifacts) · [Operating websites](#operating-websites) · [Approvals and undo](#approvals-and-undo) · [Schedules](#schedules) · [Projects](#projects) · [Attaching material](#attaching-material) · [Quick questions](#quick-questions) · [Supported AI agents](#supported-ai-agents)

Type a task on the Work screen. The AI works in the background and leaves its answer there. You can run several conversations at once and continue them after restarting the app.

When a task has several steps, the AI's steps appear as a list above the answer and are checked off as they finish. The phone shows the same list.

The title row of a conversation shows the AI and model in use. Click it to change the model for that conversation at any point.

Pictures the AI makes open right under the answer, side by side if there are several. Click one to enlarge it and move between them. Documents and tables stay as cards you can open.

### Adding instructions midway

You can keep typing while the AI is working. What you send is added to the task in progress, so you don't have to stop it and start over.

<p align="center">
<img src="docs/images/steer.png" width="720" alt="While the AI was drafting a weekly report, the user asked for a table with next week added, and the answer reflects that">
</p>

In this conversation, "Make it a table, and add next week too" was sent while the AI was drafting a weekly report. The AI reads the message at its next step and takes it into account. You can also use this to cut work short, for example "skip the remaining steps".

It works with every supported agent, and from your phone. Files can be attached once the answer is finished.

### Artifacts

Ask the AI for a web page, document, flowchart, drawing or piece of code and it opens next to the conversation. Web pages are interactive right there.

<img src="docs/images/artifact.png" width="880" alt="Asked in the conversation on the left to set alert wording to 70%, the AI has updated the deploy status page on the right to its second version">

Say "Alert wording is at 70% now. Update it" and the AI saves the change as a new version. The last 50 versions are kept, so you can go back.

<img src="docs/images/artifact-flow.png" width="880" alt="A deploy and rollback flowchart drawn by the AI, next to the conversation">

Each project has a list of its artifacts. If you say "add this week to that status board" in a different conversation, the AI finds the old one and edits it.

<p align="center">
<img src="docs/images/artifact-list.png" width="720" alt="The artifact list: an SQL query, a customer notice, a flowchart and a status page">
</p>

- Save an artifact as a file or copy its contents. Documents and flowcharts can also be saved as notes.
- Artifacts run in a frame with no access to your data or the internet, so they can't show information fetched from outside, such as live stock prices.

### Operating websites

The AI can use internal sites that have no API through the app's own browser. Sites you have signed in to stay signed in.

You don't install a browser extension or a separate browser MCP server such as Playwright MCP. The tools for opening, reading, clicking and capturing pages are built into the app and are connected automatically to the AI doing the task.

<img src="docs/images/web-control.png" width="880" alt="In the app browser, the AI has filled in a service desk form and pressed Submit">

The arrow on the button is the AI's virtual pointer. Your own mouse and keyboard are left alone and the window opens in the background, so you can keep working.

- For each site it asks whether to allow this once or for the whole task, and it asks again when it moves to another site.
- The AI does not enter logins, passwords, card numbers or verification codes. Enter those yourself, then tell it to continue.
- Press **Stop** or close the window to stop it.
- Ask "capture this page and show me" to get a picture of the visible screen, the whole page or a single table under the answer. It is also saved as a PNG in the working folder.
- It fills several fields in one go, including dropdowns that the site built itself.
- You can turn this off in the project settings.

To read a page the AI uses the text instead of screenshots, and after a click it reads only what changed, so it uses fewer tokens. We gave Claude Code the same tasks with the app browser and with the Claude in Chrome extension:

| Task | App browser | Claude in Chrome |
| --- | ---: | ---: |
| Fill in and submit a practice form with a date and dropdowns | 86,133 | 308,605 |
| Search Wikipedia, open an article, follow a link | 112,625 | 204,472 |
| Find two values in a long Wikipedia article | 48,679 | 176,734 |
| Search and sort a table | 107,756 | 135,625 |

Total input tokens, including cached ones. Median of three runs each with Claude Sonnet 5.5 in December 2026; every answer was correct in both. Results vary with the site, the task and the model.

### Approvals and undo

When the AI wants to edit a note or post in chat, an approval dialog lists the steps it will take. The same request appears on your phone. If nobody answers within two minutes, the action is not carried out.

<p align="center">
<img src="docs/images/approval.png" width="620" alt="The approval dialog lists what the AI will do on the site, with Deny, Allow this site for this task, and Allow once">
</p>

Choose **Always allow** for things you approve often. It applies only to that project, and you can cancel it later.

You can review the lines the AI changed in a note and revert them. To-dos and events it created and messages it posted can be undone too. Files it edited directly in a project folder can't be reverted here, so keep those in git.

<p align="center">
<img src="docs/images/diff.png" width="720" alt="Lines the AI changed in the meeting notes: red lines were there before, green lines are what the AI wrote">
</p>

Each conversation has a mode.

| Mode | Behavior |
| --- | --- |
| Normal | Does what the project allows and asks about the rest |
| Plan only | Answers with a plan and changes nothing. Press **Go ahead with this plan** to run it |
| Without asking | Edits files and runs commands without asking. Posting in chat and editing notes still need approval |

### Schedules

<p align="center">
<img src="docs/images/schedules.png" width="720" alt="Schedules: a weekday morning briefing, a Friday report, an event reminder, and mentions in a channel">
</p>

| Starts | Example |
| --- | --- |
| At a set time | Sum up overnight messages at 8:50 on weekdays. Write the monthly report on the last day of the month, or the Friday before if that is a weekend |
| At an interval | Check for new requests every 30 minutes during working hours |
| On an event reminder | Gather material 10 minutes before a meeting with "review" in its title |
| On a chat message | Draft a reply to a message that mentions you |

Results collect in one conversation per schedule, and you get a notification when a run finishes. If you attach a channel with `#` and set the period to "Last month", each run reads the month before that run. If the app was off at the scheduled time, the job runs once when you open the app within 12 hours.

Schedules that start from something another person wrote, such as a chat message, ask again before changing anything, even if you always allow that action.

### Projects

Projects keep different pieces of work apart. Create one by choosing the folder you work in, and its conversations, artifacts, schedules and AI settings are stored separately.

<p align="center">
<img src="docs/images/project.png" width="620" alt="Project settings: guidelines, skills, subagents, slash commands, MCP servers and hooks on one screen">
</p>

| Setting | What it is |
| --- | --- |
| Guidelines | Rules the AI always follows, such as "start with the conclusion". Channels can have team guidelines too |
| Memory note | A note where the AI writes down rules it learns and reads them in the next conversation. You can edit it |
| Skills, subagents, slash commands | Create and edit them on screen |
| MCP servers, hooks, plugins | Choose or add the ones this project uses |

Settings you add here are stored in your notes folder and passed to the AI when it runs. Nothing is written to the project folder, so your personal settings stay out of the repository. You can copy them to another project or export them to a file.

### Attaching material

Press `#` to choose something the AI must read. Attach a whole channel for a period, or go into the channel and pick a single message or form.

<p align="center">
<img src="docs/images/attach.png" width="620" alt="The # picker inside a channel, choosing between a period, messages and forms">
</p>

Notes, files, events and plugin data are in the same picker. Files and screenshots can be dragged in or pasted. Attach a form and say "post it with this", and the AI fills in the fields and posts it to the channel after you approve.

### Quick questions

From any program, press ⌃⇧Space on a Mac or Ctrl+Alt+Space on Windows to open a small question window. Esc closes it. Your questions are kept as conversations in the project.

<p align="center">
<img src="docs/images/quick-ask.png" width="620" alt="The quick question window: asked what still needs deciding this week, the AI answers with two items">
</p>

### Supported AI agents

You choose one when you start a conversation.

| | Claude Code | Codex |
| --- | :---: | :---: |
| Conversations, step lists, adding instructions midway | ✅ | ✅ |
| Reading and writing notes, chat, calendar and files | ✅ | ✅ |
| Artifacts, operating websites, schedules | ✅ | ✅ |
| Project guidelines, attached files and images | ✅ | ✅ |
| MCP servers, skills, subagents and hooks added to a project | ✅ | ✅ |
| Actions in the project folder that aren't allowed yet | Asks you | Skipped without asking |

The last row applies to editing files and running commands in the project folder. To let Codex do that, allow it beforehand under **On its own** in the project settings. Codex does ask for approval before editing notes or posting in chat.

A `.mcp.json` in the project folder is read only by Claude Code. Codex does not support SSE MCP servers.

Notes, chat, files, the calendar and the terminal also work without an AI.

## Built-in tools

### File explorer

<img src="docs/images/files.png" width="880" alt="Files: the Quotes folder with a preview of an Excel quote">

**Its own index**

- The app indexes file names ahead of time, so a search doesn't have to walk your folders. In a test with one million files, finding a name took less than 0.01 seconds (Apple M1). An index that size uses about 50 MB of memory.
- When you create, delete or rename a file, the index changes right away.
- On Windows it covers all local drives. The first run takes a few minutes; after that the app loads the saved, encrypted index when it starts. If you already use Everything, you can search with that or switch to the app's index.
- On a Mac the app indexes the folders you pick, and searches the whole computer with Spotlight.
- For the folders to scan (Documents, Desktop and Downloads by default), the text of Word, Excel, PowerPoint, PDF and Hangul documents is indexed too. If you can't remember a file's name, search for a word written in it.

**Quick search**

- Press ⌘/Ctrl+Shift+F in any program to open the search window. Results appear as you type. Press Enter to open one, or drag it into a note or chat.
- Pick the kind, date and size with buttons, or type them into the search.

| Search | Finds |
| --- | --- |
| `quote ext:xlsx;pdf` | Excel and PDF files with "quote" in the name |
| `meeting type:doc dm:7days` | Documents with "meeting" in the name, changed in the last 7 days |
| `type:media size:>100mb` | Video and audio files over 100 MB |
| `contract path:2026` | "contract" files whose path contains "2026" |

- Each pane has its own search box for searching only the folder you have open. Every tab keeps its own results.
- The AI finds and reads files with the same search. Ask it something like "find last month's quotes and compare them".

**Viewing and organizing**

- Preview images, PDF, video, audio, Word, Excel, PowerPoint and Hangul documents (hwp, hwpx) in the app.
- Split the screen into two or four panes and drag files between them. Deleted files go to the trash.
- File links in your notes keep working when you move or rename the file in the app.

### Team chat

There is no sign-up. People join a workspace with an invite code and a password.

<img src="docs/images/chat.png" width="880" alt="Chat: the conversation in a development channel, and a deploy approval form with Approve and Reject buttons">

- Channels, private channels, direct messages, threads, reactions, mentions and attachments
- Shared notes that several people edit in a channel
- Channel tabs for the notes, sites and plugin screens you use often
- Event cards that collect replies
- AI summaries of messages you missed. Each workspace decides whether the AI may read its chat

Messages are encrypted and go between teammates' PCs, with no central server. Turn on all three ways below and the app uses whichever connects.

| Way | Used for | What you need |
| --- | --- | --- |
| Direct | Same office, same Wi-Fi | Nothing, devices find each other |
| WebRTC | Different networks, such as home and office | The address of a signaling server. Behind a strict firewall, a TURN server as well |
| Shared folder | People online at different times | A folder in Google Drive, Dropbox, OneDrive or on a NAS |

### Forms and workflows

Make forms for messages with fixed fields, such as deploy approvals, time-off requests and incident reports. With a workflow, a form posted to a channel gets buttons such as Approve and Reject.

<p align="center">
<img src="docs/images/form-edit.png" width="520" alt="The workflow of the deploy approval form: pressing Approve replies in the thread and posts to the deploy channel">
</p>

- Each button can run up to five steps: reply in the thread, post to another channel, open a link or open the next form.
- You can let only the approver named in the form press the buttons. The card records who pressed what, and that can't be changed later.
- Fields can be short text, long text, a date, a checkbox, a choice or a person.

### Notes

Krillspace opens the `.md` files in your folder as they are. Changes made by another editor or by the AI show up right away.

<img src="docs/images/notes.png" width="880" alt="Notes: meeting notes with a table and a mermaid flowchart">

**Writing**

- Tables, checkboxes, code and mermaid diagrams are drawn in the editor itself. There is no save button; the note is saved when you stop typing.
- Type `/` to insert tables, to-dos, code, dates and today's events.
- Press ⌘/Ctrl+Shift+Space in any program to write a quick note.
- Put the cursor in a code block and press ⌘/Ctrl+Enter to run it in the app's terminal.
- Find and replace with match case, regular expressions and whole words, and export to PDF.

**Linking**

- Type `#` to find another note, a file, an event or a chat message and insert a link to it. Links keep working when a note is renamed or moved to another folder.
- Create a meeting note from a calendar event, or turn a chat thread into a note.
- Each channel can have shared notes that the team edits together.

**Working with the AI**

- The AI button above a note summarizes, polishes the writing, pulls out action items, continues writing or translates. Select a few lines to have it work on just those.
- When the AI edits a note, you can compare the changed lines and undo the edit.

### Calendar and to-dos

<img src="docs/images/calendar.png" width="880" alt="Calendar: a month with multi-day bars and meetings, and to-dos at the lower left">

- See Google Calendar and Outlook events together with the app's own calendar.
- Press ⌘/Ctrl+Shift+E and type "Meeting tomorrow at 3pm" to add an event.
- Link an event to a project and the AI treats it as part of that project.
- Notifications that arrive during an event are held and shown afterwards.

### Terminal

<img src="docs/images/terminal.png" width="880" alt="Two terminal panes under the meeting notes, with test results on the left and a folder listing on the right">

- Open it below or beside your notes and chat, with tabs and split panes. It uses your own shell.
- Run Claude Code here and it can use the app's notes and chat as tools. A colored dot shows whether it is working or waiting for you.
- ⌘/Ctrl+click a file path in the output to open it in the app.

### Plugins

| Included | What it does |
| --- | --- |
| Google Calendar, Outlook | View and create events |
| GitHub, Atlassian (Jira, Confluence) | Issues, pull requests and documents |
| Databases | MSSQL, MySQL/MariaDB, PostgreSQL, InfluxDB 1.x and 2.x. The AI can only run queries that read |
| Request Board | A board of requests from a channel |
| Schedule & Deadlines | Schedules and deadlines |

You can write your own. A plugin is one folder with a `plugin.json` and HTML and JS files. No build tools are needed. The [plugin guide](app/resources/guide/Krillspace%20Plugin%20Guide.md) explains how, and you can also hand it to an AI and have it write the plugin.

#### What plugins can extend

One plugin can do several of these at once.

**Places for a screen**

| Place | Where it shows |
| --- | --- |
| App tab | Its own tab in the left rail |
| Channel tab | Next to "Messages" above a channel. A checklist or board for that channel |
| Project tab | Next to "Conversation" in the Work tab. That project's board or issue list |
| Side panel | A narrow panel beside the conversation. Reference material, progress |
| Widget above the conversation | A low strip that stays above the conversation. Task status, progress |
| Input box button | Next to the input box in Work, chat and notes. A window where you pick something to fill in |
| Settings | Sign-in and connection settings, and values that differ per project |

**Adding to a project's AI**

- Gives the AI of projects that use the plugin guidelines, skills, subagents, slash commands and MCP servers. Other projects don't get them.
- Slash commands show in the input box's `/` list with the plugin's name (for example `/myteam:ticket <number>`).
- Values that differ per project (company address, team code, token) are entered in the project's settings window and filled into MCP server settings and guidelines. Secrets such as tokens are locked away by the app.
- Plugin code can add tools the AI calls. When the AI calls a tool from a plugin with write or outside-request permissions, the app asks for approval.
- Hooks run commands on this computer before or after the AI uses a tool, or when it finishes.
- All of this works the same with Claude Code and Codex.

**Connecting to the app's data**

- Puts events, to-dos and files from outside services into the app's calendar, to-do list and search.
- Reads and writes notes, chat, files, events and to-dos, within the permissions you allowed.
- Reads files in the project's working folder (progress documents, for example) and shows them on screen.
- Offers its own data to the `#` picker and note links, and reads data other plugins offer.
- Schedules work for the AI at set times, at intervals, on event reminders or on channel posts.

**Outside services and intranet sites**

- Sends requests only to addresses declared in its manifest. OAuth sign-in and API keys are held by the app and attached for the plugin; the plugin code doesn't see them.
- For intranet sites with no API (groupware, service desks), it reads page text once you have signed in in the app's browser.
- On those sites it can also click buttons, type text and take screenshots. You approve each site.

**Example: one plugin for a team's request process**

- A request board as a project tab, and the current step in the side panel.
- `/myteam:request <number>` has the AI take the request, make a working folder and ask for confirmation at each step.
- An MCP server for the ticket system, using the company address entered for each project.
- Request text from an intranet service desk with no API, read through the app's browser.
- A weekly report the AI is scheduled to write on Friday afternoon.

**Safety**

- The install window shows every place it will appear and every permission it asks for. It only does what you allowed.
- Screens run in an isolated frame and code in a hidden window; neither can reach the app's screens or other plugins.
- Plugins signed by a publisher you trust install as they are. Unsigned ones need developer mode.

### Also

- The ⌘/Ctrl+K command palette runs most features. Shortcuts can be changed.
- Light and dark themes.
- Back up notes, chat, projects and settings to one file and move to a new PC. You need the **recovery key** shown when you first opened the app.

## Install

Download it from [Releases](https://github.com/hwRyu/krillspace/releases/latest).

| Computer | Installer | Without installing | Updates |
| --- | --- | --- | --- |
| Mac (Apple silicon) | `.dmg` | `mac-arm64.zip` | The app tells you and opens the download page |
| Windows (x64) | `.exe` | `win-x64.zip` | The installed version downloads and installs them |

There is no build for Intel Macs or Linux yet.

The app isn't signed, so you'll see a warning the first time.

- Mac: right-click the app and choose **Open**. On macOS 15 and later, try to open it once, then press **Open Anyway** under **System Settings > Privacy & Security**.
- Windows: in the SmartScreen window, choose **More info**, then **Run anyway**.

## Getting started

1. The recovery key is shown once, the first time you open the app. Write it down somewhere safe.
2. Your notes folder is `Documents/Krillspace/Notes`. You can move it in Settings > General.
3. Install [Claude Code](https://docs.anthropic.com/en/docs/claude-code) or the [Codex CLI](https://github.com/openai/codex), sign in, and choose it in Settings > AI. If neither is installed, the app shows you the command.
4. Type a task on the Work screen (⌘/Ctrl+1). If you have a working folder, add it with the + next to **Projects** on the left.
5. For your phone, choose a connection in Settings > Mobile, press **Connect a phone** and scan the QR code.
6. For your team, create a workspace on the Chat screen and share the invite code and password.

The Work and Chat screens show a short tutorial the first time. The 💡 button at the top shows it again.

## FAQ

**Do I need a server?**
No. Notes, events and AI conversations are stored on your PC, and team chat goes between your teammates' PCs. You need a signaling server address only to connect teammates on other networks over WebRTC. With a shared folder you don't need that either.

**Does my data leave my PC?**
What you give the AI goes to its provider (Anthropic or OpenAI). Calendars and plugins you connect talk to their own services. Krillspace collects nothing.

**Does the AI cost extra?**
It uses the subscription and limits of the AI agent you already have.

**Does my PC have to stay on to use it from my phone?**
Yes. If the PC is off or asleep the connection drops, and it comes back when the PC does.

**Tailscale or a relay server?**
If you can install the Tailscale app on your phone, Tailscale is simpler. If you don't want to install anything there, use a relay server. You can switch later in Settings.

## Documentation

| Document | Contents |
| --- | --- |
| [User guide](app/resources/guide/Krillspace%20Guide.md) | Screens, shortcuts, how to use each feature, backup and troubleshooting |
| [Plugin guide](app/resources/guide/Krillspace%20Plugin%20Guide.md) | How to write plugins |
| [Phone relay server](app/relay-cloudflare/README.md) | Connecting a phone without Tailscale |
| [Development](app/README.md) | Running, testing and releasing, the structure and data formats |
| [Maintenance notes for AI](app/AGENTS.md) | Tracing problems by error code and log, and where the code is (in Korean) |
| [Release notes](app/release-notes/) | Changes in each version |

## Building from source

You need Node.js 20.

```bash
cd app
npm install
npm run dev        # run in development mode
npm test           # unit tests
npm run e2e        # launch the built app in a temporary folder and check it
npm run dist       # build the installer for this OS into app/dist
```

See [Development](app/README.md) for more. The screenshots use made-up sample data. Run `npx tsx scripts/readme-shots.ts` to take them again.

## License

[GPL-3.0](LICENSE). You may use, modify and distribute it. If you distribute a modified version, you must release its source under the same license.
