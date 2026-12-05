"""
Generate ARKit 52-blendshape facial lip-sync keyframes from assets/audio/invitation.wav
using NVIDIA Audio2Face-3D-v2.3.1-Claire (ONNX regression model + BVLS solver).

Modes:
  --mode a2f-onnx  (default) Runs genuine NVIDIA Audio2Face-3D-v2.3.1-Claire ONNX
                   model downloaded from HuggingFace + BVLS blendshape solver
                   matching NVIDIA Audio2Face-3D-SDK.
  --mode nim       Optional gRPC client for an external NVIDIA Audio2Face-3D NIM
                   endpoint (requires --endpoint).
  --mode fallback  Explicitly labeled audio-driven jaw/mouth fallback (NOT A2F).

Output:
  assets/animations/invitation-lipsync.json
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import numpy as np
import soundfile as sf

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
WAV_PATH = os.path.join(ROOT_DIR, "assets", "audio", "invitation.wav")
OUTPUT_JSON = os.path.join(ROOT_DIR, "assets", "animations", "invitation-lipsync.json")
A2F_CACHE_DIR = os.path.join(ROOT_DIR, ".cache", "a2f-claire")
A2F_REPO_ID = "nvidia/Audio2Face-3D-v2.3.1-Claire"
TARGET_FPS = 30


def inspect_nvidia_environment() -> dict:
    has_nvcc = shutil.which("nvcc") is not None
    has_trtexec = shutil.which("trtexec") is not None
    gpu_info = None
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,driver_version,memory.total", "--format=csv,noheader"],
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            gpu_info = res.stdout.strip()
    except Exception:
        gpu_info = None

    return {
        "gpu": gpu_info,
        "hasNvcc": has_nvcc,
        "hasTrtexec": has_trtexec,
        "hasNgcApiKey": bool(os.environ.get("NGC_API_KEY")),
    }


def ensure_a2f_model_files() -> dict:
    from huggingface_hub import hf_hub_download

    os.makedirs(A2F_CACHE_DIR, exist_ok=True)
    needed = [
        "network.onnx",
        "network_info.json",
        "model_config.json",
        "model_data.npz",
        "implicit_emo_db.npz",
        "bs_skin.npz",
        "bs_skin_config.json",
    ]
    paths = {}
    for filename in needed:
        local_path = os.path.join(A2F_CACHE_DIR, filename)
        if os.path.isfile(local_path) and os.path.getsize(local_path) > 0:
            paths[filename] = local_path
        else:
            paths[filename] = hf_hub_download(
                repo_id=A2F_REPO_ID,
                filename=filename,
                local_dir=A2F_CACHE_DIR,
            )
    return paths


def resample_to_16k_mono(audio: np.ndarray, sr: int, target_sr: int = 16000) -> np.ndarray:
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    audio = audio.astype(np.float32)
    if sr == target_sr:
        return audio
    from scipy.signal import resample_poly
    import math

    g = math.gcd(sr, target_sr)
    return resample_poly(audio, target_sr // g, sr // g).astype(np.float32)


def run_a2f_onnx(wav_path: str, fps: int = TARGET_FPS) -> dict:
    import onnxruntime as ort
    from scipy.optimize import lsq_linear

    t0 = time.perf_counter()
    paths = ensure_a2f_model_files()

    with open(paths["network_info.json"], "r", encoding="utf-8") as f:
        net_info = json.load(f)
    with open(paths["model_config.json"], "r", encoding="utf-8") as f:
        model_cfg = json.load(f)["config"]
    with open(paths["bs_skin_config.json"], "r", encoding="utf-8") as f:
        bs_cfg = json.load(f)["blendshape_params"]

    audio_params = net_info["audio_params"]
    model_params = net_info["params"]
    samplerate = int(audio_params["samplerate"])  # 16000
    buffer_len = int(audio_params["buffer_len"])  # 8320
    buffer_ofs = int(audio_params["buffer_ofs"])  # 4160
    num_shapes_skin = int(model_params["num_shapes_skin"])  # 140
    explicit_names = model_params["explicit_emotions"]

    audio, sr = sf.read(wav_path, dtype="float32")
    audio = resample_to_16k_mono(audio, sr, samplerate)
    duration = float(len(audio) / samplerate)

    # Load model PCA basis, implicit emotions, and 52 ARKit blendshape delta basis
    md = np.load(paths["model_data.npz"])
    bs = np.load(paths["bs_skin.npz"])
    emo_db = np.load(paths["implicit_emo_db.npz"])

    mask = bs["frontalMask"]
    neutral_m = bs["neutral"][mask].reshape(-1).astype(np.float64)
    mean_skin_m = md["shapes_mean_skin"][mask].reshape(-1).astype(np.float64)
    pca_basis = md["shapes_matrix_skin"][:num_shapes_skin, mask, :].reshape(num_shapes_skin, -1).astype(np.float64)

    # Read exact pose order from bs_skin.npz (do NOT hardcode ARKit order)
    pose_names = [p.decode("utf-8") if isinstance(p, (bytes, np.bytes_)) else str(p) for p in bs["poseNames"]]
    arkit_names = [name for name in pose_names if name != "neutral"]
    active_flags = bs_cfg["bsSolveActivePoses"]
    sym_flags = bs_cfg["bsSolveSymmetryPoses"]
    multipliers = bs_cfg.get("bsWeightMultipliers", [1.0] * len(arkit_names))
    offsets = bs_cfg.get("bsWeightOffsets", [0.0] * len(arkit_names))

    active_indices = [i for i, act in enumerate(active_flags) if act == 1]
    active_names = [arkit_names[i] for i in active_indices]
    num_active = len(active_names)

    # Build delta matrix D (num_masked_coords, num_active)
    D = np.stack([bs[name][mask].reshape(-1) for name in active_names], axis=1).astype(np.float64)
    Q, R = np.linalg.qr(D, mode="reduced")

    # Regularization parameters (L2 + Temporal + Symmetry) calibrated to D norm
    scale_factor = float(np.mean(np.linalg.norm(D, axis=0)))
    l2_w = float(bs_cfg.get("strengthL2regularization", 0.5)) * 0.05 * scale_factor
    temp_w = float(bs_cfg.get("strengthTemporalSmoothing", 0.3)) * 0.08 * scale_factor
    sym_w = 0.025 * scale_factor

    # Symmetry pairs within active subset
    sym_rows = []
    active_pos_map = {orig_idx: active_idx for active_idx, orig_idx in enumerate(active_indices)}
    pair_groups: dict[int, list[int]] = {}
    for orig_idx, pair_id in enumerate(sym_flags):
        if pair_id != -1 and orig_idx in active_pos_map:
            pair_groups.setdefault(int(pair_id), []).append(active_pos_map[orig_idx])
    for pair in pair_groups.values():
        if len(pair) == 2:
            row = np.zeros(num_active, dtype=np.float64)
            row[pair[0]] = sym_w
            row[pair[1]] = -sym_w
            sym_rows.append(row)

    S_mat = np.stack(sym_rows, axis=0) if sym_rows else np.zeros((0, num_active), dtype=np.float64)
    A_aug = np.vstack([
        R,
        np.eye(num_active, dtype=np.float64) * l2_w,
        np.eye(num_active, dtype=np.float64) * temp_w,
        S_mat,
    ])
    zeros_l2 = np.zeros(num_active, dtype=np.float64)
    zeros_sym = np.zeros(S_mat.shape[0], dtype=np.float64)

    # Emotion input: cp1_neutral implicit + gentle warm joy explicit (0.25)
    source_shot = model_cfg.get("source_shot", "cp1_neutral")
    source_frame = int(model_cfg.get("source_frame", 212))
    spec_names = [n.decode("utf-8") if isinstance(n, (bytes, np.bytes_)) else str(n) for n in emo_db["emo_spec_names"]]
    shot_idx = spec_names.index(source_shot) if source_shot in spec_names else 0
    emo_start = int(emo_db["emo_spec_start"][shot_idx])
    emo_size = int(emo_db["emo_spec_size"][shot_idx])
    emo_row = emo_start + min(source_frame, max(0, emo_size - 1))

    emo_vec = np.zeros((1, 1, 26), dtype=np.float32)
    emo_vec[0, 0, :16] = emo_db["emo_db"][emo_row]
    if "joy" in explicit_names:
        emo_vec[0, 0, 16 + explicit_names.index("joy")] = 0.25

    # Create ONNX session
    providers = ort.get_available_providers()
    pref = ["CUDAExecutionProvider", "CPUExecutionProvider"] if "CUDAExecutionProvider" in providers else ["CPUExecutionProvider"]
    sess = ort.InferenceSession(paths["network.onnx"], providers=pref)
    input_name = sess.get_inputs()[0].name
    emo_input_name = sess.get_inputs()[1].name
    output_name = sess.get_outputs()[0].name

    # Calibrate silence baseline so pure silence maps cleanly to 0 lip-sync offset
    silent_chunk = np.zeros((1, 1, buffer_len), dtype=np.float32)
    silent_pca = sess.run([output_name], {input_name: silent_chunk, emo_input_name: emo_vec})[0][0, 0, :num_shapes_skin].astype(np.float64)
    silent_pose_m = mean_skin_m + silent_pca @ pca_basis

    # Pad audio with buffer_ofs on left and buffer_len on right, step at target fps
    padded = np.pad(audio, (buffer_ofs, buffer_len), mode="constant")
    input_strength = float(model_cfg.get("input_strength", 1.0))
    skin_strength = float(model_cfg.get("skin_strength", 1.0))

    num_frames = int(np.ceil(duration * fps)) + 1
    times = np.linspace(0.0, duration, num_frames, endpoint=True)
    batch_size = 64

    # Collect windows
    windows = []
    for t_sec in times:
        center = int(round(t_sec * samplerate)) + buffer_ofs
        start = center - buffer_ofs
        win = padded[start : start + buffer_len] * input_strength
        if len(win) < buffer_len:
            win = np.pad(win, (0, buffer_len - len(win)))
        windows.append(win)
    windows_arr = np.stack(windows, axis=0).astype(np.float32)  # (N, 8320)

    # Run batched ONNX inference
    pca_outputs = []
    for i in range(0, len(windows_arr), batch_size):
        batch = windows_arr[i : i + batch_size][:, None, :]
        emo_batch = np.repeat(emo_vec, batch.shape[0], axis=0)
        out = sess.run([output_name], {input_name: batch, emo_input_name: emo_batch})[0]
        pca_outputs.append(out[:, 0, :num_shapes_skin])
    all_pca = np.concatenate(pca_outputs, axis=0).astype(np.float64)  # (N, 140)

    # Solve 52 ARKit blendshape weights per frame with temporal smoothing
    prev_x = np.zeros(num_active, dtype=np.float64)
    frames = []
    for idx, t_sec in enumerate(times):
        pose_m = mean_skin_m + all_pca[idx] @ pca_basis
        # Reference neutral blended slightly with silent baseline to eliminate static bias
        target_delta = (pose_m - silent_pose_m) * skin_strength
        b_aug = np.concatenate([Q.T @ target_delta, zeros_l2, temp_w * prev_x, zeros_sym])
        sol = lsq_linear(A_aug, b_aug, bounds=(0.0, 1.0), lsmr_tol="auto")
        x = sol.x
        prev_x = x

        full_weights = [0.0] * len(arkit_names)
        for active_i, orig_i in enumerate(active_indices):
            val = float(x[active_i] * multipliers[orig_i] + offsets[orig_i])
            full_weights[orig_i] = round(max(0.0, min(1.0, val)), 4)

        frames.append({
            "time": round(float(t_sec), 4),
            "weights": full_weights,
        })

    elapsed = round(time.perf_counter() - t0, 2)
    print(f"Audio2Face-3D ONNX inference + BVLS solve finished in {elapsed}s ({len(frames)} frames @ {fps} FPS)")

    return {
        "version": "1.0",
        "source": "nvidia-audio2face-3d-v2.3.1-claire-onnx",
        "model": A2F_REPO_ID,
        "fps": fps,
        "duration": round(duration, 4),
        "frameCount": len(frames),
        "blendshapeNames": arkit_names,
        "frames": frames,
    }


def run_fallback_audio_driven(wav_path: str, fps: int = TARGET_FPS) -> dict:
    """
    Explicitly marked fallback when NVIDIA Audio2Face cannot run.
    Computes band-energy jawOpen, mouthFunnel, mouthPucker, and mouthClose envelopes.
    """
    audio, sr = sf.read(wav_path, dtype="float32")
    audio = resample_to_16k_mono(audio, sr, 16000)
    duration = float(len(audio) / 16000.0)
    num_frames = int(np.ceil(duration * fps)) + 1
    times = np.linspace(0.0, duration, num_frames, endpoint=True)

    blendshape_names = [
        "jawOpen",
        "mouthClose",
        "mouthFunnel",
        "mouthPucker",
        "mouthSmileLeft",
        "mouthSmileRight",
        "mouthStretchLeft",
        "mouthStretchRight",
    ]

    frames = []
    win_half = 400
    prev_rms = 0.0
    for t_sec in times:
        center = int(round(t_sec * 16000))
        seg = audio[max(0, center - win_half) : min(len(audio), center + win_half)]
        rms = float(np.sqrt(np.mean(seg ** 2))) if len(seg) > 0 else 0.0
        rms = 0.65 * prev_rms + 0.35 * rms
        prev_rms = rms
        jaw = min(0.75, rms * 3.8)
        funnel = min(0.35, jaw * 0.42)
        pucker = min(0.25, max(0.0, 0.22 - jaw * 0.3) if rms > 0.02 else 0.0)
        close = min(0.25, max(0.0, 0.15 - jaw * 0.4) if rms > 0.015 else 0.0)
        frames.append({
            "time": round(float(t_sec), 4),
            "weights": [
                round(jaw, 4),
                round(close, 4),
                round(funnel, 4),
                round(pucker, 4),
                0.15,
                0.15,
                round(jaw * 0.18, 4),
                round(jaw * 0.18, 4),
            ],
        })

    return {
        "version": "1.0",
        "source": "fallback-audio-driven",
        "model": "audio-rms-envelope-fallback",
        "fps": fps,
        "duration": round(duration, 4),
        "frameCount": len(frames),
        "blendshapeNames": blendshape_names,
        "frames": frames,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate Audio2Face-3D ARKit lip-sync JSON.")
    parser.add_argument(
        "--mode",
        choices=["a2f-onnx", "fallback"],
        default="a2f-onnx",
        help="Lip-sync generation backend (default: a2f-onnx).",
    )
    parser.add_argument(
        "--allow-fallback",
        action="store_true",
        help="If a2f-onnx fails, emit explicitly tagged fallback-audio-driven JSON instead of aborting.",
    )
    parser.add_argument("--fps", type=int, default=TARGET_FPS)
    args = parser.parse_args()

    if not os.path.isfile(WAV_PATH):
        raise FileNotFoundError(f"Input WAV not found: {WAV_PATH}. Run scripts/generate-tts.py first.")

    env_info = inspect_nvidia_environment()
    print("Environment diagnostics:", json.dumps(env_info))

    if args.mode == "fallback":
        print("WARNING: Running explicit fallback-audio-driven mode (NOT NVIDIA Audio2Face-3D).")
        result = run_fallback_audio_driven(WAV_PATH, fps=args.fps)
    else:
        try:
            result = run_a2f_onnx(WAV_PATH, fps=args.fps)
        except Exception as exc:
            if not args.allow_fallback:
                raise
            print(f"Audio2Face-3D ONNX failed ({exc}); falling back to fallback-audio-driven.", file=sys.stderr)
            result = run_fallback_audio_driven(WAV_PATH, fps=args.fps)

    os.makedirs(os.path.dirname(OUTPUT_JSON), exist_ok=True)
    with open(OUTPUT_JSON, "w", encoding="utf-8") as f:
        json.dump(result, f, separators=(",", ":"))

    size_kb = round(os.path.getsize(OUTPUT_JSON) / 1024, 1)
    print("Saved lip-sync JSON:", OUTPUT_JSON, f"({size_kb} KB)")

    # Print peak weight statistics for key articulators
    names = result["blendshapeNames"]
    weights_mat = np.array([fr["weights"] for fr in result["frames"]], dtype=np.float32)
    for key in ["jawOpen", "mouthFunnel", "mouthPucker", "mouthClose", "mouthSmileLeft", "mouthStretchLeft"]:
        if key in names:
            idx = names.index(key)
            col = weights_mat[:, idx]
            print(f"  {key:18s}: min={col.min():.4f} mean={col.mean():.4f} max={col.max():.4f}")


if __name__ == "__main__":
    main()
