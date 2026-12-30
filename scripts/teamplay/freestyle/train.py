"""Train the lightweight F1 heads against the exact JavaScript H1 observations."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from audit import ROOT, WORK

H1 = ROOT/"prototype/js/h1/H1.json"
BASE = "98a4795922321b15d04f2f837e4352f51e6003fa4e0a83200a066e05212d3e11"


def seed_all(seed, threads):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.set_num_threads(threads)
    torch.use_deterministic_algorithms(True)


def network(n, hidden, out, zero=False):
    a, b = hidden
    model = nn.Sequential(nn.Linear(n, a), nn.Tanh(), nn.Linear(a, b), nn.Tanh(), nn.Linear(b, out))
    if zero:
        nn.init.zeros_(model[-1].weight)
        nn.init.zeros_(model[-1].bias)
    return model


def load_into(model, path):
    layers = [m for m in model if isinstance(m, nn.Linear)]
    saved = json.loads(Path(path).read_bytes())
    if len(saved) != len(layers):
        raise ValueError("Init layer count mismatch")
    with torch.no_grad():
        for layer, item in zip(layers, saved):
            layer.weight.copy_(torch.tensor(item["weight"], dtype=layer.weight.dtype).view_as(layer.weight))
            layer.bias.copy_(torch.tensor(item["bias"], dtype=layer.bias.dtype).view_as(layer.bias))


def export(model):
    def array(t):
        values = t.detach().flatten().cpu().numpy()
        if not np.isfinite(values).all():
            raise ValueError("Nonfinite parameters")
        return [float(f"{v:.8g}") for v in values]
    return [dict(weight=array(layer.weight), bias=array(layer.bias))
            for layer in model if isinstance(layer, nn.Linear)]


def save(path, item):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(item, allow_nan=False, separators=(",", ":"))+"\n", encoding="utf-8", newline="\n")


def fit(model, train, dev, loss_fn, *, steps, lr, batch):
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=.003)
    best = math.inf
    chosen, at = None, None
    curve = []
    for step in range(steps+1):
        if step % 100 == 0:
            with torch.no_grad():
                model.eval()
                stats = loss_fn(model, dev)
                item = dict(step=step, **{k: round(float(v), 6) for k, v in stats.items()})
                if step == 0 or step % 500 == 0 or step == steps:
                    print(item, flush=True)
                curve.append(item)
                if float(stats["loss"]) < best:
                    best, chosen, at = float(stats["loss"]), export(model), item
        if step == steps:
            break
        model.train()
        for group in opt.param_groups:
            group["lr"] = lr*(.1+.9*math.cos(step/steps*math.pi/2)**2)
        idx = torch.randint(len(train), (batch,), device=train.device)
        opt.zero_grad(set_to_none=True)
        loss = loss_fn(model, train[idx])["loss"]
        if not torch.isfinite(loss):
            raise FloatingPointError(step)
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 2.0, error_if_nonfinite=True)
        opt.step()
    print("Selected", at, flush=True)
    if chosen is None:
        raise ValueError("No checkpoint")
    return chosen, dict(curve=curve, checkpoint=at, train=len(train), dev=len(dev))


def imitation(opts):
    # Groups of three rows are H1's joint hypotheses for the same observation.
    runner = opts.task == "support"
    width = 144 if runner else 111
    dataset = "support" if runner else "imitation"
    examples = np.fromfile(WORK/f"{dataset}.f32", "<f4").reshape(-1, 3, width+21)
    if not np.allclose(examples[:, :, 3].sum(1), 1.) or not np.all(examples[:, :, 1] == examples[:, :1, 1]):
        raise ValueError("Mixed H1 hypotheses")
    x = torch.from_numpy(examples).to(opts.device)
    dev = (x[:, 0, 0].long() % 6 == 2)
    if set(x[dev, 0, 0].tolist()) & set(x[~dev, 0, 0].tolist()):
        raise ValueError("Match leakage")
    angles = torch.arange(8, device=opts.device)*(math.pi/4)
    directions = F.pad(torch.stack([angles.cos(), angles.sin()], dim=1), (0, 0, 1, 0))

    def loss(model, data):
        head = model(data[:, :, 21:])
        delta = head[:, :, :9]
        logit = data[:, :, 10:19]/.4 + delta
        w = data[:, :, 2]*data[:, :, 3]
        # Fit displacements, not fictitious exact movement keys. Let different
        # shared modes keep distinct directions with a soft mixture loss.
        lag = .28 if runner else .38
        desired = (data[:, 0, 8:10]-lag*data[:, 0, 6:8])/(1-lag)
        speed = desired.norm(dim=1, keepdim=True)
        desired = desired*(195/speed.clamp_min(195))
        target = (-(desired[:, None]-195*directions).square().sum(-1)/(2*78**2)).softmax(-1)
        p = logit.softmax(-1)
        mixture = (p*data[:, :, 3:4]).sum(1)
        ce = -(target*mixture.clamp_min(1e-8).log()).sum(-1)
        align = ((mixture@directions-desired/195)**2).sum(-1)
        move = ((ce+.35*align)*w.sum(1)).sum()/w.sum()
        if runner:
            return dict(loss=move+.047*delta.square().mean(), deviation=align.mean().sqrt())
        # A nearby velocity change can be an unobserved body contact.
        # Treat its timing as weak evidence, with uncertainty over two frames.
        near = (data[:, :, 5] <= 65)
        cue = torch.where(data[:, :, 4] == 1, .95, torch.where(data[:, :, 4] == 2, .28, .015))
        urgency = data[:, :, 20] + .1 + head[:, :, 9]
        bce = F.binary_cross_entropy_with_logits(urgency, cue, reduction="none")
        weight = (1+3.3*cue)*w*near
        timing = (bce*weight).sum()/weight.sum().clamp_min(1)
        obj = move+.48*timing+.036*delta.square().mean()+.006*head[:, :, 9].square().mean()
        return dict(loss=obj, motion=move, timing=timing, deviation=align.mean().sqrt())

    model = network(width, (64, 48), 9 if runner else 10, True).to(opts.device)
    weights, info = fit(model, x[~dev], x[dev], loss, steps=opts.steps or 1800, lr=.004, batch=256)
    info.update(seed=opts.seed, humanEpisodes=len(set(x[:, 0, 1].tolist())),
                validationMatches=[s for i, s in enumerate(json.loads((WORK/"imitation.json").read_text()))
                                   if i % 6 == 2])
    save(opts.out/f"{opts.task}.json", weights)
    save(opts.out/f"{opts.task}-fit.json", info)


def wall(opts):
    folders = opts.labels if opts.labels != ["labels"] else ["wall-labels"]
    rows, dev_groups = [], []
    files = []
    for folder in folders:
        source = WORK / folder
        chunk = json.loads((source/"sources.json").read_bytes())
        files.extend(chunk)
        for item in chunk:
            data = np.fromfile(source/f"{item['id']:04d}.f32", "<f4").reshape(-1, 93)
            if len(data) != item["count"] or not np.isfinite(data).all():
                raise ValueError(f"Bad sample {item}")
            rows.append(data)
            dev_groups.extend([item["seed"] % 10 == 4]*len(data))
    data = torch.from_numpy(np.concatenate(rows)).to(opts.device)
    dev = torch.tensor(dev_groups, device=opts.device)
    if not dev.any() or dev.all():
        raise ValueError("Both splits need full matches")

    def loss(model, batch):
        prediction = model(batch[:, :-9])
        target = batch[:, -9:]
        best = target.amax(1)
        diff = prediction-target
        # Rare controlled lifts need to compete with the much larger
        # number of trajectories outside the runner's reach.
        predict = (diff.square()*(1+3*target)).mean()
        centre = (diff-diff.mean(1, keepdim=True)).square().mean()
        peaks = (prediction.amax(1)-best).square().mean()
        chosen = target.gather(1, prediction.argmax(1, keepdim=True)).squeeze(1)
        return dict(loss=predict+.35*centre+.5*peaks, peakRmse=peaks.sqrt(),
                    missed=(best-chosen).mean())

    model = network(84, (64, 40), 9).to(opts.device)
    if opts.init:
        load_into(model, opts.init)
    weights, info = fit(model, data[~dev], data[dev], loss, steps=opts.steps or 5000, lr=opts.lr or .004, batch=512)
    info.update(seed=opts.seed, matches=len(files), states=sum(item["positions"] for item in files),
                devConstantRmse=float(data[dev, -9:].amax(1).std()))
    save(opts.out/"wall.json", weights)
    save(opts.out/"wall-fit.json", info)


def value(opts):
    rows, dev_groups = [], []
    sources = []
    for folder in opts.labels:
        source = WORK / folder
        files = json.loads((source/"sources.json").read_text())
        sources.extend(files)
        for item in files:
            data = np.fromfile(source/f"{item['id']:04d}.f32", "<f4").reshape(-1, 82)
            if len(data) != item["count"] or not np.isfinite(data).all():
                raise ValueError(f"Bad sample {item}")
            rows.append(data[:, 1:])
            dev_groups.extend([item["seed"] % 10 == 4]*len(data))
    data = torch.from_numpy(np.concatenate(rows)).to(opts.device)
    dev = torch.tensor(dev_groups, device=opts.device)
    if not dev.any() or dev.all():
        raise ValueError("Both splits need full matches")
    # Predict separate effects so a strong launch cannot erase the cost
    # of a rebound. These weights normalize task scale, not game results.
    scale = data.new_tensor([1.7, 1.4, 2.8, 1.4, 1.4, 3., 6., 3., 4., 4., 6., 6.])

    def loss(model, batch):
        prediction = model(batch[:, :-12])
        diff = prediction-batch[:, -12:]
        mse = diff.square().mean(0)
        return dict(loss=(mse*scale).mean(), gain=mse[0].sqrt(), back=mse[1].sqrt(),
                    lane=mse[5].sqrt(), lead=mse[6].sqrt(), lift=mse[9].sqrt(),
                    chance=mse[11].sqrt())

    model = network(69, (64, 40), 12).to(opts.device)
    if opts.init:
        load_into(model, opts.init)
    weights, info = fit(model, data[~dev], data[dev], loss, steps=opts.steps or 5600, lr=opts.lr or .004, batch=1024)
    fit_seeds = sorted({row["seed"] for row in sources if row["seed"] % 10 != 4})
    dev_seeds = sorted({row["seed"] for row in sources if row["seed"] % 10 == 4})
    info.update(seed=opts.seed, matches=len(sources), trainSeeds=fit_seeds, devSeeds=dev_seeds,
                states=sum(item["accepted"] for item in sources), inputSize=69,
                devConstantRmse=data[dev, -12:].std(0).tolist())
    save(opts.out/"value.json", weights)
    save(opts.out/"value-fit.json", info)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("task", choices=["motion", "support", "value", "wall"])
    cli.add_argument("--out", type=Path, default=WORK/"fit")
    cli.add_argument("--device", default="cpu")
    cli.add_argument("--seed", type=int, default=571977)
    cli.add_argument("--threads", type=int, default=2)
    cli.add_argument("--steps", type=int)
    cli.add_argument("--lr", type=float)
    cli.add_argument("--init", type=Path)
    cli.add_argument("--labels", nargs="+", default=["labels"])
    args = cli.parse_args()
    if hashlib.sha256(H1.read_bytes()).hexdigest() != BASE:
        raise ValueError("Wrong baseline")
    seed_all(args.seed, args.threads)
    {"value": value, "wall": wall}.get(args.task, imitation)(args)
