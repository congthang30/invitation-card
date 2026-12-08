#!/usr/bin/env python3
"""
Converts a green-screen portrait video into a browser-compatible H.264 MP4
with side-by-side RGB (left half, despilled) + Alpha matte (right half) and AAC audio.

Usage:
  python3 scripts/prepare-greenscreen-alpha.py <input.mp4> <output.mp4>
"""
import os
import subprocess
import sys
import cv2
import numpy as np


def key_greenscreen_and_despill(bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Performs green-screen chroma keying with connected-component cleanup and spill suppression."""
    f = bgr.astype(np.float32)
    b, g, r = f[:, :, 0], f[:, :, 1], f[:, :, 2]

    max_rb = np.maximum(r, b)
    green_excess = g - max_rb

    # Core green-screen background candidate
    bg_cand = (green_excess >= 22.0) & (g >= 60.0)

    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(
        bg_cand.astype(np.uint8), connectivity=8
    )

    border_labels = set()
    border_labels.update(labels[0, :].tolist())
    border_labels.update(labels[-1, :].tolist())
    border_labels.update(labels[:, 0].tolist())
    border_labels.update(labels[:, -1].tolist())
    border_labels.discard(0)

    bg_mask = np.isin(labels, list(border_labels))
    # Also include enclosed green gaps (e.g., between arms/torso or legs)
    for lbl in range(1, num_labels):
        if lbl in border_labels:
            continue
        if stats[lbl, cv2.CC_STAT_AREA] >= 120:
            bg_mask |= labels == lbl

    fg_hard = (~bg_mask).astype(np.uint8)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    bg_eroded = cv2.erode(bg_mask.astype(np.uint8), kernel)
    fg_eroded = cv2.erode(fg_hard, kernel)
    unknown = (bg_eroded == 0) & (fg_eroded == 0)

    alpha = fg_hard.astype(np.float32)
    t = np.clip((green_excess - 6.0) / (24.0 - 6.0), 0.0, 1.0)
    alpha[unknown] = 1.0 - t[unknown]
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0.55)
    alpha[bg_eroded > 0] = 0.0
    alpha[fg_eroded > 0] = 1.0

    # Green spill suppression on semi-transparent edges and any green-tinted pixels
    despill = f.copy()
    spill_mask = (green_excess > 0.0) & (alpha > 0.01)
    strength = np.where(alpha < 0.98, 1.0, 0.85)
    despill[:, :, 1] = np.where(spill_mask, g - strength * np.maximum(0.0, g - max_rb), g)
    despill[alpha <= 0.01] = 0.0

    alpha_u8 = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    alpha_bgr = cv2.cvtColor(alpha_u8, cv2.COLOR_GRAY2BGR)
    return np.clip(despill, 0, 255).astype(np.uint8), alpha_bgr


def main() -> None:
    if len(sys.argv) < 3:
        raise SystemExit("Usage: python3 scripts/prepare-greenscreen-alpha.py <input.mp4> <output.mp4>")

    src = sys.argv[1]
    dst = sys.argv[2]
    target_w, target_h = 720, 1280

    os.makedirs(os.path.dirname(dst), exist_ok=True)
    cap = cv2.VideoCapture(src)
    if not cap.isOpened():
        raise RuntimeError(f"Cannot open video: {src}")

    fps = cap.get(cv2.CAP_PROP_FPS) or 24.0
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    out_w, out_h = target_w * 2, target_h

    cmd = [
        "ffmpeg",
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        f"{out_w}x{out_h}",
        "-r",
        f"{fps:.4f}",
        "-i",
        "pipe:0",
        "-i",
        src,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "libopenh264",
        "-b:v",
        "3800k",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        "-shortest",
        "-movflags",
        "+faststart",
        dst,
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdin is not None

    idx = 0
    while True:
        ret, frame = cap.read()
        if not ret:
            break
        resized = cv2.resize(frame, (target_w, target_h), interpolation=cv2.INTER_AREA)
        rgb_clean, alpha_bgr = key_greenscreen_and_despill(resized)
        stacked = np.hstack([rgb_clean, alpha_bgr])
        proc.stdin.write(stacked.tobytes())
        idx += 1
        if idx % 60 == 0:
            print(f"Processed {idx}/{total} frames...")

    cap.release()
    proc.stdin.close()
    _, err = proc.communicate()
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg failed ({proc.returncode}): {err.decode('utf-8', errors='replace')[-1000:]}")

    size_mb = os.path.getsize(dst) / (1024 * 1024)
    print(f"Done: {dst} ({idx} frames, {out_w}x{out_h}, {size_mb:.2f} MB)")


if __name__ == "__main__":
    main()
