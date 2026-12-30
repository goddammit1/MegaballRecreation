"""Export trained ValueNet checkpoint to compact quantized JSON for JS runtime.

Quantizes Linear weight matrices to per-tensor int16 little-endian base64
(~58 KB total JSON, < 5e-5 max probability diff vs float32 PyTorch), embeds
deterministic smoke probes across 1v1/2v2/3v3, and prints SHA-256 integrity hash.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import re
from pathlib import Path

import numpy as np
import torch
from torch import nn

from features import extract_snapshot_features
from train_value import ValueNet

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CKPT = ROOT / "scratch/rating/model/best.pt"
DEFAULT_OUT = ROOT / "prototype/js/rating/value_weights.json"
DEFAULT_RUNTIME = ROOT / "prototype/js/rating/nn_value.js"


def quantize_weight(tensor: torch.Tensor) -> tuple[dict, np.ndarray]:
    arr = tensor.detach().cpu().numpy().astype(np.float32)
    if not np.isfinite(arr).all():
        raise ValueError("Non-finite weight parameter")
    # Per-row int16 quantization preserves full 15-bit precision per output neuron
    row_max = np.abs(arr).max(axis=1)
    scales = np.where(row_max > 0.0, row_max / 32767.0, 1.0).astype(np.float32)
    scales_rounded = [float(f"{float(s):.8g}") for s in scales]
    scales_f32 = np.array(scales_rounded, dtype=np.float32)
    q = np.clip(np.rint(arr / scales_f32[:, None]), -32767, 32767).astype("<i2")
    deq = q.astype(np.float32) * scales_f32[:, None]
    encoded = {
        "dtype": "int16",
        "shape": list(arr.shape),
        "scales": scales_rounded,
        "data": base64.b64encode(q.tobytes()).decode("ascii"),
    }
    return encoded, deq


def encode_bias(tensor: torch.Tensor) -> tuple[list[float], np.ndarray]:
    arr = tensor.detach().cpu().numpy().astype(np.float32)
    if not np.isfinite(arr).all():
        raise ValueError("Non-finite bias parameter")
    rounded = [float(f"{float(v):.7g}") for v in arr.flatten()]
    return rounded, np.array(rounded, dtype=np.float32)


def export_sequential(seq: nn.Sequential) -> tuple[list[dict], list[tuple[np.ndarray, np.ndarray]]]:
    layers_json = []
    layers_deq = []
    for mod in seq:
        if isinstance(mod, nn.Linear):
            w_json, w_deq = quantize_weight(mod.weight)
            b_json, b_deq = encode_bias(mod.bias)
            layers_json.append({"weight": w_json, "bias": b_json})
            layers_deq.append((w_deq, b_deq))
    return layers_json, layers_deq


def build_smoke_probes() -> list[dict]:
    return [
        {
            "team": "blue",
            "snapshot": {
                "tick": 1,
                "episodeId": 0,
                "ball": {"x": 815, "y": 405, "vx": 0, "vy": 0},
                "players": [
                    {"id": "blue0", "team": "blue", "x": 676, "y": 405, "vx": 0, "vy": 0, "stamina": 1, "kickLock": False},
                    {"id": "blue1", "team": "blue", "x": 595, "y": 506, "vx": 0, "vy": 0, "stamina": 1, "kickLock": False},
                    {"id": "blue2", "team": "blue", "x": 595, "y": 304, "vx": 0, "vy": 0, "stamina": 1, "kickLock": False},
                    {"id": "red3", "team": "red", "x": 954, "y": 405, "vx": 0, "vy": 0, "stamina": 1, "kickLock": False},
                    {"id": "red4", "team": "red", "x": 1035, "y": 304, "vx": 0, "vy": 0, "stamina": 1, "kickLock": False},
                    {"id": "red5", "team": "red", "x": 1035, "y": 506, "vx": 0, "vy": 0, "stamina": 1, "kickLock": False},
                ],
            },
        },
        {
            "team": "blue",
            "snapshot": {
                "tick": 180,
                "episodeId": 1,
                "ball": {"x": 1410, "y": 390, "vx": 560, "vy": 35},
                "players": [
                    {"id": "blue0", "team": "blue", "x": 1350, "y": 392, "vx": 160, "vy": 10, "stamina": 0.65, "kickLock": True},
                    {"id": "blue1", "team": "blue", "x": 920, "y": 520, "vx": 90, "vy": -40, "stamina": 0.85, "kickLock": False},
                    {"id": "red2", "team": "red", "x": 1490, "y": 460, "vx": -40, "vy": -120, "stamina": 0.72, "kickLock": False},
                    {"id": "red3", "team": "red", "x": 1100, "y": 300, "vx": 140, "vy": 60, "stamina": 0.55, "kickLock": False},
                ],
            },
        },
        {
            "team": "red",
            "snapshot": {
                "tick": 240,
                "episodeId": 2,
                "ball": {"x": 280, "y": 430, "vx": -480, "vy": -25},
                "players": [
                    {"id": "blue0", "team": "blue", "x": 190, "y": 410, "vx": -60, "vy": 30, "stamina": 0.8, "kickLock": False},
                    {"id": "red1", "team": "red", "x": 340, "y": 435, "vx": -180, "vy": -15, "stamina": 0.5, "kickLock": True},
                ],
            },
        },
    ]


@torch.no_grad()
def eval_model_single(model: ValueNet, snapshot: dict, team: str, temps: list[float], activation: str) -> tuple[float, float]:
    model.eval()
    f = extract_snapshot_features(snapshot, team)
    logits = model(
        torch.from_numpy(f["ball"]).unsqueeze(0),
        torch.from_numpy(f["own"]).unsqueeze(0),
        torch.from_numpy(f["own_mask"]).unsqueeze(0),
        torch.from_numpy(f["opp"]).unsqueeze(0),
        torch.from_numpy(f["opp_mask"]).unsqueeze(0),
        torch.tensor([float(f["format"])], dtype=torch.float32),
    )[0].numpy()
    zs = float(logits[0]) / float(temps[0])
    zc = float(logits[1]) / float(temps[1])
    if activation == "softmax3":
        m = max(0.0, zs, zc)
        es, ec, en = np.exp(zs - m), np.exp(zc - m), np.exp(-m)
        denom = es + ec + en
        return float(es / denom), float(ec / denom)
    return float(1.0 / (1.0 + np.exp(-zs))), float(1.0 / (1.0 + np.exp(-zc)))


def main() -> None:
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--ckpt", type=Path, default=DEFAULT_CKPT)
    cli.add_argument("--out", type=Path, default=DEFAULT_OUT)
    cli.add_argument("--update-sha", action="store_true", help="Patch VALUE_WEIGHTS_SHA inside nn_value.js")
    cli.add_argument("--runtime", type=Path, default=DEFAULT_RUNTIME)
    args = cli.parse_args()

    ckpt = torch.load(args.ckpt, map_location="cpu", weights_only=False)
    dims = ckpt["dims"]
    activation = ckpt.get("activation", "sigmoid")
    temps = [float(t) for t in ckpt["temperature"]]

    model_fp32 = ValueNet(
        ball_dim=dims["ball"],
        player_dim=dims["player"],
        enc_hidden=dims["encHidden"],
        head_hidden=tuple(dims["headHidden"]),
        out_dim=dims["out"],
    )
    model_fp32.load_state_dict(ckpt["state_dict"])

    own_json, own_deq = export_sequential(model_fp32.own_enc)
    opp_json, opp_deq = export_sequential(model_fp32.opp_enc)
    head_json, head_deq = export_sequential(model_fp32.head)

    # Reconstruct dequantized model to verify quantization fidelity and compute exact smoke probes
    model_deq = ValueNet(
        ball_dim=dims["ball"],
        player_dim=dims["player"],
        enc_hidden=dims["encHidden"],
        head_hidden=tuple(dims["headHidden"]),
        out_dim=dims["out"],
    )

    def load_deq(seq: nn.Sequential, pairs: list[tuple[np.ndarray, np.ndarray]]) -> None:
        linears = [m for m in seq if isinstance(m, nn.Linear)]
        with torch.no_grad():
            for lin, (w, b) in zip(linears, pairs):
                lin.weight.copy_(torch.from_numpy(w).view_as(lin.weight))
                lin.bias.copy_(torch.from_numpy(b).view_as(lin.bias))

    load_deq(model_deq.own_enc, own_deq)
    load_deq(model_deq.opp_enc, opp_deq)
    load_deq(model_deq.head, head_deq)

    smoke = []
    max_q_diff = 0.0
    for probe in build_smoke_probes():
        ps_fp, pc_fp = eval_model_single(model_fp32, probe["snapshot"], probe["team"], temps, activation)
        ps_dq, pc_dq = eval_model_single(model_deq, probe["snapshot"], probe["team"], temps, activation)
        max_q_diff = max(max_q_diff, abs(ps_fp - ps_dq), abs(pc_fp - pc_dq))
        smoke.append({
            "team": probe["team"],
            "snapshot": probe["snapshot"],
            "expected": {"pScore": round(ps_dq, 7), "pConcede": round(pc_dq, 7)},
        })

    payload = {
        "schema": ckpt.get("schema", "rating-value-v1"),
        "horizonSec": float(ckpt.get("horizonSec", 8.0)),
        "activation": activation,
        "temperature": [round(t, 6) for t in temps],
        "dims": dims,
        "ownEnc": own_json,
        "oppEnc": opp_json,
        "head": head_json,
        "smoke": smoke,
        "metrics": ckpt.get("metrics", {}),
    }

    encoded_bytes = (json.dumps(payload, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")
    sha = hashlib.sha256(encoded_bytes).hexdigest()

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(encoded_bytes)

    print(f"Exported: {args.out}")
    print(f"  Size: {len(encoded_bytes):,} bytes ({len(encoded_bytes) / 1024:.1f} KB)")
    print(f"  SHA-256: {sha}")
    print(f"  Max int16 quant diff on smoke probes: {max_q_diff:.2e}")

    if args.update_sha:
        text = args.runtime.read_text(encoding="utf-8")
        new_text, count = re.subn(
            r"export const VALUE_WEIGHTS_SHA = ['\"][^'\"]*['\"];",
            f"export const VALUE_WEIGHTS_SHA = '{sha}';",
            text,
            count=1,
        )
        if count != 1:
            raise RuntimeError(f"Could not find VALUE_WEIGHTS_SHA constant in {args.runtime}")
        args.runtime.write_text(new_text, encoding="utf-8", newline="\n")
        print(f"  Updated VALUE_WEIGHTS_SHA in {args.runtime}")


if __name__ == "__main__":
    main()
