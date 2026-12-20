# OPDIS Music local renderer

This is the private setup guide for an approved, noncommercial GPU operator. Keep it and the worker out of the website’s public assets. The renderer runs on the same host as the worker, under a dedicated unprivileged account. All requests to the renderer use IPv4 loopback port 8087. The renderer never needs a pool token. The adapter uses Node.js 22+ built-ins.

## Install the pinned files

Use a dedicated Linux GPU host with a working driver and enough free VRAM. The [v2 inference guide](https://huggingface.co/goldhub/YuE2-RS-FTW-4.6B_v2/blob/main/INFERENCE.md) suggests 12 GB or more for Q8_0. This example uses the CUDA 12.8 toolkit, C++17, Git, CMake 3.24+, Ninja, Python 3 and the `hf` command from `huggingface_hub`. No paid inference endpoint is used. Owners supply the hardware, bandwidth and electricity.

Run these commands in Bash from a private install directory. Review the terms below first. Use a fresh model directory to avoid the identically named v1 file.

```bash
set -euo pipefail
umask 077
mkdir models
hf download goldhub/YuE2-RS-FTW-4.6B_v2 YuE2-RS-FTW-4.6B-Q8_0.gguf --local-dir models
hf download goldhub/YuE2-VAE-RS-x3 VAE-RS/YuE2-VAE-RS-x3_v2-F32.gguf --local-dir models
sha256sum -c - <<'PINS'
f9fc6881c28e979fd9a5d10da3945ea1407363e8accb14bde57f7d39cf284399  models/YuE2-RS-FTW-4.6B-Q8_0.gguf
93de6e8a18246670f4cf49d5f4f193aece95dda48463eda13a303e7f0d313f97  models/VAE-RS/YuE2-VAE-RS-x3_v2-F32.gguf
PINS
export OPDIS_MUSIC_MODEL="$PWD/models/YuE2-RS-FTW-4.6B-Q8_0.gguf"
export OPDIS_MUSIC_DECODER="$PWD/models/VAE-RS/YuE2-VAE-RS-x3_v2-F32.gguf"
chmod 400 "$OPDIS_MUSIC_MODEL" "$OPDIS_MUSIC_DECODER"
```

Pins come from the [official weight registry](https://github.com/igrbible/Ruach_Studio/blob/4ac12d188932bff47bfad7909260f0ffbeb9e4d1/heresy/weights-registry.tsv). The expected sizes are 4,880,144,736 and 803,056,768 bytes. A mismatch stops startup. Investigate upstream changes before considering a new pin. Keep these files read-only while the renderer runs.

## Build and start the private engine

The stock hardware inventory includes GPUs even if inference fell back to the CPU. This small local change to the [server](https://github.com/igrbible/Ruach_Studio/blob/4ac12d188932bff47bfad7909260f0ffbeb9e4d1/build/tools/yue-server.cpp) reports the shared backend selected after initialization. It reports an empty device on CPU fallback or a multi-model configuration. The adapter requires this field. The change affects only local diagnostics and leaves inference and model files untouched.

Continue in the same shell. The checkout embeds its Git revision at build time, so keep its Git metadata in place.

```bash
git clone https://github.com/igrbible/Ruach_Studio.git
git -C Ruach_Studio checkout --detach 4ac12d188932bff47bfad7909260f0ffbeb9e4d1
cd Ruach_Studio/build
python3 - <<'PY'
from pathlib import Path
p = Path("tools/yue-server.cpp")
src = p.read_text(encoding="utf-8")
mark = '    yyjson_mut_obj_add_str(doc, root, "version", YUE2_VERSION);'
addition = """
    // OPDIS modification. Expose the initialized shared GPU on loopback only.
    const auto &bp = g_pipeline.kv_backend;
    const auto dev = bp.has_gpu && bp.backend ? ggml_backend_get_device(bp.backend) : nullptr;
    const bool active = dev && g_models.size() == 1 && ggml_backend_dev_type(dev) == GGML_BACKEND_DEVICE_TYPE_GPU;
    yyjson_mut_obj_add_strcpy(doc, root, "opdis_gpu", active ? ggml_backend_dev_name(dev) : "");"""
if src.count(mark) != 1 or '"opdis_gpu"' in src:
    raise SystemExit("Expected a clean pinned checkout")
p.write_text(src.replace(mark, mark + addition), encoding="utf-8")
PY
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DGGML_CUDA=ON -DGGML_CUDA_FA=ON -DCMAKE_CUDA_ARCHITECTURES=native
cmake --build build --target yue-server -j 4
unset RUACH_ALLOW_PUBLIC RUACH_ACCESS OPDIS_MUSIC_TOKEN
./build/yue-server --host 127.0.0.1 --port 8087 --device CUDA0 \
  --model "$OPDIS_MUSIC_MODEL" --vae "$OPDIS_MUSIC_DECODER"
```

Never publish, proxy or forward this port. Keep the unauthenticated local service isolated from other users, browser sessions and untrusted workloads. Leave disk output, settings, adapters and additional models disabled. The service retains recent jobs in memory until eviction or process exit. Logs may contain private details. Restrict logs and stop the service when a session ends. Do not advertise secure deletion or confidentiality from the operator.

## Check the installation before joining

In a second shell, repeat the two absolute path exports from the original install directory, then change to the directory containing `engine.mjs`. Do this before setting any pool token. The first check reads about 5.7 GB. Later checks in the same process reuse successful digests while the file identity, length and timestamps remain unchanged. Every check consults local health, properties, accelerator inventory and the initialized backend.

```bash
node --test engine.test.mjs
node --input-type=module <<'JS'
import { checkEngine, synthesize } from './engine.mjs';
import { writeFile } from 'node:fs/promises';
await checkEngine();
const wav = await synthesize({
  style: 'Soft piano, nylon guitar, warm, 92 BPM',
  instrumental: true, lyrics: '', seconds: 30, seed: 4646
}, { onProgress: state => console.log(state) });
await writeFile('private-smoke.wav', wav, { mode: 0o600, flag: 'wx' });
console.log('WAV duration in seconds', (wav.length - 44) / 192000);
JS
```

The test suite uses synthetic HTTP responses and a test tone. The second command performs real local inference and creates a private WAV without contacting the pool. Listen to it and observe GPU use before pairing. The checks trust the installed local binary and OS. They cannot attest a remote device, guarantee free VRAM or guarantee successful inference. Pair only trusted and verified operators.

The worker accepts a single text prompt with optional original lyrics. The adapter requests Heun at 64 steps, a single track, the native x3 v2 decoder and stereo 48 kHz PCM16. Requested lengths of 30, 60 or 90 seconds are upper bounds. The model can stop early. The returned WAV excludes replay JSON, latent data and file tags. Cancelling an active job sends a best-effort stop request for its own job ID. A local service outage can prevent cancellation. Stop the renderer if necessary.

## Weights, notices and use

The worker package contains no model files, decoder files, native binaries or upstream source tree. Preserve upstream notices and licenses when installing or sharing those materials. These restrictions apply separately from the adapter’s code license.

- [YuE2-RS-FTW-4.6B v2](https://huggingface.co/goldhub/YuE2-RS-FTW-4.6B_v2) by Viktor Zhuromskyy and Ruach Studio, adapted from m-a-p’s [YuE2-3B](https://huggingface.co/m-a-p/YuE2-3B). The fine-tuned weights are [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).
- [YuE2-VAE-RS x3 v2](https://huggingface.co/goldhub/YuE2-VAE-RS-x3) by Ruach Studio, adapted from m-a-p’s [YuE2-Vae](https://huggingface.co/m-a-p/YuE2-Vae). The decoder and base weights are [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/).
- Read the upstream [model license](https://github.com/multimodal-art-projection/YuE/blob/main/MODEL_LICENSE) and [engine notices](https://github.com/igrbible/Ruach_Studio/tree/4ac12d188932bff47bfad7909260f0ffbeb9e4d1). Keep this service free and noncommercial. The individual creator permission does not authorize commercial company hosting. Obtain any needed rights or consent for submitted material. Forbid fraud, harassment and deceptive impersonation.
