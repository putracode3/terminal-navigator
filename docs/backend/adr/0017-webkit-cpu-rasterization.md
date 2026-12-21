# ADR-0017: Rasterize WebKit tiles on the CPU (`WEBKIT_SKIA_ENABLE_CPU_RENDERING=1`) on Linux

- **Status:** accepted. **The root cause is a hypothesis:** the bug was not reproduced on demand (see *Evidence*).
- **Date:** 2026-12-21
- **Drivers:** a debugger session on 2026-12-21 about ghost text across split panes, FR-15 / ADR-0012 (always-transparent window), NFR-1/NFR-7 (lightweight, fast)

## Context

The user reported that the app *sometimes* rendered wrongly with two panes open. The left pane showed text that no program in it had printed.

### Evidence (from the user's screenshot)

The ghost text is the **right** pane's current output, with its current wrapping, translated by the same vector on every line: **−845 px horizontally and +452 px vertically**. For example, `…fc67f06204a0.jsonl` appears at y≈192 in the right pane and again at y≈644 in the left one. The 845 px is roughly the left pane's width. The ghost is clipped to a rectangle inside the left pane.

xterm.js's default renderer (ADR-0006: WebGL was dropped) writes each session's rows into that session's own DOM. It cannot place session B's text inside session A's element. Nor can it apply a fixed translation to a whole block of rows. A fixed-offset copy of another layer's pixels is the signature of the compositor reusing a tile or buffer that belonged to another layer without clearing it. Under ADR-0012 the window is transparent, so the panes are only partly opaque. Nothing opaque is painted over the stale tile, and it shows through.

Environment of the report: WebKitGTK **2.50.6** (2.50 moved its threaded rendering onto Skia, which rasterizes tiles on the GPU by default), an **AMD** GPU, native **Wayland** (GNOME). Another Tauri app with a transparent window on AMD reported the same class of artifact (block/buzz#2643). Forcing CPU rasterization made it go away there.

**Not done:** the bug was not reproduced on demand. It is intermittent, and this environment's screenshot route (`GDK_BACKEND=x11`, see the project memory) changes the very surface path under suspicion. So the fix is verified *mechanically* only: the variable reaches the WebKit web process and does not reach the panes' shells. Whether it ends the artifact has to be confirmed by daily use (test plan §5.1 step 9).

## Options considered

- **A: `WEBKIT_SKIA_ENABLE_CPU_RENDERING=1`.** Skia rasterizes tiles on the CPU, which is the stage where a GPU tile can be reused uncleared. Compositing, including FR-14's `backdrop-filter`, stays on the GPU. It is the narrowest switch that touches the suspected stage, and it is the one reported to work for the same symptom on the same GPU vendor.
- **B: `WEBKIT_DISABLE_DMABUF_RENDERER=1`.** Tauri's general Linux advice, aimed mostly at blank or flickering windows on NVIDIA. It replaces the whole buffer-sharing path, which is broader than the evidence points to.
- **C: `WEBKIT_DISABLE_COMPOSITING_MODE=1`.** Turns off accelerated compositing entirely. It would cost FR-14's glass blur and smooth scrolling. Too broad.
- **D: Make the panes opaque.** This would contradict FR-15.

## Decision

**Option A**, applied in-process by `src-tauri/src/webkit_env.rs`, Linux only, as the first statement of `run()`. At that point the process is still single-threaded and WebKit has not initialised, and WebKit's child processes inherit the variable. Rules:

- If the user already set `WEBKIT_SKIA_ENABLE_CPU_RENDERING` to any value, that value wins.
- `TERMINAL_NAVIGATOR_GPU_RASTER=1` opts out and keeps the GPU rasterization. Use it to check whether a newer WebKitGTK fixed the bug, or to measure the cost.
- The variable is **removed from the shells the app spawns** (`pty_manager::spawn`), but only when the app injected it. It is the app's webview workaround and must not turn into CPU rendering for WebKit apps the user starts from a pane.

## Consequences

- Tile rasterization costs some CPU, mostly while text changes on screen (scrolling output, TUIs). This has not been measured yet. If it is noticeable, measure it against `TERMINAL_NAVIGATOR_GPU_RASTER=1`.
- Tests: `webkit_env` unit tests cover the decision rules. `pty_manager` has a regression test proving a spawned shell does not see the variable. It failed with the strip removed and passes with it.

**Revisit trigger:** a WebKitGTK release that fixes tile reuse with transparent content (verify with `TERMINAL_NAVIGATOR_GPU_RASTER=1` over a few days of two-pane use), or the artifact recurring with this in place. In the second case the hypothesis is wrong: move to option B, then C, and re-read the evidence.
