"""Train, calibrate, and evaluate the DeepSets VAEP/EPV Value network.

Reads raw 44-float binary splits (train.f32, val.f32, test.f32) produced by
scripts/rating/collect.mjs, trains a permutation-invariant DeepSets model
predicting (pScore, pConcede) within K=8s across 1v1, 2v2, and 3v3, applies
post-hoc Temperature Scaling on validation, and evaluates strictly on test.
"""
from __future__ import annotations

import argparse
import json
import math
import random
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from features import (
    BALL_DIM,
    PLAYER_DIM,
    MAX_TEAM_PLAYERS,
    RAW_ROW_WIDTH,
    extract_batch_from_raw,
)

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATA = ROOT / "scratch/rating/dataset"
DEFAULT_OUT = ROOT / "scratch/rating/model"


def seed_all(seed: int, threads: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.set_num_threads(threads)


class ValueNet(nn.Module):
    """Permutation-invariant team-pooling MLP supporting 1v1, 2v2, and 3v3."""

    def __init__(
        self,
        ball_dim: int = BALL_DIM,
        player_dim: int = PLAYER_DIM,
        enc_hidden: int = 32,
        head_hidden: tuple[int, int] = (96, 48),
        out_dim: int = 2,
    ) -> None:
        super().__init__()
        self.ball_dim = ball_dim
        self.player_dim = player_dim
        self.enc_hidden = enc_hidden
        self.head_hidden = head_hidden
        self.out_dim = out_dim

        self.own_enc = nn.Sequential(
            nn.Linear(player_dim, enc_hidden),
            nn.Tanh(),
            nn.Linear(enc_hidden, enc_hidden),
            nn.Tanh(),
        )
        self.opp_enc = nn.Sequential(
            nn.Linear(player_dim, enc_hidden),
            nn.Tanh(),
            nn.Linear(enc_hidden, enc_hidden),
            nn.Tanh(),
        )
        head_in = ball_dim + enc_hidden * 4 + 1
        h1, h2 = head_hidden
        self.head = nn.Sequential(
            nn.Linear(head_in, h1),
            nn.Tanh(),
            nn.Linear(h1, h2),
            nn.Tanh(),
            nn.Linear(h2, out_dim),
        )
        self._init_weights()

    def _init_weights(self) -> None:
        for mod in self.modules():
            if isinstance(mod, nn.Linear):
                nn.init.xavier_uniform_(mod.weight)
                nn.init.zeros_(mod.bias)
        # Mild negative output bias reflecting ~10-15% base goal rate for faster early convergence
        with torch.no_grad():
            self.head[-1].bias.fill_(-1.8)

    @staticmethod
    def _masked_pool(h: torch.Tensor, mask: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        m = mask.unsqueeze(-1)  # [B, 3, 1]
        count = m.sum(dim=1)  # [B, 1]
        has_any = (count > 0.5).to(h.dtype)
        mean_pool = (h * m).sum(dim=1) / count.clamp_min(1.0)
        masked_h = h.masked_fill(m < 0.5, -1e9)
        max_pool = masked_h.max(dim=1).values * has_any
        return mean_pool, max_pool

    def forward(
        self,
        ball: torch.Tensor,
        own: torch.Tensor,
        own_mask: torch.Tensor,
        opp: torch.Tensor,
        opp_mask: torch.Tensor,
        fmt: torch.Tensor,
    ) -> torch.Tensor:
        own_h = self.own_enc(own)
        opp_h = self.opp_enc(opp)
        own_mean, own_max = self._masked_pool(own_h, own_mask)
        opp_mean, opp_max = self._masked_pool(opp_h, opp_mask)
        if fmt.ndim == 1:
            fmt = fmt.unsqueeze(-1)
        x = torch.cat([ball, own_mean, own_max, opp_mean, opp_max, fmt], dim=-1)
        return self.head(x)


def load_split(path: Path) -> np.ndarray:
    arr = np.fromfile(path, dtype="<f4")
    if arr.size % RAW_ROW_WIDTH != 0:
        raise ValueError(f"Corrupt split {path}: {arr.size} floats not divisible by {RAW_ROW_WIDTH}")
    return arr.reshape(-1, RAW_ROW_WIDTH)


def build_targets(rows: np.ndarray, perspective: str, horizon: float) -> np.ndarray:
    dt_blue = rows[:, 41]
    dt_red = rows[:, 42]
    y_blue = ((dt_blue > 0.0) & (dt_blue <= horizon)).astype(np.float32)
    y_red = ((dt_red > 0.0) & (dt_red <= horizon)).astype(np.float32)
    if perspective == "blue":
        return np.stack([y_blue, y_red], axis=-1)
    return np.stack([y_red, y_blue], axis=-1)


def make_sym_batch(rows: np.ndarray, horizon: float) -> tuple[dict[str, torch.Tensor], torch.Tensor]:
    """Build a 4-way Klein-4 symmetric batch (blue, red, blue+yflip, red+yflip)."""
    parts_f = []
    parts_y = []
    for persp in ("blue", "red"):
        y = build_targets(rows, persp, horizon)
        for y_flip in (False, True):
            parts_f.append(extract_batch_from_raw(rows, persp, y_flip=y_flip))
            parts_y.append(y)

    merged = {
        k: torch.from_numpy(np.concatenate([p[k] for p in parts_f], axis=0))
        for k in ("ball", "own", "own_mask", "opp", "opp_mask", "format")
    }
    targets = torch.from_numpy(np.concatenate(parts_y, axis=0))
    return merged, targets


def precompute_eval_views(rows: np.ndarray, horizon: float) -> dict:
    """Precompute blue and red perspectives for fast validation/test evaluation."""
    fb = extract_batch_from_raw(rows, "blue", y_flip=False)
    fr = extract_batch_from_raw(rows, "red", y_flip=False)
    yb = build_targets(rows, "blue", horizon)
    yr = build_targets(rows, "red", horizon)

    feats = {
        k: torch.from_numpy(np.concatenate([fb[k], fr[k]], axis=0))
        for k in ("ball", "own", "own_mask", "opp", "opp_mask", "format")
    }
    targets = np.concatenate([yb, yr], axis=0)
    team_size = np.concatenate([np.rint(rows[:, 40]).astype(np.int32)] * 2)
    is_periodic = np.concatenate([(rows[:, 43] > 0.5)] * 2)
    return {
        "n_raw": len(rows),
        "feats": feats,
        "targets": targets,
        "team_size": team_size,
        "is_periodic": is_periodic,
    }


def compute_loss(logits: torch.Tensor, targets: torch.Tensor, loss_type: str) -> torch.Tensor:
    if loss_type == "softmax3":
        # Mutually exclusive outcomes: 0=score, 1=concede, 2=neither (logit anchored at 0)
        zeros = torch.zeros_like(logits[:, :1])
        logits3 = torch.cat([logits, zeros], dim=-1)
        # Soft target [y_s, y_c, 1 - y_s - y_c] handles any edge case cleanly
        y_neither = (1.0 - targets[:, 0] - targets[:, 1]).clamp(0.0, 1.0)
        probs3 = torch.stack([targets[:, 0], targets[:, 1], y_neither], dim=-1)
        log_p = F.log_softmax(logits3, dim=-1)
        return -(probs3 * log_p).sum(dim=-1).mean()
    return F.binary_cross_entropy_with_logits(logits, targets)


def logits_to_probs_np(logits: np.ndarray, temps: tuple[float, float], activation: str) -> np.ndarray:
    t0, t1 = float(temps[0]), float(temps[1])
    zs = logits[:, 0].astype(np.float64) / t0
    zc = logits[:, 1].astype(np.float64) / t1
    if activation == "softmax3":
        m = np.maximum(0.0, np.maximum(zs, zc))
        es = np.exp(zs - m)
        ec = np.exp(zc - m)
        en = np.exp(-m)
        denom = es + ec + en
        return np.stack([es / denom, ec / denom], axis=-1)
    ps = 1.0 / (1.0 + np.exp(-np.clip(zs, -40.0, 40.0)))
    pc = 1.0 / (1.0 + np.exp(-np.clip(zc, -40.0, 40.0)))
    return np.stack([ps, pc], axis=-1)


@torch.no_grad()
def predict_logits(model: ValueNet, feats: dict[str, torch.Tensor], batch_size: int = 8192) -> np.ndarray:
    model.eval()
    n = feats["ball"].shape[0]
    outs = []
    for start in range(0, n, batch_size):
        end = min(n, start + batch_size)
        out = model(
            feats["ball"][start:end],
            feats["own"][start:end],
            feats["own_mask"][start:end],
            feats["opp"][start:end],
            feats["opp_mask"][start:end],
            feats["format"][start:end],
        )
        outs.append(out.cpu().numpy())
    return np.concatenate(outs, axis=0)


def fit_temperature(
    logits: np.ndarray,
    targets: np.ndarray,
    activation: str,
) -> tuple[float, float]:
    """Post-hoc temperature scaling minimizing NLL on validation logits."""
    z = torch.from_numpy(logits.astype(np.float64))
    y = torch.from_numpy(targets.astype(np.float64))

    if activation == "softmax3":
        log_t = torch.zeros(1, dtype=torch.float64, requires_grad=True)
        opt = torch.optim.LBFGS([log_t], lr=0.25, max_iter=80, line_search_fn="strong_wolfe")
        y3 = torch.stack([y[:, 0], y[:, 1], (1.0 - y[:, 0] - y[:, 1]).clamp(0.0, 1.0)], dim=-1)

        def closure():
            opt.zero_grad()
            t = torch.exp(log_t).clamp(0.1, 10.0)
            z3 = torch.cat([z / t, torch.zeros_like(z[:, :1])], dim=-1)
            loss = -(y3 * F.log_softmax(z3, dim=-1)).sum(dim=-1).mean()
            loss.backward()
            return loss

        opt.step(closure)
        t_val = float(torch.exp(log_t).clamp(0.1, 10.0).item())
        return (round(t_val, 6), round(t_val, 6))

    temps = []
    for head_idx in (0, 1):
        log_t = torch.zeros(1, dtype=torch.float64, requires_grad=True)
        opt = torch.optim.LBFGS([log_t], lr=0.25, max_iter=80, line_search_fn="strong_wolfe")
        zh = z[:, head_idx]
        yh = y[:, head_idx]

        def closure():
            opt.zero_grad()
            t = torch.exp(log_t).clamp(0.1, 10.0)
            loss = F.binary_cross_entropy_with_logits(zh / t, yh)
            loss.backward()
            return loss

        opt.step(closure)
        temps.append(round(float(torch.exp(log_t).clamp(0.1, 10.0).item()), 6))
    return (temps[0], temps[1])


def binary_log_loss(p: np.ndarray, y: np.ndarray) -> float:
    pc = np.clip(p, 1e-7, 1.0 - 1e-7)
    return float(-(y * np.log(pc) + (1.0 - y) * np.log(1.0 - pc)).mean())


def brier_score(p: np.ndarray, y: np.ndarray) -> float:
    return float(((p - y) ** 2).mean())


def roc_auc(p: np.ndarray, y: np.ndarray) -> float:
    """Exact rank-based ROC-AUC without external sklearn dependency."""
    pos = y > 0.5
    n_pos = int(pos.sum())
    n_neg = int(len(y) - n_pos)
    if n_pos == 0 or n_neg == 0:
        return float("nan")
    order = np.argsort(p, kind="mergesort")
    sorted_p = p[order]
    sorted_pos = pos[order]
    # Handle ties with average ranks (1-based)
    n = len(p)
    ranks = np.empty(n, dtype=np.float64)
    i = 0
    while i < n:
        j = i + 1
        while j < n and sorted_p[j] == sorted_p[i]:
            j += 1
        avg_rank = 0.5 * (i + 1 + j)
        ranks[i:j] = avg_rank
        i = j
    sum_pos_ranks = ranks[sorted_pos].sum()
    return float((sum_pos_ranks - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg))


def expected_calibration_error(p: np.ndarray, y: np.ndarray, n_bins: int = 15) -> float:
    edges = np.linspace(0.0, 1.0, n_bins + 1)
    idx = np.clip(np.searchsorted(edges, p, side="right") - 1, 0, n_bins - 1)
    n = len(p)
    ece = 0.0
    for b in range(n_bins):
        mask = idx == b
        cnt = int(mask.sum())
        if cnt == 0:
            continue
        ece += (cnt / n) * abs(float(p[mask].mean()) - float(y[mask].mean()))
    return float(ece)


def _safe_round(v: float, digits: int) -> float | None:
    return round(float(v), digits) if math.isfinite(float(v)) else None


def reliability_bins(p: np.ndarray, y: np.ndarray, edges: list[float] | None = None) -> list[dict]:
    if edges is None:
        edges = [0.0, 0.02, 0.05, 0.10, 0.20, 0.35, 0.50, 0.70, 0.85, 1.0001]
    bins = []
    for lo, hi in zip(edges[:-1], edges[1:]):
        mask = (p >= lo) & (p < hi)
        cnt = int(mask.sum())
        if cnt == 0:
            continue
        bins.append({
            "range": [round(lo, 2), round(min(hi, 1.0), 2)],
            "count": cnt,
            "predMean": round(float(p[mask].mean()), 4),
            "empRate": round(float(y[mask].mean()), 4),
            "absGap": round(abs(float(p[mask].mean()) - float(y[mask].mean())), 4),
        })
    return bins


def evaluate_predictions(
    probs: np.ndarray,
    targets: np.ndarray,
    base_rate: float,
) -> dict:
    ps, pc = probs[:, 0], probs[:, 1]
    ys, yc = targets[:, 0], targets[:, 1]

    ll_s = binary_log_loss(ps, ys)
    ll_c = binary_log_loss(pc, yc)
    br_s = brier_score(ps, ys)
    br_c = brier_score(pc, yc)
    auc_s = roc_auc(ps, ys)
    auc_c = roc_auc(pc, yc)
    ece_s = expected_calibration_error(ps, ys)
    ece_c = expected_calibration_error(pc, yc)

    base_p = np.full_like(ys, base_rate, dtype=np.float64)
    base_ll = 0.5 * (binary_log_loss(base_p, ys) + binary_log_loss(base_p, yc))
    base_br = 0.5 * (brier_score(base_p, ys) + brier_score(base_p, yc))
    mean_ll = 0.5 * (ll_s + ll_c)
    mean_br = 0.5 * (br_s + br_c)

    return {
        "n": int(len(ys)),
        "posRate": _safe_round(0.5 * (ys.mean() + yc.mean()), 5),
        "predMean": _safe_round(0.5 * (ps.mean() + pc.mean()), 5),
        "logLoss": _safe_round(mean_ll, 6),
        "logLossScore": _safe_round(ll_s, 6),
        "logLossConcede": _safe_round(ll_c, 6),
        "baselineLogLoss": _safe_round(base_ll, 6),
        "logLossReductionPct": _safe_round((1.0 - mean_ll / max(base_ll, 1e-9)) * 100.0, 2),
        "brier": _safe_round(mean_br, 6),
        "brierScore": _safe_round(br_s, 6),
        "brierConcede": _safe_round(br_c, 6),
        "baselineBrier": _safe_round(base_br, 6),
        "brierSkillScore": _safe_round(1.0 - mean_br / max(base_br, 1e-9), 4),
        "rocAuc": _safe_round(0.5 * (auc_s + auc_c), 5),
        "rocAucScore": _safe_round(auc_s, 5),
        "rocAucConcede": _safe_round(auc_c, 5),
        "ece": _safe_round(0.5 * (ece_s + ece_c), 5),
        "eceScore": _safe_round(ece_s, 5),
        "eceConcede": _safe_round(ece_c, 5),
        "maxSumProb": _safe_round((ps + pc).max(), 5),
    }


def evaluate_symmetry(
    model: ValueNet,
    rows: np.ndarray,
    temps: tuple[float, float],
    activation: str,
    sample_n: int = 20000,
) -> dict:
    if len(rows) > sample_n:
        idx = np.linspace(0, len(rows) - 1, sample_n, dtype=np.int64)
        rows = rows[idx]
    fb = {k: torch.from_numpy(v) for k, v in extract_batch_from_raw(rows, "blue", False).items()}
    fr = {k: torch.from_numpy(v) for k, v in extract_batch_from_raw(rows, "red", False).items()}
    ff = {k: torch.from_numpy(v) for k, v in extract_batch_from_raw(rows, "blue", True).items()}

    pb = logits_to_probs_np(predict_logits(model, fb), temps, activation)
    pr = logits_to_probs_np(predict_logits(model, fr), temps, activation)
    pf = logits_to_probs_np(predict_logits(model, ff), temps, activation)

    team_diff = np.maximum(np.abs(pb[:, 0] - pr[:, 1]), np.abs(pb[:, 1] - pr[:, 0]))
    flip_diff = np.maximum(np.abs(pb[:, 0] - pf[:, 0]), np.abs(pb[:, 1] - pf[:, 1]))
    return {
        "n": int(len(rows)),
        "teamSwapMeanAbsDiff": round(float(team_diff.mean()), 6),
        "teamSwapP99AbsDiff": round(float(np.percentile(team_diff, 99)), 6),
        "teamSwapMaxAbsDiff": round(float(team_diff.max()), 6),
        "yFlipMeanAbsDiff": round(float(flip_diff.mean()), 6),
        "yFlipP99AbsDiff": round(float(np.percentile(flip_diff, 99)), 6),
        "yFlipMaxAbsDiff": round(float(flip_diff.max()), 6),
    }


def main() -> None:
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--data", type=Path, default=DEFAULT_DATA)
    cli.add_argument("--out", type=Path, default=DEFAULT_OUT)
    cli.add_argument("--horizon", type=float, default=8.0)
    cli.add_argument("--loss", choices=["bce", "softmax3"], default="softmax3")
    cli.add_argument("--steps", type=int, default=6000)
    cli.add_argument("--raw-batch", type=int, default=512, help="Raw frames per step (x4 symmetries)")
    cli.add_argument("--eval-every", type=int, default=250)
    cli.add_argument("--lr", type=float, default=2.5e-3)
    cli.add_argument("--weight-decay", type=float, default=2e-4)
    cli.add_argument("--sym-weight", type=float, default=0.25, help="Klein-4 logit symmetry consistency weight")
    cli.add_argument("--seed", type=int, default=20260410)
    cli.add_argument("--threads", type=int, default=6)
    args = cli.parse_args()

    seed_all(args.seed, args.threads)
    args.out.mkdir(parents=True, exist_ok=True)
    activation = "softmax3" if args.loss == "softmax3" else "sigmoid"

    t0 = time.time()
    print(f"Loading dataset from {args.data} ...", flush=True)
    train_raw = load_split(args.data / "train.f32")
    val_raw = load_split(args.data / "val.f32")
    test_raw = load_split(args.data / "test.f32")
    print(
        f"Loaded raw frames: train={len(train_raw):,}, val={len(val_raw):,}, test={len(test_raw):,} "
        f"({time.time() - t0:.1f}s)",
        flush=True,
    )

    val_views = precompute_eval_views(val_raw, args.horizon)
    test_views = precompute_eval_views(test_raw, args.horizon)
    val_periodic = val_views["is_periodic"]
    test_periodic = test_views["is_periodic"]

    # Train periodic base rates (overall and per format) for honest baseline comparison
    train_per = train_raw[train_raw[:, 43] > 0.5]
    train_y = build_targets(train_per, "blue", args.horizon)
    base_rate_all = float(train_y.mean())
    base_rate_fmt = {}
    for ts in (1, 2, 3):
        m = np.rint(train_per[:, 40]).astype(np.int32) == ts
        base_rate_fmt[ts] = float(train_y[m].mean()) if m.any() else base_rate_all

    model = ValueNet()
    n_params = sum(p.numel() for p in model.parameters())
    print(
        f"Model ValueNet: {n_params:,} params | loss={args.loss} | steps={args.steps} | "
        f"batch={args.raw_batch}x4={args.raw_batch * 4} | base_rate={base_rate_all:.4f}",
        flush=True,
    )

    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay)
    warmup = max(1, int(args.steps * 0.05))
    min_lr = args.lr * 0.02

    rng = np.random.default_rng(args.seed)
    n_train = len(train_raw)
    best_val_ll = math.inf
    best_state = None
    best_step = 0
    curve = []

    train_start = time.time()
    for step in range(args.steps + 1):
        if step % args.eval_every == 0 or step == args.steps:
            val_logits = predict_logits(model, val_views["feats"])
            val_probs = logits_to_probs_np(val_logits[val_periodic], (1.0, 1.0), activation)
            val_y = val_views["targets"][val_periodic]
            ll = 0.5 * (binary_log_loss(val_probs[:, 0], val_y[:, 0]) + binary_log_loss(val_probs[:, 1], val_y[:, 1]))
            br = 0.5 * (brier_score(val_probs[:, 0], val_y[:, 0]) + brier_score(val_probs[:, 1], val_y[:, 1]))
            auc = 0.5 * (roc_auc(val_probs[:, 0], val_y[:, 0]) + roc_auc(val_probs[:, 1], val_y[:, 1]))
            ece = 0.5 * (
                expected_calibration_error(val_probs[:, 0], val_y[:, 0])
                + expected_calibration_error(val_probs[:, 1], val_y[:, 1])
            )
            row_log = {
                "step": step,
                "elapsedSec": round(time.time() - train_start, 1),
                "valLogLoss": round(ll, 6),
                "valBrier": round(br, 6),
                "valRocAuc": round(auc, 5),
                "valEce": round(ece, 5),
            }
            curve.append(row_log)
            marker = ""
            if ll < best_val_ll:
                best_val_ll = ll
                best_step = step
                best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
                marker = " *"
            print(
                f"step {step:5d}/{args.steps} | {row_log['elapsedSec']:5.1f}s | "
                f"val_ll={ll:.5f} | val_brier={br:.5f} | val_auc={auc:.4f} | val_ece={ece:.4f}{marker}",
                flush=True,
            )
        if step == args.steps:
            break

        # Warmup + cosine LR schedule
        if step < warmup:
            lr_now = args.lr * (step + 1) / warmup
        else:
            prog = (step - warmup) / max(1, args.steps - warmup)
            lr_now = min_lr + 0.5 * (args.lr - min_lr) * (1.0 + math.cos(math.pi * prog))
        for g in opt.param_groups:
            g["lr"] = lr_now

        model.train()
        idx = rng.integers(0, n_train, size=args.raw_batch)
        batch_feats, batch_y = make_sym_batch(train_raw[idx], args.horizon)
        opt.zero_grad(set_to_none=True)
        logits = model(
            batch_feats["ball"],
            batch_feats["own"],
            batch_feats["own_mask"],
            batch_feats["opp"],
            batch_feats["opp_mask"],
            batch_feats["format"],
        )
        loss = compute_loss(logits, batch_y, args.loss)
        if args.sym_weight > 0.0:
            # Batch layout from make_sym_batch: [blue, blue_yflip, red, red_yflip]
            b = args.raw_batch
            z_b, z_bf, z_r, z_rf = logits[0:b], logits[b:2*b], logits[2*b:3*b], logits[3*b:4*b]
            sym_loss = 0.25 * (
                (z_b[:, 0] - z_r[:, 1]).square().mean()
                + (z_b[:, 1] - z_r[:, 0]).square().mean()
                + (z_b - z_bf).square().mean()
                + (z_r - z_rf).square().mean()
            )
            loss = loss + args.sym_weight * sym_loss
        if not torch.isfinite(loss):
            raise FloatingPointError(f"Non-finite loss at step {step}")
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 2.0)
        opt.step()

    assert best_state is not None
    model.load_state_dict(best_state)
    print(f"\nSelected best checkpoint at step {best_step} (val_ll={best_val_ll:.6f})", flush=True)

    # Post-hoc temperature scaling on validation periodic 10 Hz frames
    val_logits = predict_logits(model, val_views["feats"])
    val_ll_before = evaluate_predictions(
        logits_to_probs_np(val_logits[val_periodic], (1.0, 1.0), activation),
        val_views["targets"][val_periodic],
        base_rate_all,
    )
    temps = fit_temperature(val_logits[val_periodic], val_views["targets"][val_periodic], activation)
    val_ll_after = evaluate_predictions(
        logits_to_probs_np(val_logits[val_periodic], temps, activation),
        val_views["targets"][val_periodic],
        base_rate_all,
    )
    print(
        f"Temperature scaling on val: T={temps} | "
        f"ll {val_ll_before['logLoss']:.6f} -> {val_ll_after['logLoss']:.6f} | "
        f"ece {val_ll_before['ece']:.5f} -> {val_ll_after['ece']:.5f}",
        flush=True,
    )

    # Final untouched test set evaluation
    test_logits = predict_logits(model, test_views["feats"])
    test_probs_raw = logits_to_probs_np(test_logits, (1.0, 1.0), activation)
    test_probs_cal = logits_to_probs_np(test_logits, temps, activation)

    test_metrics_uncal = evaluate_predictions(
        test_probs_raw[test_periodic], test_views["targets"][test_periodic], base_rate_all
    )
    test_metrics_cal = evaluate_predictions(
        test_probs_cal[test_periodic], test_views["targets"][test_periodic], base_rate_all
    )
    test_kick_mask = ~test_periodic
    test_metrics_kick = (
        evaluate_predictions(test_probs_cal[test_kick_mask], test_views["targets"][test_kick_mask], base_rate_all)
        if test_kick_mask.any()
        else None
    )

    by_format = {}
    for ts, label in ((1, "1v1"), (2, "2v2"), (3, "3v3")):
        mask = test_periodic & (test_views["team_size"] == ts)
        if mask.any():
            by_format[label] = evaluate_predictions(
                test_probs_cal[mask], test_views["targets"][mask], base_rate_fmt[ts]
            )

    symmetry = evaluate_symmetry(model, test_raw, temps, activation)
    rel_bins = reliability_bins(
        test_probs_cal[test_periodic].reshape(-1),
        test_views["targets"][test_periodic].reshape(-1),
    )

    report = {
        "schema": "rating-value-v1",
        "loss": args.loss,
        "activation": activation,
        "horizonSec": args.horizon,
        "seed": args.seed,
        "steps": args.steps,
        "bestStep": best_step,
        "params": n_params,
        "temperature": list(temps),
        "trainRawFrames": int(len(train_raw)),
        "valRawFrames": int(len(val_raw)),
        "testRawFrames": int(len(test_raw)),
        "valBeforeTemp": val_ll_before,
        "valAfterTemp": val_ll_after,
        "testUncalibrated": test_metrics_uncal,
        "testPeriodic": test_metrics_cal,
        "testKickEvents": test_metrics_kick,
        "testByFormat": by_format,
        "reliabilityBins": rel_bins,
        "symmetry": symmetry,
        "curve": curve,
    }

    ckpt = {
        "schema": "rating-value-v1",
        "activation": activation,
        "horizonSec": args.horizon,
        "temperature": list(temps),
        "dims": {
            "ball": BALL_DIM,
            "player": PLAYER_DIM,
            "encHidden": model.enc_hidden,
            "headHidden": list(model.head_hidden),
            "out": model.out_dim,
        },
        "state_dict": best_state,
        "metrics": {
            "testPeriodic": test_metrics_cal,
            "testByFormat": by_format,
            "symmetry": symmetry,
        },
    }
    ckpt_path = args.out / "best.pt"
    torch.save(ckpt, ckpt_path)
    (args.out / "metrics.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    print("\n=== TEST METRICS (Periodic 10 Hz, Calibrated) ===")
    print(json.dumps(test_metrics_cal, indent=2))
    print("\n=== TEST BY FORMAT ===")
    print(json.dumps(by_format, indent=2))
    if test_metrics_kick:
        print("\n=== TEST KICK EVENTS ===")
        print(json.dumps(test_metrics_kick, indent=2))
    print("\n=== SYMMETRY ===")
    print(json.dumps(symmetry, indent=2))
    print("\n=== RELIABILITY BINS (Test Periodic 10 Hz) ===")
    for b in rel_bins:
        print(
            f"  [{b['range'][0]:.2f}, {b['range'][1]:.2f}) n={b['count']:7d} | "
            f"pred={b['predMean']:.4f} vs emp={b['empRate']:.4f} (gap={b['absGap']:.4f})"
        )
    print(f"\nSaved checkpoint: {ckpt_path}")


if __name__ == "__main__":
    main()
