# Music Studio integration

This folder contains the HMG music queue and the browser modules from the OPDIS Workspace 1.3.0 add-on. It is a source excerpt for review and reuse. The rest of the workspace provides the navigation, icons, ZIP writer, input screening and WAV editor.

- The workspace loads music-pool.php from its plugin entry point. Use PHP 7.4 or later with InnoDB, HTTPS and scheduled tasks. The first status request sets up three tables using the configured prefix. Tools → OPDIS Music manages paired nodes.
- Load assets/music.css alongside the workspace stylesheet. The page supplies a meta element named opdis-pool using the same-origin REST base for opdis-music/v1/. Its default is /wp-json/opdis-music/v1/.
- assets/music.js exposes showMusic(container, 'music', api) and setMusicPrompt(text). The workspace passes an editAudio(blob) function. The module uses the adjacent ui.js icon function and files.js makeZIP function. Local sketches use groove.js. Private pool requests use pool-client.js.
- For a GPU-free audio check, run `node music-worker/check-groove.mjs` from the repository root. It exercises the four presets, repeatable seeds, timing, stereo and boundary behavior.
- Keep the operator code and token off the web server. Restrict body logging and prevent caching of queue responses. A site operator who forks the coordinator also needs to configure the worker to use their own fixed HTTPS origin.
