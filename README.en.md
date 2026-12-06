<div align="center">

# prt

**Ask questions as you read.**

[简体中文](README.md) · **English**

prt is a local PDF reader for Windows with an optional Codex connection. Drop an entire course or research folder to recursively import PDF, PPT, and PPTX files while preserving its structure. Choose Codex in the existing assistant workspace or reader to read source text and page images, open pages, and save notes. External Codex and Claude Code clients can connect to the same library. Both directions share papers and operation results while retaining separate chats.

[![Release](https://img.shields.io/github/v/release/975952/prt?style=flat-square)](https://github.com/975952/prt/releases/latest)
[![MIT](https://img.shields.io/badge/license-MIT-586976?style=flat-square)](LICENSE)

[Download installer](https://github.com/975952/prt/releases/latest/download/prt-setup.exe) · [Portable app](https://github.com/975952/prt/releases/latest/download/prt.exe) · [Quick start](docs/quick-start.en.md) · [Report an issue](https://github.com/975952/prt/issues/new/choose)

</div>

## Three workspaces · v1.4.6 in dark mode

These older screenshots illustrate the reading layout. v1.5.1 preserves the original assistant and adds an optional Codex connection, a tool execution timeline, and external Claude Code connections.

![Library with folders, search, and recently read papers](docs/assets/library-dark-16x10-en.png)

<sub>The library in dark mode, with first-page previews from six public papers including ViT and ResNet. [Papers and screenshot details](docs/assets/README.md).</sub>


![Reader showing the Transformer architecture alongside an illustrative explanation](docs/assets/reader-dark-16x10-en.png)

<sub>Paper: [Attention Is All You Need](https://arxiv.org/abs/1706.03762). The answer is illustrative.</sub>

When a paper or slide is hard to follow, you often copy text or take a screenshot, switch to an AI app, then return to find your place. Exam revision adds another round of searching through handouts and slide decks. prt brings reading, AI questions, and document organization into one workspace, keeping the source beside the discussion.


## Main features

**Verre** is the built-in assistant. Ask in the reading sidebar or expand the same conversation from the title bar. Press Q to add a selected PDF passage to the draft, or E to ask for an explanation. PDF citations link back to the original passage.

| Use case | In prt |
| --- | --- |
| **Exam revision** | Import PDF handouts and PPT/PPTX slides, ask AI to organize concepts and explain difficult passages, and discuss several documents together |
| **Document organization** | Import entire folders of PDF, PPT, and PPTX files with their original structure; preview and adjust AI classification before moving files, with organization history you can roll back |
| **Research reading** | Translate selections, explain passages, and ask whole-document questions; select screenshots or long captures to discuss equations, figures, and scanned pages |
| **Cross-file search and comparison** | Search a document, folder, or the whole library; ask cross-file questions with separate page references, jump to the source, and compare documents in tabs or tiled windows |
| **Paper and reference lookup** | Find local papers by title, research topic, or a description; search online, browse references, and manually import online results that have an available PDF link |
| **Notes and conversations** | Highlight and save notes alongside Codex; edits are versioned, conflicts preserve drafts, and operation receipts support conditional undo |
| **Optional Codex connection** | Chat in the reader or full workspace with whole-library access by default; inspect the execution timeline and tool results, follow up, stop tasks and restore conversations without a second prt model |
| **External Codex / Claude Code** | Create a scoped MCP connection to search, read images, navigate and save notes from an external client, with actual reader acknowledgements |
| **Reading comfort** | Continuous reading, two-page Book view, and single-page landscape slides; Glass, Rice paper, and Dark themes; Chinese, English, Filipino and German UI, with separate answer and translation languages |

PPT/PPTX import uses Microsoft PowerPoint on Windows to convert slides to PDF. Paper chat, reading guides and classification use Verre agents. Translation uses the model API configured in prt. Screenshot questions require an agent with image support.

Folder drops preserve nested paths and skip hidden names, system metadata, and folders without importable files. Drop onto a folder row in Library or the reader sidebar to choose the destination. Conflicting folder names receive a number. After import, the destination’s ancestors expand and the file tree refreshes to show its nested location.

## Library, the assistant, and the reader

Verre provides the reading sidebar and full assistant workspace. To let an external Codex or Claude Code client use the library, manage its connection under **Settings → Verre → MCP**. See the [integration guide](docs/codex-integration.md).

**v1.4.7** adds Filipino and German (Deutsch) for the interface, AI answers, and translation targets. Language changes preserve reading position and drafts; saved translations keep their original target when restored or retried.

**v1.4.6** improves workspace navigation and document organization. Navigation remains usable without reading history. AI classification checks the first page of papers that remain unclear after regrouping and shows unresolved reasons. When removing a folder containing subfolders, choose to keep the internal structure and move its contents up one level, or move all papers to the library root. Subfolder name conflicts receive a number; conflicting papers or other files keep the original folder to avoid overwrites.

Start in Library by default, or select the reader or Verre in Settings. Expand Verre from the reading sidebar, then use **Back** to resume reading the same page.

PDF organization uses filenames first, then first-page text or images when needed. It proposes flat topic folders, groups similar documents, and preserves existing organization where appropriate. Each classification replaces previous suggestions; files move only after preview and confirmation. Library has a resizable sidebar and shares the assistant workspace's dark background.

A selected passage carries the paper name and page number. A PDF citation in the reply returns to the source version and highlights the passage.

The separate **Book view** mode uses a two-page spread with a realistic page fold for portrait documents and a single page for landscape slides. Toolbars hide automatically. Translation and chat use movable floating cards, with saved translation history, source comparison, copying, and notes. Ordinary F11 fullscreen keeps the continuous reading layout.

Browse **All papers, Recent, Unread, or folders** from the sidebar. Search by filename or folder, and use the dedicated continue-reading card to return to your saved page. Import and library management stay within reach. During reading, use the top-bar Home button to browse the library, then select a tab to return with its reading position, zoom, and background generation preserved.

## Get started

1. Download **prt-setup.exe** from [Releases](https://github.com/975952/prt/releases/latest) and install it for your Windows account. Administrator privileges are not required.
2. Open **prt** from the Start menu or desktop shortcut and import PDF or PowerPoint files, or drag in an entire folder. Reading, search, and notes work without an AI service.
3. Choose an available agent under **Settings → Verre**. Configure **Settings → Translation API** for passage, text and screenshot translation.
4. The interface starts in **English**. Use **Settings → Language / 语言** to choose English, Simplified Chinese, Filipino or Deutsch (German). The answer language and translation target can be set separately.

Windows 10/11 x64 and [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) are required. The reader and built-in MCP bridge do not require Node.js; Codex chat requires an available local Codex runtime. Settings reports runtime and connection issues. For portable use, place **prt.exe** in a writable folder. Provider charges may apply.

The [latest release](https://github.com/975952/prt/releases/latest) provides a Windows setup wizard, Start menu and desktop shortcuts, upgrades, and an uninstaller. The installed app keeps program files separate from papers and conversation data. Upgrades preserve your files, and uninstalling keeps personal data. During first installation, you can select a portable copy to copy its papers, settings, and conversations; the original folder remains intact.

Switching between folders keeps open tabs, and reloading restores their order. Fullscreen keeps the tab bar and Home button visible, and generation continues while you browse Home. **Fit width** fills the available reading area and adapts when sidebars or window size change.

A question from the Verre sidebar includes the current PDF page. For scans, choose an agent that supports images.

Updated appearance defaults include 17px reading text, 140% home zoom, 16% page transparency, 100% interface transparency, and 92% background brightness. All remain adjustable in **Settings → Appearance**. **Translation card material** offers independently saved Liquid glass and Frosted glass settings: Liquid starts at 35% transparency, 11.4px blur, and 99% edge refraction; Frosted starts at 71% transparency and 9.4px blur. See the [quick start](docs/quick-start.en.md#adjust-the-appearance) for the other defaults.

Verre shares conversation history between the sidebar and the full workspace. Earlier chats stay in the original data directory. Translation history is available in the reader.

This release also includes recent reading fixes: clearer input highlights and shadows, a 92%–100% background brightness range, up to three translations generating at once in submission order, correct selection boundaries in narrow-column papers, and readable pastel diagram backgrounds in dark mode. **Search paper in browser** opens the default browser with a Bing query from citation cards and reference lists.

## Your data

| Content | Installed app | Portable app |
| --- | --- | --- |
| Program | `%LOCALAPPDATA%\Programs\prt` | The folder containing `prt.exe` |
| Paper library | `prt\papers` inside your Windows Documents folder | `papers/` beside the EXE |
| Settings, notes, conversations, API keys, and window data | `%LOCALAPPDATA%\prt\data` | `data/` beside the EXE |

The installed app follows the Windows Documents folder, including redirected locations or OneDrive. Close prt before backing up both the library and data folders. Uninstalling preserves them. Migration copies into empty destinations and refuses to merge or overwrite existing data. Import requires ordinary local source and destination directories; links, junctions, and cloud placeholder paths stop the import with an explanation. Do not publish your data folder or attach it to an issue.

prt checks for updates at startup, at least a day apart, and shows a notice when a new version is available. Open **Settings → Updates** and choose **Update and restart** to download and verify the update, save window state, and restart with the new version. Installed and portable copies both keep papers, conversations, and settings. If the network request fails, keep using the current version and retry later.

**Upgrading an older release for the first time:** run the new **prt-setup.exe** over the existing installation; **you do not need to uninstall**. Future updates are available inside the app. For an older portable copy, close prt and replace **prt.exe** in its original folder, keeping `papers/` and `data/`. Manual upgrades remain available. Releases include a source archive and `SHA256SUMS.txt`.

The local service listens on `127.0.0.1`. Codex sends relevant text, images and conversation context to its selected model provider; direct-model features use the provider configured in prt. Scoped MCP access limits prt tools but does not remove permissions an external Codex client already has. Verify important claims against the original paper.

## Help and feedback

- **Help:** [Quick start](docs/quick-start.en.md) · [Documentation](docs/README.md)
- **Feedback:** [Report an issue or suggest a feature](https://github.com/975952/prt/issues/new/choose) · [Security policy](SECURITY.md)
- **Contribute:** [Contribution guide](CONTRIBUTING.md) · [Build from source](docs/开发指南.md)

Detailed contributor guides are currently in Chinese.

## License

Project code is licensed under [MIT](LICENSE). Third-party components and papers retain their own licenses; the paper shown in screenshots is not covered by this project's MIT license. See [third-party notices](docs/第三方组件.md).
