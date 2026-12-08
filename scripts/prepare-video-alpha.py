#!/usr/bin/env python3
"""
Converts a white-background portrait video (e.g. lam.mp4) into a browser-compatible
H.264 MP4 with side-by-side RGB (left half) + Alpha matte (right half) and AAC audio.

Usage:
  python3 scripts/prepare-video-alpha.py lam.mp4 assets/videos/lam-alpha.mp4
"""
import os
import subprocess
import sys
import cv2
import numpy as np


def compute_alpha_and_decontaminate(bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Computes a clean alpha matte for a white-background portrait frame."""
    h, w, _ = bgr.shape
    f = bgr.astype(np.float32)
    b, g, r = f[:, :, 0], f[:, :, 1], f[:, :, 2]
    min_c = np.minimum(np.minimum(b, g), r)
    max_c = np.maximum(np.maximum(b, g), r)
    spread = max_c - min_c

    # Strict pure-white background candidate
    pure_bg = (min_c >= 234.0) & (spread <= 14.0)
    # Force outer 3px left/right/top edges as background to eliminate any 1-2px encoding border artifact
    pure_bg[:, :3] = True
    pure_bg[:, -3:] = True
    pure_bg[:3, :] = True

    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(
        pure_bg.astype(np.uint8), connectivity=8
    )

    border_labels = set()
    border_labels.update(labels[0, :].tolist())
    border_labels.update(labels[-1, :].tolist())
    border_labels.update(labels[:, 0].tolist())
    border_labels.update(labels[:, -1].tolist())
    border_labels.discard(0)

    bg_mask = np.isin(labels, list(border_labels))

    # Also remove enclosed pure-white gaps (between arms/torso and between legs)
    # while protecting bright clothing details (scarf, brooch) which are smaller/textured.
    min_gap_area = int((w * h) * 0.0012)  # ~620 px at 540x960
    for lbl in range(1, num_labels):
        if lbl in border_labels:
            continue
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        if area >= min_gap_area:
            region = labels == lbl
            if float(min_c[region].mean()) >= 241.0 and float(spread[region].mean()) <= 10.0:
                bg_mask |= region

    fg_hard = (~bg_mask).astype(np.uint8)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    bg_eroded = cv2.erode(bg_mask.astype(np.uint8), kernel)
    fg_eroded = cv2.erode(fg_hard, kernel)
    unknown = (bg_eroded == 0) & (fg_eroded == 0)

    alpha = fg_hard.astype(np.float32)
    whiteness = np.clip((min_c - 204.0) / (243.0 - 204.0), 0.0, 1.0) * np.clip(
        1.0 - spread / 22.0, 0.0, 1.0
    )
    alpha[unknown] = 1.0 - whiteness[unknown]
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0.65)
    alpha[bg_eroded > 0] = 0.0
    alpha[fg_eroded > 0] = 1.0

    # Color decontamination on semi-transparent boundary pixels to prevent white fringe
    edge = (alpha > 0.02) & (alpha < 0.98)
    decontam = f.copy()
    bg_val = 247.0
    a_safe = np.maximum(alpha[edge], 0.18)[:, None]
    decontam[edge] = np.clip((f[edge] - (1.0 - alpha[edge])[:, None] * bg_val) / a_safe, 0.0, 255.0)
    # Set fully transparent pixels to black so H.264 compression stays crisp near edges
    decontam[alpha <= 0.01] = 0.0

    alpha_u8 = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    alpha_bgr = cv2.cvtColor(alpha_u8, cv2.COLOR_GRAY2BGR)
    return decontam.astype(np.uint8), alpha_bgr


def main() -> None:
    src = sys.argv[1] if len(sys.argv) > 1 else "lam.mp4"
    dst = sys.argv[2] if len(sys.argv) > 2 else "assets/videos/lam-alpha.mp4"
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
        rgb_clean, alpha_bgr = compute_alpha_and_decontaminate(resized)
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
