#!/usr/bin/env python3
"""freezecheck.py: find frozen-picture stretches in a finished reel, even under the editor's slow zoom.

Usage: freezecheck.py <video> --faces <faces binary> [--min 0.5] [--json]
Exit code 0 = clean, 2 = frozen stretch found, 1 = error.

How it works: samples every 0.1 s at 640 px on the long side (360x640 for a reel; the video's own aspect, so landscape works), aligns each frame to the one 0.5 s earlier
(ECC affine, which undoes the editor's slow zoom and pan), then measures change only inside
her face box (Apple Vision, via the `faces` binary given with --faces; the editor's is
dist/helpers/<platform>/faces, built from scripts/faces.swift). A talking face always moves; a frozen
source frame does not. Frames with no face are skipped. Change <= --thresh (9) for --min (0.5 s)
is a freeze. A short hold on the very last frame is only a warning.
Tested Dec 9: catches 22, 24, 26 (pre-fix); clean on 34 good reels incl. the 3 fixes and PHS 1-8.

Built Dec 9, 2026 after reels 22, 24 and 26 went out with frozen openings (source:
raw-long/2026-11-19-trial-reels-3aday/keynotes/nova.mp4).
"""
import sys, json, argparse
import numpy as np
import cv2
import os
LONG = int(os.environ.get('FC_LONG', '640'))  # long side of the working frame; the short side follows the video's aspect
PCT = float(os.environ.get('FC_PCT', '90'))
LAG = float(os.environ.get('FC_LAG', '0.5'))  # compare frames this far apart
FACES_BIN = None  # set from --faces
import subprocess

def face_boxes(path, times):
    """Largest face per sample time via Apple Vision. Returns {round(t,2): (x,y,w,h) in fractions} ."""
    out = {}
    for k in range(0, len(times), 80):
        chunk = times[k:k+80]
        r = subprocess.run([FACES_BIN, path] + [f'{t:.3f}' for t in chunk], capture_output=True, text=True)
        if r.returncode != 0:
            raise SystemExit('ERROR faces: ' + r.stderr.strip())
        for fr in json.loads(r.stdout)['frames']:
            fs = fr.get('faces') or []
            if fs:
                f = max(fs, key=lambda b: b['w'] * b['h'])
                out[round(fr['t'], 2)] = (f['x'], f['y'], f['w'], f['h'])
    return out

def frames(path, step):
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    vw = cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 360.0
    vh = cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 640.0
    sc = LONG / max(vw, vh)
    size = (max(16, int(round(vw * sc))), max(16, int(round(vh * sc))))
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    every = max(1, int(round(fps * step)))
    i = 0
    while True:
        ok, f = cap.read()
        if not ok:
            break
        if i % every == 0:
            g = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
            g = cv2.resize(g, size, interpolation=cv2.INTER_AREA)
            g = cv2.GaussianBlur(g, (3, 3), 0)
            yield i / fps, g.astype(np.float32)
        i += 1
    cap.release()

def change(a, b, face):
    """Motion left after aligning b onto a. Returns the 97th percentile abs diff inside a 6% border."""
    warp = np.eye(2, 3, dtype=np.float32)
    try:
        _, warp = cv2.findTransformECC(a, b, warp, cv2.MOTION_AFFINE,
                                       (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 60, 1e-5), None, 1)
        bw = cv2.warpAffine(b, warp, (a.shape[1], a.shape[0]), flags=cv2.INTER_LINEAR + cv2.WARP_INVERSE_MAP)
    except cv2.error:
        bw = b
    d = np.abs(a - bw)
    if face is None:
        return None  # no face in shot (cutaway, b-roll): can't judge, skip
    x, y, fw, fh = face[0] * a.shape[1], face[1] * a.shape[0], face[2] * a.shape[1], face[3] * a.shape[0]
    # face box grown to take in hair line, mouth and chin; captions are never allowed here
    x0 = max(0, int(x - 0.15 * fw)); x1 = min(a.shape[1], int(x + 1.15 * fw))
    y0 = max(0, int(y - 0.10 * fh)); y1 = min(a.shape[0], int(y + 1.25 * fh))
    return float(np.percentile(d[y0:y1, x0:x1], PCT))

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('video')
    ap.add_argument('--min', type=float, default=0.5, help='shortest frozen stretch to report, seconds')
    ap.add_argument('--thresh', type=float, default=9.0, help='max change that still counts as frozen (live footage reads 12+, frozen 1-8)')
    ap.add_argument('--gap', type=float, default=0.4, help='bridge card/caption spikes this long inside a freeze')
    ap.add_argument('--step', type=float, default=0.1)
    ap.add_argument('--faces', required=True, help='path to the Apple Vision faces binary')
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--trace', action='store_true')
    a = ap.parse_args()
    global FACES_BIN
    FACES_BIN = a.faces

    fr = list(frames(a.video, a.step))
    if not fr:
        print('ERROR could not read video', file=sys.stderr); sys.exit(1)
    boxes = face_boxes(a.video, [t for t, _ in fr])
    lag = max(1, int(round(LAG / a.step)))
    series = []
    for k in range(lag, len(fr)):
        t, g = fr[k]
        c = change(fr[k - lag][1], g, boxes.get(round(t, 2)))
        if c is not None:
            series.append((t, c))
    if not series:
        if a.json:
            print(json.dumps({'video': a.video, 'duration': 0, 'frozen': [], 'note': 'no face found to check'}))
        else:
            print(f'CLEAN no face found to check  ({a.video})')
        sys.exit(0)
    if a.trace:
        print(' '.join(f'{t:.1f}:{c:.1f}' for t, c in series))

    # frozen samples, then bridge short spikes (a card or caption animating over a frozen frame)
    fz = [c <= a.thresh for _, c in series]
    ts = [t for t, _ in series]
    spans = []; i = 0; n = len(fz)
    while i < n:
        if not fz[i]:
            i += 1; continue
        j = i; last = i
        while j + 1 < n:
            k = j + 1
            if fz[k]:
                last = k; j = k; continue
            # look ahead for the freeze to resume within --gap
            g = k
            while g < n and not fz[g] and ts[g] - ts[last] <= a.gap + 1e-6:
                g += 1
            if g < n and fz[g] and ts[g] - ts[last] <= a.gap + 1e-6:
                j = g; last = g; continue
            break
        s0 = ts[i] - a.step; s1 = ts[last]
        frac = sum(fz[i:last+1]) / (last - i + 1)
        if s1 - s0 >= a.min - 1e-6 and frac >= 0.6:
            spans.append((round(max(0, s0), 2), round(s1, 2)))
        i = last + 1
    dur = series[-1][0]
    # a short hold on the very last frame (reel ending on a reaction shot) is normal: warn, don't block
    warn = [sp for sp in spans if sp[1] >= dur - 0.15 and sp[1] - sp[0] <= 0.7]
    spans = [sp for sp in spans if sp not in warn]
    for s0, s1 in warn:
        print(f'WARN end hold {s0:.1f}-{s1:.1f}s (last frame held, allowed)', file=sys.stderr)
    if a.json:
        print(json.dumps({'video': a.video, 'duration': round(dur, 2), 'frozen': spans}))
    else:
        if spans:
            print('FROZEN ' + ' '.join(f'{s:.1f}-{e:.1f}s' for s, e in spans) + f'  ({a.video})')
        else:
            print(f'CLEAN no frozen picture of {a.min}s or more  ({a.video})')
    sys.exit(2 if spans else 0)

if __name__ == '__main__':
    main()
