# Temivo

Temivo is an app for AI-assisted exploration and learning through linked mind maps. Nodes can
lead to separate linked maps, which stay independent and can be detached. The repository is a
monorepo with a platform-independent shared core; the desktop app is the first client and the
initial release, and other clients can reuse the core later.

> The desktop includes a local map library, flat collections, a node editor and independent linked
> worlds over a shared domain model and versioned SQLite persistence. Provider settings and AI
> proposal UI use typed main-process bridges, with no renderer networking or fixture AI.
> Actual application and live-provider acceptance remain pending the user's permission.

## Requirements

- Node.js 22.12 or newer (see `.nvmrc`)
- pnpm (the version is pinned in `package.json` → `packageManager`; run `corepack enable` or
  install it as described at <https://pnpm.io/installation>)

## Installation

```sh
pnpm install
```

Electron downloads its binary the first time it runs. To fetch it up front, run
`pnpm --filter @temivo/desktop exec install-electron`.

## Development

| Command          | Description                                                   |
| ---------------- | ------------------------------------------------------------- |
| `pnpm dev`       | Start the desktop app with hot reload.                        |
| `pnpm build`     | Build all packages (desktop output: `apps/desktop/out`).    |
| `pnpm typecheck` | Run strict TypeScript checks for all packages.                |
| `pnpm lint`      | Lint the repository with ESLint.                              |
| `pnpm test`      | Run tooling, unit/integration and isolated browser component tests. |
| `pnpm env:check` | Check required configuration without printing values.        |

To run the production build locally: `pnpm build && pnpm --filter @temivo/desktop start`.

## Unsigned current-host macOS distribution (Stage 5)

On **native Apple Silicon or Intel macOS**, with compatible Node and the pinned pnpm version:

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:components
pnpm test:coverage
pnpm storybook:build
# Commit the reviewed source before packaging: the command requires a clean checkout.
pnpm package:macos
# Substitute the generated directory printed by the packaging command:
pnpm package:macos:audit apps/desktop/dist/macos/<version>-<arch>-<source-sha-prefix>-<run-id>
```

Packaging does **not** launch Electron or Temivo. It requires macOS's `uname`, `sysctl`, `tar`, `lipo`, `file`,
`plutil`, `hdiutil`, `ditto` and `unzip`; missing tools/dependencies/build outputs, non-macOS hosts,
unsupported architectures and Rosetta Node/host mismatches fail explicitly. Public Electron and
builder tools can be downloaded on the first build. No cloud credentials, local `.env`, certificate,
provisioning profile, Xcode signing setup or Keychain access is needed. The Windows-only transitive
`electron-winstaller` install script is explicitly disabled, not approved.
The supplied Electron 45 bundle declares macOS **13.0** as its minimum in `Info.plist`; the audit
reports that value without claiming runtime acceptance on that version.
Architecture checks use explicit `hw.optional.arm64` and `sysctl.proc_translated` signals, not
`uname` alone: translated x64 Node is rejected even if translated `uname` also says `x86_64`.
Missing/invalid hardware signals fail closed. The translation key may be absent only with an
explicit Intel hardware signal; Apple Silicon requires the explicit native translation value.

The pinned **electron-builder 26.18.0** programmatic API and **@electron/asar 4.3.4** are used,
not the environment-loading builder CLI or the unreleased v27 schema. See the official
[electron-vite distribution guide](https://electron-vite.org/guide/distribution),
[stable v26 API](https://www.electron.build/v26/docs/api/) and
[stable v26 macOS options](https://www.electron.build/v26/docs/mac/). The installed schema is
checked by TypeScript and an isolated configuration test; the installed signing method is tested
to return on `identity: null` before certificate/Keychain discovery.
The builder API creates only the DMG. Its installed macOS ZIP target unconditionally creates an
updater blockmap, so the ZIP is instead made with macOS `ditto`, without resource-fork/extended-
attribute sidecars. No updater/blockmap target is invoked.

Each run rebuilds main, preload and renderer in sequence into its own new `work/app/out`,
using the committed production electron-vite config. Build inputs and packaging/audit scripts are
extracted from the exact Git commit into `work/source`, with a bounded source allowlist, input
hashes and read-only source files. Local/untracked configuration and tests are not captured.
Installed dependencies remain the pinned public tooling; the core package is explicitly resolved
to the captured core source, never the live workspace symlink. Compilation and its config/worker
therefore do not read concurrently edited application source. HEAD and clean-checkout state are
checked before/after capture, compilation, packager/ZIP stages and before successful audit evidence;
changes fail explicitly. Captured source hashes are rechecked too. It does not package old `apps/desktop/out` or collide
with that development build. Vite environment loading/exposure is disabled for all production
targets (including a post-preset guard for electron-vite 5's renderer). The build/packager child
receives a constructed environment and generated HOME/cache/temp directories, not inherited
credentials, Electron mirror URLs, `NODE_OPTIONS` or signing settings. The builder project is a
new minimal staging package, so repository/local builder config discovery cannot read user files.
The config explicitly disables signing, notarization, hardened signing runtime, DMG signing,
publish/update metadata and dependency rebuilds. Electron's renderer sandbox, context isolation,
CSP, navigation, permission and typed IPC policies remain unchanged.

Outputs are preserved locally in the printed ignored directory:

| File | Meaning |
| --- | --- |
| `Temivo-0.0.0-<arch>-unsigned.dmg` | Compressed drag-install disk image with `Temivo.app` and an `/Applications` link. |
| `Temivo-0.0.0-<arch>-unsigned.zip` | ZIP containing the same complete app bundle, preserving executable permissions and internal symlinks. |
| `mac-arm64/Temivo.app` or `mac/Temivo.app` | Unpacked Apple Silicon or Intel bundle for independent read-only inspection. |
| `build-manifest.json` | Exact source SHA and captured source hashes, numeric app version, host architecture, installed tooling versions and fresh compiled-file hashes. |
| `audit.json` | Actual DMG/ZIP sizes **in bytes**, SHA-256 checksums, bundle/ASAR inventory hashes, native architecture and audit results. |
| `builder-debug.yml` | Builder's generated file-pattern diagnostic, outside the distributables; not a loaded signing/configuration file. |
| `work/` | Captured committed source/archive/manifest, generated compiled staging app and public download caches; not included in either artifact. |

The CLI prints actual paths, sizes, hashes, version and architecture rather than a fixed size estimate.
To check a downloaded/copied artifact separately, compare `shasum -a 256 <artifact>` with
`audit.json`. The workflow is reproducible from the committed source and pinned lockfile; it does
**not** claim byte-for-byte reproducibility of compressed archives with filesystem timestamps.
`0.0.0` is an initial development version, **not a stamped/certified release**.

Only compiled main/preload JavaScript, renderer HTML/hashed JS/CSS and minimal safe package
metadata go into ASAR. The shared core and React are bundled, not shipped as workspace source
or development `node_modules`. The archive audit compares every ASAR file with the fresh build
and rejects unexpected files, symlinks/unpacked content, source maps, source/tests/stories,
map/draft databases, provider configuration, environment/credential files and signing manifests.
The native bundle retains Electron/Chromium and bundled React/React DOM licenses. There is no
custom Temivo icon yet; the supplied Electron icon is retained honestly.

The audit inspects `Info.plist`, executable permissions, main/framework architecture and the full
native bundle without executing it. Native framework paths must come from the public Electron
archive in this run's generated cache; the main executable, Electron framework and supplied
Electron/Chromium licenses are checked byte-for-byte against it. ZIP central/local entries, types, sizes, permissions and symlink
targets are checked **before extraction**, followed by a complete bundle comparison. DMG
verification and a temporary **read-only, no-browse/no-auto-open** mount check the drag-install
link and compare the mounted bundle. Temporary inspection directories are cleaned after detach;
packaged artifacts and build evidence stay available. Failure never becomes a skipped/successful
package. These are tooling/archive checks, not runtime acceptance.
File/directory permission bits are retained and compared exactly, not collapsed to "any execute
bit". The main executable and Electron framework require owner-execute permission; changes such
as `0755` to `0655` are rejected in the native tree, ZIP and mounted/extracted comparisons.

The package identity is `io.github.futuleo.temivo`, product/application name **Temivo**. Electron's
default packaged `userData` directory is therefore `~/Library/Application Support/Temivo`,
separate from the development package name `@temivo/desktop` and its default
`~/Library/Application Support/@temivo/desktop`. Packaging/audit never accesses, resets or
migrates either directory. Later user-authorized launches use the existing storage and lazy
platform-protected provider settings; changing the product identity later requires explicit review.

**Unsigned limitations:** the outer app/DMG is neither Developer-ID signed nor notarized;
Electron's supplied nested binary signatures are not a Temivo release signature or certification.
Gatekeeper may block a quarantined download. Only after independently trusting the artifact,
the user can drag the app from the mounted image into Applications (or extract the ZIP) and use
macOS's explicit **Open Anyway** approval if offered. No instructions here disable Gatekeeper,
strip quarantine recursively, relax the sandbox or bypass organizational policy. Installation,
launch/display behavior, actual provider calls, safeStorage/Keychain, userData durability and
signing/notarization have **not** been certified. This command builds only the current host
architecture; no universal, other-architecture, Linux, Windows, App Store, update server,
auto-update, upload, publish or release workflow is provided.

## Linux notes

- On a headless machine, run Electron with a virtual display: `xvfb-run -a pnpm dev`.
- If Electron aborts with “The SUID sandbox helper binary was found, but is not configured
  correctly”, give the helper the permissions Chromium expects:

  ```sh
  sudo chown root:root node_modules/.pnpm/electron@*/node_modules/electron/dist/chrome-sandbox
  sudo chmod 4755 node_modules/.pnpm/electron@*/node_modules/electron/dist/chrome-sandbox
  ```

## Isolated component tests and coverage

After installing workspace dependencies, install the test browser:

```sh
pnpm --filter @temivo/desktop test:browser:install
# On Linux, install Chromium's system dependencies as well:
pnpm --filter @temivo/desktop exec playwright install --with-deps chromium
```

`pnpm test` now requires Chromium. Missing browser executables or system dependencies fail the run;
they are not success-shaped skips. The existing Copilot setup workflow does not install this test
browser, so run the command above in a fresh cloud/development environment too.

| Command | Scope |
| --- | --- |
| `pnpm test:unit` | Tooling plus existing Node unit, injected-controller, SQLite/IPC integration and SSR tests. |
| `pnpm test:components` | Storybook play tests and trusted Chromium input tests against mounted application components. |
| `pnpm test:coverage` | Combined unit/component V8 coverage with global and critical-source regression gates. |
| `pnpm storybook:build` | Telemetry-disabled static catalog in `apps/desktop/storybook-static`. |

The desktop uses separate Vitest `unit`, `storybook` and `browser-input` projects. The
[official Storybook Vitest addon](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon)
runs portable play tests in headless Chromium without a running Storybook instance. Browser runs
use nonpersistent contexts and temporary loopback test listeners, which close when the bounded run
finishes. The static catalog is browsable through a local HTTP server; it is a component fixture
catalog, not the Electron application or a production preview.

Stories live in `apps/desktop/stories`, outside the renderer's FSD layers, and import actual
components, controllers, core operations and production styles. They cover stale recovery
comparison/apply/reset/discard, failed checkpoint retention and late acknowledgments; mounted
node drafts across hiding, selection and navigation; canvas card/collapse/link callbacks; proposal
selection and staleness; and library, collection, structure and provider-form dialogs. Trusted
browser tests additionally check native Escape/focus restoration, actual descendant bounds after
Tab focus, non-scrollable clipping, pointer capture/pan cancellation and wheel/camera behavior.
These are outcome assertions, not snapshot or test-count substitutes.

All browser fixtures use explicit typed fake Electron ports and in-memory CAS state. During tests,
default bridge operations, renderer fetch/XHR and off-origin browser requests are denied and fail cleanup
even if a caller catches the rejection. Test/Storybook Vite configurations do not load `.env`
files or expose environment variables. Tooling telemetry is disabled; there is no Chromatic,
cloud screenshot upload, live provider request or real Keychain/safeStorage/userData access.
Fixture provider endpoints and credential text are synthetic and never sent anywhere.
Injected fake methods resolve the active violation scope when called, including denials caught
by bridge adapters/controllers. Cleanup retires its own scope once; reused APIs do not retain
a previous collector, and repeating a closed guard's cleanup cannot replace a newer guard.
Out-of-order retirement keeps the active top guard installed and rebases the next scope's saved
globals. Later cleanup restores the remaining outer guard or original globals, never a retired
guard's wrappers.

Two red-before regressions found by these tests are fixed: retrying a failed settings load now
keeps a draft typed before retry, and native dialogs focus their intended Cancel/name control
after opening and restore a still-connected opener after dismissal.

### Measured source coverage

These snapshots use Vitest/V8 `5.0.5`: the component/recovery baseline is
`bef35d0b34e23d0d11ff3cfd066ef9b3a8b7bc0f`, and safe session history starts from
`85f73af63cafd80bd5a6b40719a615cb6f0dd245`. Faster spatial editing starts from reviewed
`c795ec84e96bab4759e64f8c736d3768815db35e`. They include every production `src` TypeScript/TSX file,
not just imported files; only tests and declarations are excluded. Coverage JSON/HTML reports
are generated in each package's ignored `coverage/` directory. Fully covered files can be omitted
by the console reporter but remain in `coverage-summary.json`.

| Scope | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- |
| Core baseline | 95.03% (612/644) | 89.97% (404/449) | 99.31% (146/147) | 98.91% (547/553) |
| Core after component/recovery stage | 96.58% (622/644) | 92.20% (414/449) | 99.31% (146/147) | 99.45% (550/553) |
| Core with safe history | 97.58% (849/870) | 93.98% (531/565) | 100% (217/217) | 99.72% (728/730) |
| Desktop baseline | 84.84% (1881/2217) | 81.07% (1414/1744) | 71.72% (449/626) | 89.35% (1620/1813) |
| Desktop after component/recovery stage | 95.51% (2196/2299) | 91.02% (1603/1761) | 97.05% (626/645) | 97.49% (1792/1838) |
| Desktop with safe history | 95.80% (2307/2408) | 91.81% (1728/1882) | 97.31% (653/671) | 97.65% (1877/1922) |
| Desktop with faster spatial editing | 96.30% (2551/2649) | 92.66% (1933/2086) | 97.68% (718/735) | 98.00% (2060/2102) |

Counts are covered/total. Combined Node/browser V8 remapping changes desktop instrumentation
totals, so raw count deltas are not a like-for-like measure. The passing suite contains 118 core
and 707 desktop tests, including 36 Storybook plays and 41 trusted browser tests (77 component
interactions). The 13 tooling tests bring `pnpm test` to 838 passing tests.

Global floors are core **95/92/99/99** and desktop **95/90/96/97**
(statements/branches/functions/lines). Focused gates in the desktop Vitest config prevent unrelated
high-coverage modules masking recovery, workspace, editor, proposal or viewport regressions.
Renderer recovery measures **98.64/93.26/100/100**, viewport **100/100/100/100**, and canvas
interaction/settings controller **100/100/100/100**. Floors retain modest measured headroom for
defensive branches rather than blanket-ignoring critical source or asserting artificial 100%.
Core history measures **100/97.41/100/100** with a **100/97/100/100** per-file floor.
The app shortcut adapter measures and requires **100/100/100/100**. Workspace history runs through
the existing guarded controller, whose unchanged floor is **92/86/99/95** and measured coverage
is **95.22/90.61/100/97.43**. SQLite-backed workspace history integration tests use isolated
in-memory library and recovery stores; their mixed Node/React types are checked in the existing
test-only Storybook configuration, without adding Node types to the renderer configuration.

New session presentation/shortcut and card-drag helpers, plus the shared-draft inline editor,
each measure and require **100/100/100/100**. Tests cover finite bounds, ID cleanup, shifted edge
endpoints and fit (including overlapping cards), modifier/native shortcut routing, 4px threshold,
final coordinates, cancel/lost capture/unmount/resize rollback, and keyboard movement/reset.
Actual Workspace/Storybook plays cover whole-draft Apply, Undo/Redo, stale comparisons, typing
behind late acknowledgments, failed save/recovery and quick additions with independent worlds.
Trusted browser tests also check native textarea undo/text selection, remembered camera
navigation, stationary overlays, and real focused controls at narrow/high-zoom geometry.
NodeCanvas measures **98.27/93.70/98.38/99.13** with its unchanged **95/85/95/96** floor.

There remain **21 statements, 34 branch outcomes, 0 functions and 2 lines** uncovered in core,
and **98 statements, 153 branch outcomes, 17 functions and 42 lines** in desktop. Core gaps
include defensive generation/library validation paths; desktop gaps include workspace guards,
UI fallback branches, some main-process error/lifecycle paths and the deliberately unlaunched
`renderer/src/main.tsx` entry. Exact locations are retained in the JSON/HTML reports, including
the unexecuted entry point; none are removed to inflate coverage.

Fixture browser tests complement the existing unit and temporary-database integration tests.
They do **not** certify actual Electron startup/display behavior, OS-protected credentials,
real userData durability, real provider/protocol acceptance, packaging or synchronization.
Actual application and live-provider acceptance still require the user's separate permission.

## Portable library files (Stage 4)

**Save library backup as…** writes an acknowledged saved library, not an unacknowledged local
snapshot. Save/retry applied changes first. Unapplied node drafts (including recovery checkpoints),
provider configuration, keys/ciphertext, generation jobs and approval receipts are never included.
The file is plaintext saved map content; handle it accordingly. Export does not save or alter maps.

The portable JSON envelope is exactly `{ "format": "temivo-library", "version": 1, "library": ... }`.
Its library preserves saved map titles, every node's full text, descriptions and generation
contexts, provenance and baselines, document/node revisions, generation sequences, tombstones,
independent links (including cycles), flat collections and many-to-many memberships. Active
generation tokens are explicitly set to `null`; neither opening nor importing a backup resumes
work. Storage CAS revisions are device-local and are not part of the portable format.

**Import library copies…** opens a native JSON picker, previews counts and warnings, and requires
**Confirm import copies** before any domain write. Import is additive, never replacement: maps,
nodes, collections, tombstones and missing historical AI references receive injected fresh
identities; parents, links, memberships, anchors and baseline parents are remapped consistently.
Imported AI nodes are user-protected, with node/document revisions and generation sequences
advanced. Existing content, navigation, unapplied/stale/orphan drafts and recovery stay intact.
Selection, draft/library edits and local/remote snapshot changes invalidate review. Confirmation
rechecks the saved snapshot, then uses ordinary CAS saving; a later CAS race never overwrites
another window. Ordinary failed writes retain copies/history locally for an explicit same-CAS retry;
version conflicts retain content and follow the existing explicit reconciliation/history-reset policy.
Session Undo removes the copies. Redo restores fresh map, node **and collection** identities.

In a world, **Export map SVG… / PNG… / Markdown…** includes full saved fields and hierarchy/link
references, not clipped card snippets. Images use a deterministic automatic curved-edge layout,
including saved folded descendants; session camera, offsets and folds are not portable domain
data. Markdown also includes provenance/baselines and contexts. Text is escaped, SVG is generated
without scripts, external resources, images, fonts or executable markup, and PNG is rasterized
locally using the existing renderer CSP. Main independently validates actual PNG signature,
dimensions, chunks/CRC, decoded size and filters before saving.

Bounds fail explicitly without partial imports or truncated "full map" success: JSON/text file IO
is at most 8,000,000 bytes, portable input at most 8,000,000 characters / 16 nesting levels /
1,000,000 values, 200,000 characters per string, 1,000 maps, 20,000 total nodes and 2,000 collections.
Fresh identity allocation is capped at 100,000 observed/reserved/source/new IDs. Map formats are
limited to 512 nodes and 1,000,000 output characters; images additionally allow at most 8,192 pixels
per side and 16,000,000 pixels total. Legal domain maps can exceed these export limits or contain
non-XML text; export reports failure rather than crashing or dropping saved content. Duplicate
JSON keys, extra fields, unsupported versions and malformed data are rejected.

Filesystem/native dialogs live in main behind two fixed typed IPC channels. Live own-window/main
frame authorization precedes parsing/dialog/file access and is rechecked after dialogs. Renderer
requests contain data/format, never raw filesystem paths. Native cancellation is distinct from
success, failures are sanitized, and same-directory temporary writes are flushed then atomically
renamed where supported. Tests use fresh temporary files, in-memory SQLite, mocked native dialogs
and isolated guarded Chromium/Storybook file-selection fixtures, including real PNG validation.
They do not launch Electron, touch real user files/settings/credentials, or certify OS-dialog
acceptance or platform filesystem durability.

## Architecture

```
apps/
  desktop/        Electron + React + TypeScript + Vite (electron-vite)
    src/main/       Electron main process
    src/preload/    Secure bridge exposing a small typed API as window.temivo
    src/shared/     Types shared by preload and renderer
    src/renderer/   React UI
packages/
  core/           @temivo/core — shared, platform-independent domain logic
```

### Shared core

`@temivo/core` holds the domain logic that every client shares: the mind map data model and map
operations. It is plain TypeScript with no dependency on Electron, React, browser or Node.js APIs,
storage, or the operating system, so the desktop app and a future mobile app can both use it.
Platform-specific concerns (persistence, AI requests, file access, UI) live in each app and are
passed into core through parameters or interfaces. The boundary is enforced by core's
`tsconfig.json` (ES libraries only) and by ESLint import restrictions.

The core package exports its TypeScript sources and is bundled by each consuming app.

#### Mind map model

Core exports the map/node/link types, validation helpers (`assertMindMap`, `assertMapLink`,
`assertMapId`, `InvalidMindMapError`), and the async `MindMapRepository` port. The port only
describes persistence; core contains no storage implementation. The desktop supplies a SQLite adapter
and renderer editor. Node IDs are scoped to a map and nodes have a nullable parent ID. Empty maps and
unfinished text are allowed, while duplicate IDs, missing parents, and parent cycles are rejected.
A link targets a separate map; maps stay independent of their links.

#### Editor domain (phase 1)

The richer product state is **`MapDocument` inside `MapLibrary`**, not an extension of the
persisted `MindMap` DTO. A document wraps the basic map plus per-node descriptions, generation
context, provenance/baselines, revisions and retired node identities. A library contains independent
documents, links, flat collections and retired map identities. `assertMapDocument` and
`assertMapLibrary` validate complete snapshots. All public APIs are exported from `@temivo/core`.

The desktop persists the **complete library** with a separate optimistic storage revision (see
Local persistence below). `createMapDocument(legacyMap)` explicitly imports a basic map as
user-authored content. The legacy `MindMapRepository` DTO remains unchanged; it is not a rich-state
write port. Do not save `document.map`: its sibling metadata, collections and generation state
cannot be represented by that DTO.

Operations return immutable snapshots and never mutate their inputs; callers must retain the
returned library and treat readonly values as immutable (core does not deep-freeze them at runtime).
IDs are supplied by the caller, with node IDs scoped per map. Deleted map/node IDs are retired
within that library/document so delayed work cannot resurrect another object under the same ID.
Invalid inputs, missing references and invalid hierarchies throw `InvalidMindMapError`.

| Surface | Contract |
| --- | --- |
| Creation/editing | `createMapDocument`, `createTopicMap`, `createMapLibrary`, `addMap`, `renameMap`, `addNode`, `editNode`, `reparentNode`, `removeNode`, `removeMap`. Empty maps/text and forests remain valid. `removeNode` is an explicit **subtree** deletion. |
| Node fields | `description` plus `context: { instructions, detail, depth }`; defaults are empty instructions/description, `brief` detail and depth `1`. `editNode` replaces supplied fields/context and records user edits even if the value is unchanged or later reverted. |
| Collections | `createCollection`, `renameCollection`, `removeCollection`, `addCollectionMember`, `removeCollectionMember`. A map may appear in multiple collections; removing membership/collection never deletes a map. Duplicate membership is idempotent. |
| Links | `linkMaps` replaces only that source node's outgoing link; `unlinkMap` detaches it. Source deletion never deletes targets. Target deletion cleans incoming links and collection references, not source maps. Link changes record edits on anchors and invalidate in-flight generation in the source map. |
| Navigation | `startNavigation`, `followMapLink`, `navigateBack`, `navigateToBreadcrumb` retain the actual traversal path, including cycles. Depth is the zero-based path index, not ownership. Historical breadcrumbs survive unlink/source-node removal; `reconcileNavigation` explicitly truncates at a deleted map, returning `null` if the starting map was deleted. |
| Overview | `projectLinkedWorlds(library, rootMapId, expandedMapIds)` emits depth-first flat rows with parent-row references. Expansion is by map ID. Cycles/shared targets are terminal reference rows; each map expands at most once. All maps remain independent library entries. |

#### Generation contract (no provider execution)

`beginGeneration(library, mapId, anchorNodeId, mode)` returns an updated library and a request
containing the selected topic, editable context, in-scope saved node snapshots, a sequence and
snapshot guard. Retain the new library **before** dispatching work outside core. Only the latest
request for a map can apply. Any intervening map edit (including context, hierarchy or source links)
invalidates it; unrelated map edits and collection organization do not.

Generation depth is a positive safe integer **relative to the selected node**: `1` means immediate
children, `2` adds one more node level. It is unrelated to navigation between independent worlds.
Reducing depth only changes the requested scope: it never removes saved descendants, even pristine
AI content. Existing deeper nodes remain available on expansion. Visual collapse state belongs to
the renderer. No arbitrary product depth cap or layout rules are imposed by core.

The default `refresh` mode accepts explicit node-ID patches:
`{ kind: 'upsert', nodeId, parentId, text, description }` or `{ kind: 'remove', nodeId }`.
An omitted node is **always retained**; a shorter response is never interpreted as a deletion diff.
Changes outside the selected scope/depth, duplicate/reused IDs, missing parents, cycles, and
removing/reparenting the anchor are rejected. Every existing upsert/remove target must already
belong to the anchor's **current** subtree and requested depth. Historical AI provenance does not
re-admit a relocated branch or its pristine descendants; those nodes must first be explicitly moved
back by the editor or addressed from their current location. In-scope user reparenting remains
protected by conflict proposals.

Use `expand` mode for lazy loading: the request includes existing saved children for reuse, and
patches may only add missing identities or repeat unchanged content. Changing/removing existing
content is rejected. Identity/semantic matching is the caller/provider adapter's responsibility;
core never guesses that two phrases identify the same node.

`planGeneration(library, request, changes)` separates `automaticNodeIds` from reasoned `conflicts`.
`applyGenerationPlan` revalidates/recomputes that classification, applies safe work immediately and
returns `{ library, pendingConflicts }`. Only unchanged AI nodes from the same anchor scope can be
automatically rewritten. User-authored/edited nodes, other generation scopes and linked anchors
remain proposals; equal-valued patches are no-ops and never clear user provenance. Moving/deleting
an AI ancestor with protected descendants also requires a proposal. Generation removal deletes
only the named node, promoting surviving children to the nearest surviving parent, never silently
deleting a subtree or an independent linked world. Removal patches cannot target deeper stored
content outside the current requested depth; explicit editor deletion remains a separate action.

`approveGenerationConflicts(library, pendingConflicts, selectedNodeIds)` applies an explicit batch,
rechecking the current hierarchy, depth and snapshot. Dependent changes may need approval together.
The receipt is single-use: accepting a subset invalidates the remainder, so discard it or regenerate
against the new snapshot. Discarding a receipt is rejection; there is no required confirmation step
for safe automatic work. Approved user content stays user-protected for future generations.
`StaleGenerationError` (an `InvalidMindMapError`) rejects old results, out-of-order work, replays or
stale approvals rather than rebasing over intervening edits. Guards include exact canonical content
as well as revisions, distinguishing divergent immutable snapshots with equal counters; they are
optimistic concurrency data, not security credentials.

### Desktop renderer

The React renderer uses Feature-Sliced Design only for the UI, with downward imports and public
slice indexes: `app` (bridge adapters, orchestration, session state), `pages` (library, world,
settings), `widgets` (navigation and linked-world overview), `features` (node editing, world links,
proposal review, provider form), `entities/map` (map presentation and node form drafts), and
`shared/ui` (accessible controls/dialogs). Core remains the only domain model; renderer slices
import its public package API instead of duplicating map/editor logic. An isolated architecture
test checks layer direction and slice boundaries.

All Maps includes every independent world. Collections are flat and many-to-many; their removal
never deletes a map. Worlds open on a spatial mind-map canvas: central topics, balanced left/right
branches, curved connections and selectable HTML cards, rather than an indented list. Forests and
collapsed saved branches use the same automatic arrangement. Long card text is clipped visually;
select a node and open **Node details** to read and edit the complete fields. Details and navigation
can be hidden to give the board more room; hiding details keeps the editor and its draft mounted.

Drag empty board space with a mouse or pen to pan. Scroll/trackpad deltas pan; Ctrl/Cmd + scroll
zooms around the pointer. Focus the board for arrow-key panning, +/- zoom, F (or 0/Home) to fit,
and Esc to cancel a pan. **Tab** on the focused board adds a child to the selection; **Enter** adds
a sibling (a selected root gets another root). **Shift+Tab** leaves the board. The contextual
**+ Child / + Sibling** buttons offer the same actions without shortcuts. Additions use fresh
identities, expand collapsed ancestors, select the new thought and open its draft for typing.
These are ordinary core mutations, CAS saves and single session history actions. Native input,
textarea and toolbar navigation/modifier shortcuts are not intercepted.

Floating controls show the current zoom, fit all visible content or bring
the selection into view. Tab-focusing a node control reveals that button, reducing zoom only if
the button itself cannot fit. The board clips without native scrolling; only the scene moves,
keeping its overlay controls stationary. Resizing preserves the view's center, and layout changes
preserve the selected thought's screen position. Each map remembers its own camera across world,
library and settings navigation **for this workspace session only**. Restarting/reloading the
renderer resets presentation state; it is not durable layout storage.

Double-click a card's text or choose **Edit text** for accessible inline editing. This uses the
**same** workspace draft as Node details, not a separate text buffer. **Apply draft** applies
every field in that shared draft in one history action, including any description/context edits
made in the inspector. Untouched fields are preserved. Blur, hiding details, navigation,
**Cancel editing** and **Esc** do not apply or discard typing; reopen Edit text or Node details.
To discard edits, explicitly confirm **Reset draft…** in the inspector. Stale Apply opens the
same saved/draft comparison, and a changed comparison is rejected rather than approving newer
unreviewed content. Pending typing and late save/recovery acknowledgments retain their original
recovery semantics.

Drag the selected card's **Move** handle with a mouse or pen to reposition that card only.
Dragging starts after 4 screen pixels; text selection, editing, links, collapse and empty-board
panning are separate gestures. On the focused Move handle, arrows move by 16 canvas units,
**Home** resets that card, and **Esc** cancels a pointer gesture. Pointer cancellation, lost
capture and unmount roll back uncommitted drag previews. Connections and Fit map use the shifted
geometry, including overlapping cards. Offsets are bounded to 100,000 canvas units per axis.
Camera/card positions never reparent nodes, alter provenance, save a MapLibrary/CAS revision
or enter domain Undo/Redo. Positions are per-map/node, **session-only**, and reset on renderer
restart; deleted IDs are cleaned up and freshly restored identities start with automatic layout.
Touch pinch is not supported. The inspector remains mounted while hidden; draft badges,
proposal review and recovery/error notices stay outside the bounded board.

Use the inspector to edit a node's text, description,
AI instructions, detail and relative depth. **Apply changes** commits a form draft to the local
library and starts a whole-library CAS save. Structure changes save automatically. A visible
status distinguishes saving, unapplied drafts, retained unsaved changes and version conflicts.
Collapsing a branch or lowering depth never deletes saved descendants. Subtree/map deletion is
an explicit confirmed action, and linked worlds survive deleting or detaching their source.

Breadcrumbs and Back use core's actual visited-world path, not map ownership. Map cards can expand
linked worlds, with terminal cycle/shared-reference rows. Every world remains independently
available in All Maps regardless of how it was reached.

Node drafts are retained while navigating, during asynchronous generation/saves, and after
failures. Draft recovery is visible below the current page, including text from a deleted node.
Node drafts have a separate main-process `node-drafts.sqlite` checkpoint (format v1, independent
CAS revision, SQLite WAL transactions with `synchronous=FULL`). Only node identities, typed fields,
original fields and their comparison fingerprint are stored; no provider forms, keys, generation
jobs or proposal receipts. Backups are serialized/coalesced independently of library saves.
**Backed up** means the latest checkpoint was acknowledged durably; pending/failed updates can
still be lost in a crash. SQLite interruption leaves the previous or next complete transaction,
not a partial checkpoint. The format is validated and bounded to 8 MiB / 10,000 entries; corrupt,
unversioned nonempty and unsupported stores are never reset or treated as empty.

Startup merges recovery without replacing newer typing. Recovered fields never automatically
apply to saved maps; changed nodes require the existing explicit comparison/overwrite confirmation,
and missing identities remain available for manual copying. Applied drafts leave recovery only
after the library save succeeds; reset/discard checkpoint removals must also be acknowledged.
Outstanding applied-but-unsaved drafts remain protected local intent during multiwindow
reconciliation even after their recovery backup succeeds. Reload preserves the latest typed
fields, including a return to the saved baseline, rather than reconstructing older applied text.
Formerly dirty or pending-applied drafts whose source is deleted keep explicit orphan recovery
intent even when the latest fields equal their original baseline. Their fields, originals and
comparison fingerprint remain copyable and checkpointed through reload/restart until an explicit
discard is durably acknowledged. A local delete of an otherwise clean selected node does not
create a recovery entry.
Reload reconciles protected drafts by identity even when their nodes are currently absent locally.
If a source returns with changed content, the latest draft keeps its real original fields and
fingerprint, stays editable in recovery, and requires explicit comparison/apply or reset.
Equality with the old baseline is not treated as approval of the returned source. If the source
returns with the unchanged baseline already saved, no duplicate recovery entry is needed.
Late acknowledgments retire only retained removals covered by the submitted intent version.
Failures keep local editing available and offer **Retry draft backup**. Multiwindow checkpoint CAS
conflicts reload/merge disjoint edits and require explicit field comparison for overlapping edits
or removals; neither window silently overwrites the other's draft checkpoint.

The renderer registers a close guard until the latest recovery checkpoint is acknowledged, while
retaining independent library, provider-form and AI proposal guards. A close attempt requests a
flush and offers keeping the window open (default) or explicitly closing without saving; pending
work is not claimed crash-safe. Session history is not durable recovery of structural changes.
A failed library CAS never swaps in remote data or retries a
stale snapshot with a newer revision. Explicitly reloading retains local node fields as drafts, but requires confirming
the loss of unsaved structural changes, titles, links and collection changes.

### Safe session Undo/Redo

The reachable **Session history** toolbar exposes meaningful Undo/Redo action labels.
**Cmd/Ctrl+Z** undoes and **Cmd/Ctrl+Shift+Z** redoes outside text editors; native input,
textarea, contenteditable and dialog undo is never intercepted. History retains the last
**50 applied actions in this window**, including node fields, hierarchy/subtree changes,
map creation/rename/deletion, world-link attach/detach, flat collections/memberships and
automatic or explicitly approved AI content applications. A new content change invalidates redo.
Typing, generation initiation/cancellation, navigation, folding/camera movement, settings and
recovery reset/discard are not domain history actions. Restart loses both history stacks.

Undo/Redo materializes a fresh guarded inverse against the exact current library, then saves
with its current storage CAS revision. It never writes an old library snapshot, lowers document
or node revisions/generation sequences, drops retired identities, restores a generation job
or resurrects proposal receipts. Every inverse advances document/sequence freshness barriers;
touched AI content remains user-protected, including restored generated nodes, so a later AI
rewrite may require explicit proposal review. Generation and storage admission are serialized;
finish or cancel generation before using history, and late canceled responses remain ignored.

Restoring deleted maps or nodes allocates **new identities**. Parent relationships, incoming and
outgoing world links (including cycles), memberships, AI anchor/baseline references, retained
visited-world navigation/selection and subsequent history actions are remapped together.
Other linked worlds stay independent; undoing a link or a deletion never deletes its target.
Current navigation is not rewound after the user deliberately navigates elsewhere.
Node/link/collection ordering is retained during materialization.

Unapplied fields, originals and fingerprints are not history snapshots: dirty/stale drafts
survive Undo/Redo, typing during saves, failures and identity changes. Restoration keeps a live
remapped copy of retained draft intent **and its old copyable orphan entry** until explicit
discard; recovery removal still requires its versioned durable acknowledgment. Only an exact
library-save acknowledgment can retire corresponding applied recovery intent, never a newer
draft typed while the submitted inverse is saving.
Restored selected nodes without a draft open clean fields from the current materialized
document; explicitly discarded intent and recovery checkpoints are not resurrected.

A failed ordinary write keeps the inverse and corresponding history locally for explicit retry
at the same storage revision. A CAS conflict **clears session history but retains local content
and drafts**; explicit reload reconciles with saved data and also clears history. Neither path
silently retries an old snapshot at a newer revision. Recovery reset/discard itself cannot be
undone. History never contains provider settings/keys or supplies persistent structural recovery.

Settings offers OpenAI-compatible (including DeepSeek) and native Anthropic protocols. The user
enters an explicit API **base** URL, model ID and optional write-only key update. No model or
endpoint is invented. Metadata-only settings reads never populate a key field; successful writes
clear only the submitted key, preserving newer typing. Saving settings sends no provider request.
The key badge means stored ciphertext exists, not that it was unlocked or tested. Missing/failed
AI configuration does not block local editing.

The renderer owns `beginGeneration` -> CAS-save -> `ai.generate` -> core plan/application against
the latest local library -> CAS-save. Main returns changes, not a secretly persisted replacement
library. Fresh untouched AI content can update automatically; protected changes appear as explicit
before/after proposals with selectable approval. If an automatic response would affect a newly
typed node draft or structurally alter its ancestry, that response is rejected without changing
saved content; apply/reset the draft and regenerate to obtain protected proposals. Unchanged
saved expansion content is reused. Canceling ignores late responses, and stale generations or
approvals never rebase over newer work. Proposal receipts and provider forms are session-only;
node drafts use the independent recovery checkpoint described above.

Node verification uses injected callback/IPC fixtures, pure state tests, isolated SQLite stores
and React server rendering. Browser component acceptance uses the bounded, network-guarded
headless harness described above, not the actual desktop app. These checks do not start Electron,
a persistent/public dev server, real provider requests, OS credential storage or existing user
data. Actual desktop/runtime acceptance is not claimed.

### Local persistence

The Electron main process stores maps in `temivo.sqlite` under Electron's per-user `userData`
directory, not the checkout. It uses Node's built-in `node:sqlite` (also available in the pinned
Electron runtime), WAL journaling, and versioned, transactional migrations. Schema **v2** has one
authoritative `map_library` row: the complete validated `MapLibrary` JSON and a nonnegative safe
integer storage revision. It preserves document/node revisions, descriptions, generation context,
AI provenance/baselines, retired identities, active generation tokens, independent links and flat
many-to-many collections. It does not duplicate a second basic-map store.

On first open, a current v1 database is imported in one transaction. Every legacy map, node and
link is validated; node order and empty content are retained, and old nodes become user-authored
with default metadata via `createMapDocument`. Only then are the old tables removed and the
schema version advanced. Invalid persisted state, an unsupported/newer schema, or an unversioned
nonempty database fails explicitly; failures never reset or replace storage. Failed migrations
and writes roll back, including the version/revision. Startup errors are reported without opening
the renderer.

Renderer code uses only fixed channels through `window.temivo.maps`:

| Method | Contract |
| --- | --- |
| `loadLibrary()` | Returns `{ revision, library }`, validating the complete stored snapshot. |
| `saveLibrary(library, expectedRevision)` | Validates the complete library, atomically compares the expected **storage** revision and saves with the next revision. Returns the committed snapshot. Retired IDs cannot be discarded or reused, and deleted map/node identities must be retired. |
| `list()`, `get(id)`, `getLinks(sourceMapId)` | Legacy read-only projections of the same authoritative library, with the original DTOs. |
| `save`, `delete`, `link`, `unlink` | **Intentional write-API transition:** valid legacy writes fail with `LIBRARY_REQUIRED`, directing callers to the versioned library API. They never alter data or the revision, even for newly created maps. Their tokenless, basic DTOs cannot safely write rich state. |

Load a snapshot, apply immutable core operations to its library, then save with its storage
revision. Document/node revisions are domain guards, not storage CAS tokens. A stale save returns
`VERSION_CONFLICT`: reload and explicitly reconcile/reapply the intended operation; do not retry
the old whole-library snapshot with a newer revision. Persist `beginGeneration`'s updated library
before dispatching work, and use core's stale-generation/snapshot guards on completion.
Unlink/source deletion never deletes target maps; deleting a target cleans incoming references
and collection memberships through the core operations before saving.

Results are `{ ok: true, value }` or `{ ok: false, error: { code, message } }`; callers must handle
failures. Codes are `INVALID_INPUT`, `FORBIDDEN`, `VERSION_CONFLICT`, `LIBRARY_REQUIRED`, and
`STORAGE_ERROR`. Corrupt persisted structure is a storage error, not invalid renderer input.
Main authorizes an app-owned live window's main frame **before** repository access, validates
runtime input, and keeps raw database errors out of IPC responses. No database path, raw IPC,
Node.js objects, filesystem/SQL access or credentials are exposed.

Persistence/IPC verification uses isolated temporary SQLite fixtures and mocked Electron,
plus static checks and builds. Actual Electron/application, end-to-end, user-data migration and
live-provider verification are deferred pending the user's explicit permission; passing these
isolated checks is not runtime acceptance.

### Configuration and secrets

No application environment variables are required yet. `.env.example` is the public contract:
future required variables are declared as unique `NAME=` entries with empty placeholders.
Users supply their values through the process environment or a local, ignored `.env`.
`pnpm env:check` only reports declared names as `present` or `missing`, exits nonzero for missing
values or check failures, and never prints values. An inherited process value takes precedence.
The helper validates configuration; it does not load it into the app.

Agents must use the helper instead of reading real environment files. The pre-tool hook also
blocks direct secret-file paths, common shell secret reads, and obvious environment dumps.
It is a guardrail, not a sandbox: arbitrary shell code or unrecognized tools cannot be fully
secured by path and command matching. Only `.env.example` may be edited as a public template.
Keep AI credentials out of `VITE_*` and the maps database. Stored credentials/ciphertext are never
returned through renderer/preload read APIs; user-entered replacement keys pass through a
write-only settings action.

### Backend AI integration

Main-only modules in `apps/desktop/src/main/ai-*` provide bounded JSON transport and protected
settings storage, now wired to main startup and the typed preload bridge. The backend returns
validated generation **proposals**, never automatic SQLite writes. The renderer's generation and
settings slices use this bridge and own core plan/application plus versioned library saves.
Neither this backend nor its UI implies actual application or live-provider acceptance.

`window.temivo.ai` uses four fixed channels with the same live owned-window/main-frame trust
predicate as maps. Authorization precedes any repository, settings or provider access. Plain
DTOs and channels live in `src/shared/ai-api.ts` and are re-exported by `desktop-api.ts`; the
renderer never imports main modules.

| Method | Contract |
| --- | --- |
| `getSettings()` | `DesktopResult<{ config: AiProviderConfig \| null, hasKey: boolean }>`; reads metadata only, without unlocking. |
| `updateSettings({ config, keyAction })` | Returns the same summary. `keyAction` is explicitly `{ kind: 'keep' }`, `{ kind: 'remove' }`, or `{ kind: 'replace', key: string }`. A replacement is write-only. |
| `generate(request: GenerationRequest)` | Returns `DesktopResult<readonly GenerationChange[]>`; only validated proposals, no library, key, job object or approval RPC. |
| `cancelGeneration(mapId, sequence)` | Returns `DesktopResult<null>`; idempotently cancels only this window's matching request, including cancellation arriving before dispatch. |

Generation ownership and concurrency:

1. Renderer calls core `beginGeneration` on its current library, **CAS-saves the begun library**,
   then calls `ai.generate(request)`. The visible storage revision advances before the long request;
   normal user edits remain possible while waiting.
2. Main structurally validates bounded unknown input, loads authoritative storage, and calls core
   `planGeneration(current, request, [])`. Exact token, canonical snapshot, topic, context and
   existing-node checks must pass **before** key decryption or provider access.
3. The provider prompt contains only the validated topic, selected context/mode, anchor and
   in-scope existing nodes. It never includes `expectedSnapshot`, the full library, other worlds,
   retired identities, storage paths or credentials.
4. Provider JSON must be exactly `{ changes: [...] }`. Upserts use
   `{ kind: 'upsert', target, parent, text, description }`; removals use
   `{ kind: 'remove', target }`. References are explicitly `{ existing: 'stable-id' }` or
   `{ new: 'local-name' }`; `parent` can also be `null`. New local names match
   `[A-Za-z][A-Za-z0-9_-]{0,63}` and must each be declared by exactly one upsert. Forward references
   are supported. Main assigns fresh platform UUIDs; model-local names never become node IDs.
   Existing targets must belong to this anchor/depth snapshot. Invalid refs, collisions, cycles,
   invalid hierarchy/depth and unsupported shapes fail explicitly. Omission **never removes**
   saved content; an explicit empty `changes` is valid, malformed data is not empty success.
5. After the response, main reloads the latest library and uses core validation again. Concurrent
   same-map changes or newer generation tokens fail `STALE_GENERATION`. Independent-world edits
   remain independent. Main does not save or apply proposals.
6. Renderer re-plans/applies to its **latest** local state and CAS-saves safe automatic changes.
   Manual/edited/linked content stays protected by core conflict proposals. Explicit selection via
   `approveGenerationConflicts` and another CAS save is required to approve those changes. Handle
   `VERSION_CONFLICT` explicitly; never blindly retry an old whole-library snapshot.

Requests are limited to 2048 snapshot nodes, 1024-character identities, 16000-character text fields,
an 8-Mi-character canonical snapshot and the transport's 64000-character combined system/prompt
limit. Replies accept at most 256 changes, with 16000 characters per text/description and 64000
aggregate content characters, additionally bounded by the transport byte limit. Limits reject,
never silently truncate. Core still owns hierarchy, relative depth, expand mode and manual-content
protection; lowering depth does not delete saved descendants.

Newer validated requests supersede older active work for the same map. Explicit cancellation,
owner window/webContents destruction, renderer-process loss and app shutdown abort pending work
and discard late results even if a transport ignores abort. Active listeners are removed on every
exit. There are at most eight active generations per window and 128 distinct map replay/cancellation
guards per window lifetime; exhaustion returns `REQUEST_LIMIT` rather than evicting safety guards.
Close/reopen the window to release that bounded history. No jobs/events/polling framework exists.
Quit cancels requests before closing storage. Startup and metadata listing do not call key
protection or providers.

All methods return explicit `DesktopResult` failures. In addition to common `FORBIDDEN`,
`INVALID_INPUT` and `STORAGE_ERROR`, AI codes include `INVALID_CONFIG`, `INVALID_REQUEST`,
`STALE_GENERATION`, `REQUEST_LIMIT`, `KEY_MISSING`, `PROTECTION_UNAVAILABLE`,
`ENCRYPTION_FAILED`, `DECRYPTION_FAILED`, `SETTINGS_READ`, `SETTINGS_WRITE`, `SETTINGS_CORRUPT`,
`AUTHENTICATION`, `RATE_LIMIT`, `NETWORK`, `TIMEOUT`, `CANCELLED`, `HTTP_ERROR`, `PROTOCOL`,
`TRUNCATED`, `RESPONSE_TOO_LARGE` and `AI_ERROR`. Messages/logs at the AI boundary use fixed
nonsecret text, never raw provider bodies or underlying exceptions.

`AiProviderTransport` takes an injected fetch function and an explicit provider, API base URL,
user-selected model, credential, and private prompt. The `openai-compatible` adapter appends
`/chat/completions` (for example a DeepSeek API base); `anthropic` appends `/messages` and uses
native Messages headers/body (its API base includes `/v1`). No model, endpoint, or provider is
silently selected. Both use `max_tokens`; a configured model must support that protocol parameter.
Entered and normalized API bases are both limited to 2048 characters so saved settings remain readable.
Non-loopback endpoints require HTTPS; HTTP is allowed only for literal `127.0.0.1` and `::1`.
URL credentials, queries, fragments, redirects, retries, and provider fallback are disallowed.
Requests default to a 30-second deadline and a 256-KiB streamed response limit. Only complete text
responses containing valid JSON are accepted; tool calls, refusals, malformed replies, and
provider-reported truncation fail explicitly. The transport returns `unknown`; the generation
decoder and core validate it before IPC success. Errors contain fixed codes/messages, never raw
provider bodies or exception causes.

`AiSettingsStore` takes an explicit main-private file path and an injected key codec. Use one
instance per file. Updates serialize within that instance and atomically replace the file via a
same-directory, exclusively created, mode-0600 temporary file, synced before rename. Settings
contain versioned provider metadata and ciphertext only, never plaintext credentials. Corrupt or
unsupported files are rejected, not reset; failed updates preserve the previous file. A missing
key update retains a key only for the same provider and normalized API base; changing either
removes the old key unless a new one is explicitly supplied. Model-only edits retain it.
Encrypted envelopes also bind the key to that destination. `null` removes a key. The serializable
summary contains only `config` and `hasKey`; `hasKey` indicates stored ciphertext, not successful
unlocking. `readForRequest()` returns credentials **only for use inside main**, never for IPC.

`createAiKeyCodec` accepts Electron 45's async safeStorage API by injection; it imports no Electron
runtime. Creation, metadata writes, and summary reads do not initialize key protection or prompt
Keychain. Actual key encryption/decryption checks availability lazily and fails explicitly if
unavailable, with no plaintext fallback. macOS/Windows are supported by this wrapper. Linux is
currently **unavailable by design**: the installed API's `getSelectedStorageBackend()` does not
establish the backend used by its separate async encryptor, so neither an unknown backend nor a
potential basic-text fallback is accepted as protection. Linux support needs a verifiable protected
async backend before enabling it.

Unit tests inject fetch and fake safeStorage/codec implementations and use newly created
temporary files. They use no network sockets, live providers, real keys, Electron process,
Keychain, or existing application/user-data directories. No manual app or live-provider check is
implied by these tests or by a static production build.

### Copilot configuration

`.github/copilot-instructions.md` defines architecture, product invariants, validation, and
secret-handling rules. `.github/github-app.yml` adds manual environment-check and validation
commands in the Copilot app. Review and accept that configuration in the app before it applies.

Focused custom agents live in `.github/agents/`:

| Agent | Model | Scope |
| --- | --- | --- |
| `coordinator` | `claude-sonnet-5.5` | Owns accepted tasks, assigns workers, gates and integrates. |
| `reviewer` | `claude-opus-5.5` | Read-only review of substantial or risky changes; reports via `send_session_message`. |
| `designer` | `claude-sonnet-5.5` | Scoped UI/UX implementation and accessibility. |
| `checks` | `claude-haiku-5.5` | Run existing checks and report failures, without fixes. |

Use the primary agent directly for small tasks and complex implementation. Delegate only a
bounded task when useful, do not recursively delegate, and escalate ambiguous failures instead
of looping with a lightweight model. Profiles request these models; actual availability and
model selection support depend on the Copilot host and account. If a model is unavailable,
select an available alternative explicitly rather than assuming a silent fallback.

#### Coordinator workflow (no PRs)

Start work by opening a session with the `coordinator` profile and accepting a task. Then:

1. The coordinator starts a worker in an isolated worktree (native coordinated session, notified
   on idle; no polling) and records task, session, branch, and base.
2. The worker commits and pushes only its own branch and sends **READY**: task/session, branch,
   exact head SHA, base SHA/ref, scope, validation results, blockers. Idle alone is not READY.
3. The coordinator re-reads Git refs, then launches a different read-only `reviewer` on the exact
   base/head SHAs. Findings or uncertainty go back to the worker; fixed SHAs are re-reviewed.
4. After a clean review, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` must pass on the
   exact SHA, plus applicable remote checks.
5. The coordinator alone integrates, one branch at a time, by fast-forward after re-checking remote
   `main`. If `main` advanced, the worker updates and revalidates, and the new SHA is re-reviewed.

PRs are created only on request. Limitation: this relies on active local app/session
coordination; it is not an always-on global watcher of arbitrary branches, and no schedule or
daemon is configured.

`pnpm test` includes dependency-free Node.js tests for hooks and the configuration helper,
Vitest domain tests, SQLite persistence tests, and main/preload IPC contract tests.

### Desktop security

The renderer runs with `contextIsolation`, `sandbox`, and no Node.js integration. It talks to the
rest of the app only through the preload API. New windows and navigation are blocked, permission
requests are denied, and a Content-Security-Policy restricts loaded content.

## License

[MIT](LICENSE)
