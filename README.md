# TurboAI

TurboAI is a modular AI programming assistant extension for TurboWarp, written in readable ES modules and bundled into a single standalone unsandboxed extension file (`build/turboai.js`).

## Project Structure

```text
TurboAI/
├── src/
│   ├── index.js               # TurboWarp extension entry point & block registration
│   ├── core/
│   │   ├── assistant.js       # Centralized instructions, mode prompts & chat engine
│   │   ├── events.js          # Decoupled event bus
│   │   ├── settings.js        # Validated settings & isolated per-provider key store
│   │   ├── storage.js         # Safe localStorage wrapper with unencrypted disclosure
│   │   └── utils.js           # Clipboard, URL sanitization & markdown AST parser
│   ├── providers/
│   │   ├── provider.js        # Base AIProvider interface, errors & ProviderRegistry
│   │   ├── openai.js          # OpenAI API adapter
│   │   ├── openrouter.js      # OpenRouter API adapter
│   │   └── gemini.js          # Google Gemini API adapter
│   ├── ui/
│   │   ├── components.js      # Lightweight DOM helpers, SVG icons, markdown renderer & CSS
│   │   ├── chat.js            # Conversational chat view with live streaming
│   │   ├── settings.js        # General & Miscellaneous settings UI
│   │   ├── window.js          # Draggable, resizable & viewport-clamped window controller
│   │   └── interface.js       # Shadow DOM host & floating drawer shell
│   └── features/
│       ├── project.js         # Read-only Scratch VM inspector & mutation safety guard
│       ├── scratch-knowledge.js # Scratch 3.0 programming knowledge & runtime block discovery
│       ├── scratchblocks.js   # Visual Scratchblocks SVG rendering, caching & fallback
│       ├── workspace.js       # Blockly + VM workspace inspection, creation, editing & deletion
│       ├── script-planner.js  # Dependency-aware script construction planning & execution
│       ├── script-verifier.js # Workspace-grounded structural verification against live blocks
│       ├── script-repair.js   # Controlled, non-duplicating surgical script repair
│       ├── tools.js           # Validated AI workspace tool registry
│       └── mcp.js             # Future MCP integration scaffold
├── build/                     # Generated standalone bundles
├── tools/
│   ├── packer.js              # esbuild production/dev bundler & cleaner
│   └── verify.js              # Automated bundle & module verification script
├── package.json
└── README.md
```

## Build & Verification Commands

> Note on Windows PowerShell: if `npm.ps1` is blocked by execution policy, run `npm.cmd` instead of `npm`.

```bash
npm install
npm run build       # Minified production bundle -> build/turboai.js
npm run build:dev   # Readable development bundle + sourcemap -> build/turboai.dev.js
npm run clean       # Remove generated files from build/
npm test            # Verify built bundles, simulated TurboWarp load, and core/provider modules
```

## Loading in TurboWarp

1. Run `npm run build` to generate `build/turboai.js`.
2. Open TurboWarp Desktop or TurboWarp Web.
3. Open **Add Extension** → **Custom Extension**.
4. Select **Text** or **File**, load `build/turboai.js`, and enable **Run without sandbox** (TurboAI requires unsandboxed mode for Shadow DOM UI injection and direct AI provider API requests).
5. Click the floating **TurboAI** button in the bottom-right corner and open **Settings** to choose a provider, enter an API key, and click **Refresh** to load live models from that provider.

## Supported Providers & Model Discovery

- **OpenAI** (`api.openai.com`)
- **OpenRouter** (`openrouter.ai`)
- **Google Gemini** (`generativelanguage.googleapis.com`)

Models are discovered dynamically from each provider's live catalog (no hardcoded fake model lists), prioritizing stable generally available models in the **Recommended (Stable)** group.

## Settings & Security Notes

- **API Key Isolation**: Keys are stored strictly per provider. Switching providers never reuses another provider's key.
- **Session-only vs. Remembered Keys**: By default, **Remember API key** is OFF and your key stays in memory for the current session only. Enabling **Remember API key** saves the key in browser `localStorage` **unencrypted** (clearly warned in the UI; avoid enabling on shared devices).
- **Teacher Mode** (*Settings → Miscellaneous*, default **OFF**): Instructs TurboAI to teach *what*, *where*, and *why* to change with step-by-step block examples while strictly prohibiting direct project edits.
- **Allow Swearing** (*Settings → Miscellaneous*, default **ON**): Controls whether TurboAI may use natural, context-appropriate casual profanity (without ever insulting or harassing the user) via its system instructions.

## Chat Experience & Window Controls

- **Live Streaming**: OpenAI, OpenRouter, and Google Gemini responses stream incrementally via Server-Sent Events (SSE) with coalesced Markdown updates and `AbortController` cancellation (**Stop** preserves already received text).
- **TurboWarp Dark Theme & Movable Window**: The Shadow DOM drawer matches TurboWarp's dark theme, can be dragged by its header bar, resized from its edges/bottom corners, stays clamped within the viewport, and persists its last size/position.
- **Scratch Workspace Interaction**: TurboAI can inspect existing scripts, discover registered Scratch/TurboWarp block schemas, build nested scripts from dependency-aware construction plans (`build_script`), verify actual workspace hierarchy (`verify_script`), perform controlled non-duplicating repair (`repair_script`), and ground responses strictly in live workspace state. **Teacher Mode** strictly blocks all workspace mutations and repair at every layer.
- **Visual Scratchblocks Rendering**: Fenced `scratchblocks` / `scratch` examples in chat responses render into crisp Scratch 3.0 SVG block cards inside Shadow DOM with a bounded LRU SVG cache, deferred closed-fence rendering during streaming, input-size guards, safe text fallback, Source/Blocks toggle, responsive resize scaling, and a clear **Visual Example** badge distinguishing illustrative examples from live workspace verification.

## Privacy & Generic Defaults

As a permanent project requirement for public distribution, TurboAI source files, system prompts, knowledge guides, default settings, build banners, metadata, and generated bundles must remain free of developer-specific personal information, biographical details, private conversation references, or local environment identifiers.

## Third-Party Licenses

- **scratchblocks** (https://github.com/scratchblocks/scratchblocks) — Copyright © 2013–2021 Tim Radvan, licensed under the MIT License.

## Future Architecture

`src/features/project.js` and `src/features/mcp.js` isolate VM inspection and future MCP tool hooks away from the chat and provider layers. Future project-modifying actions will require explicit user authorization and will remain strictly blocked whenever **Teacher Mode** is enabled.
