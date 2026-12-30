"""On-policy PPO trainer for F1's defense + transition + sprint residual head.

Trains a [123 -> 96 -> 64 -> 11] residual network on frozen H1 + freestyle policy
rollouts collected by rollout_rl.mjs, strictly masked so on-ball freestyle decisions
are untouched while defense, goal-line cover, pressing, and sprint improve via RL.
"""
from __future__ import annotations

import argparse
import json
import math
import random
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

RL_W = 145
THRESHOLD = math.log(0.475 / 0.525)
SPRINT_T = 0.7
KICK_T = 0.7


def seed_all(seed: int, threads: int):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.set_num_threads(threads)


def make_actor():
    m = nn.Sequential(nn.Linear(123, 96), nn.Tanh(), nn.Linear(96, 64), nn.Tanh(), nn.Linear(64, 11))
    for layer in m:
        if isinstance(layer, nn.Linear):
            nn.init.orthogonal_(layer.weight, gain=math.sqrt(2) * 0.5)
            nn.init.zeros_(layer.bias)
    # Tiny orthogonal output layer so hidden layers get live gradients on step 1
    # while generation 0 remains indistinguishable from v7_plus (rms ~ 0.001)
    nn.init.orthogonal_(m[-1].weight, gain=0.002)
    nn.init.zeros_(m[-1].bias)
    return m


def make_critic():
    m = nn.Sequential(nn.Linear(123, 96), nn.Tanh(), nn.Linear(96, 64), nn.Tanh(), nn.Linear(64, 1))
    for layer in m:
        if isinstance(layer, nn.Linear):
            nn.init.orthogonal_(layer.weight, gain=math.sqrt(2) * 0.5)
            nn.init.zeros_(layer.bias)
    nn.init.orthogonal_(m[-1].weight, gain=0.1)
    return m


def load_actor_json(model: nn.Sequential, path: Path):
    layers = [m for m in model if isinstance(m, nn.Linear)]
    saved = json.loads(path.read_bytes())
    with torch.no_grad():
        for layer, item in zip(layers, saved):
            layer.weight.copy_(torch.tensor(item["weight"], dtype=layer.weight.dtype).view_as(layer.weight))
            layer.bias.copy_(torch.tensor(item["bias"], dtype=layer.bias.dtype).view_as(layer.bias))


def export_actor_json(model: nn.Sequential):
    def arr(t):
        v = t.detach().flatten().cpu().numpy()
        if not np.isfinite(v).all():
            raise ValueError("Non-finite weights")
        return [float(f"{x:.8g}") for x in v]
    return [dict(weight=arr(m.weight), bias=arr(m.bias)) for m in model if isinstance(m, nn.Linear)]


def compute_gae(rewards: np.ndarray, values: np.ndarray, dones: np.ndarray, gamma: float, lam: float):
    n = len(rewards)
    adv = np.zeros(n, dtype=np.float32)
    last_gae = 0.0
    for t in range(n - 1, -1, -1):
        non_term = 1.0 - dones[t]
        next_val = values[t + 1] if (t + 1 < n and non_term > 0.5) else 0.0
        delta = rewards[t] + gamma * next_val - values[t]
        last_gae = delta + gamma * lam * non_term * last_gae
        adv[t] = last_gae
    ret = adv + values
    return adv, ret


def compute_mc_returns(rewards: np.ndarray, dones: np.ndarray, gamma: float):
    n = len(rewards)
    ret = np.zeros(n, dtype=np.float32)
    g = 0.0
    for t in range(n - 1, -1, -1):
        if dones[t] > 0.5:
            g = rewards[t]
        else:
            g = rewards[t] + gamma * g
        ret[t] = g
    return ret


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--rl", type=Path, required=True, help="Directory containing rl/*.f32 shards")
    cli.add_argument("--out", type=Path, required=True, help="Output directory for defense.json and critic.pt")
    cli.add_argument("--init-actor", type=Path)
    cli.add_argument("--init-critic", type=Path)
    cli.add_argument("--epochs", type=int, default=4)
    cli.add_argument("--critic-warmup", type=int, default=0)
    cli.add_argument("--batch", type=int, default=1024)
    cli.add_argument("--lr", type=float, default=8e-4)
    cli.add_argument("--critic-lr", type=float, default=1e-3)
    cli.add_argument("--clip", type=float, default=0.15)
    cli.add_argument("--gamma", type=float, default=0.992)
    cli.add_argument("--lam", type=float, default=0.95)
    cli.add_argument("--kl-coef", type=float, default=0.0005)
    cli.add_argument("--target-kl", type=float, default=0.018)
    cli.add_argument("--ent-coef", type=float, default=0.001)
    cli.add_argument("--l2-out", type=float, default=0.0002)
    cli.add_argument("--threads", type=int, default=6)
    cli.add_argument("--seed", type=int, default=77123)
    args = cli.parse_args()

    seed_all(args.seed, args.threads)
    rl_dir = args.rl / "rl" if (args.rl / "rl").is_dir() else args.rl
    shards = sorted(rl_dir.glob("*.f32"))
    if not shards:
        raise FileNotFoundError(f"No .f32 shards in {rl_dir}")
    chunks = [np.fromfile(s, "<f4").reshape(-1, RL_W) for s in shards]
    data = np.concatenate(chunks, axis=0)
    if not np.isfinite(data).all():
        raise ValueError("Non-finite values in RL shards")
    n = len(data)

    x = torch.from_numpy(data[:, :123])
    base_move = torch.from_numpy(data[:, 123:132])
    raw_sprint = torch.from_numpy(data[:, 132])
    raw_kick = torch.from_numpy(data[:, 133])
    def_mode = torch.from_numpy(data[:, 134])
    sprint_scale = torch.from_numpy(data[:, 135])
    temp = torch.from_numpy(data[:, 136]).clamp_min(0.1)
    act_move = torch.from_numpy(data[:, 137]).long()
    act_sprint = torch.from_numpy(data[:, 138])
    act_kick = torch.from_numpy(data[:, 139])
    m_move = torch.from_numpy(data[:, 140])
    m_sprint = torch.from_numpy(data[:, 141])
    m_kick = torch.from_numpy(data[:, 142])
    rewards_np = data[:, 143]
    dones_np = data[:, 144]

    actor = make_actor()
    critic = make_critic()
    if args.init_actor and args.init_actor.exists():
        load_actor_json(actor, args.init_actor)
    critic_loaded = False
    if args.init_critic and args.init_critic.exists():
        critic.load_state_dict(torch.load(args.init_critic, weights_only=True))
        critic_loaded = True

    c_opt = torch.optim.AdamW(critic.parameters(), lr=args.critic_lr, weight_decay=1e-4)

    # Warm up critic on fresh Gen 1 so initial GAE advantages are clean & low-variance
    warmup = args.critic_warmup if args.critic_warmup > 0 else (0 if critic_loaded else 4)
    if warmup > 0:
        mc_ret = torch.from_numpy(compute_mc_returns(rewards_np, dones_np, args.gamma))
        critic.train()
        for _ in range(warmup):
            perm = torch.randperm(n)
            for s in range(0, n, args.batch):
                idx = perm[s:s + args.batch]
                pred = critic(x[idx]).squeeze(-1)
                loss = F.smooth_l1_loss(pred, mc_ret[idx], beta=1.0)
                c_opt.zero_grad(set_to_none=True)
                loss.backward()
                nn.utils.clip_grad_norm_(critic.parameters(), 2.0)
                c_opt.step()

    # Compute exact old log-probs & values under the data-collecting policy
    with torch.no_grad():
        actor.eval()
        critic.eval()
        values_np = np.empty(n, dtype=np.float32)
        old_move_lp = torch.empty(n)
        old_sprint_lp = torch.empty(n)
        old_kick_lp = torch.empty(n)
        base_move_logp = torch.empty(n, 9)
        for s in range(0, n, 8192):
            e = min(n, s + 8192)
            xb = x[s:e]
            values_np[s:e] = critic(xb).squeeze(-1).numpy()
            corr = actor(xb)
            b_logits = base_move[s:e] / temp[s:e, None]
            base_move_logp[s:e] = F.log_softmax(b_logits, dim=-1)
            m_logits = (base_move[s:e] + def_mode[s:e, None] * corr[:, :9]) / temp[s:e, None]
            old_move_lp[s:e] = F.log_softmax(m_logits, dim=-1).gather(1, act_move[s:e, None]).squeeze(1)
            s_logit = (raw_sprint[s:e] + sprint_scale[s:e] * corr[:, 9]) / SPRINT_T
            old_sprint_lp[s:e] = -F.binary_cross_entropy_with_logits(s_logit, act_sprint[s:e], reduction="none")
            k_logit = (raw_kick[s:e] - THRESHOLD + def_mode[s:e] * corr[:, 10]) / KICK_T
            old_kick_lp[s:e] = -F.binary_cross_entropy_with_logits(k_logit, act_kick[s:e], reduction="none")

    adv_np, ret_np = compute_gae(rewards_np, values_np, dones_np, args.gamma, args.lam)
    var_y = float(np.var(ret_np))
    explained_var = 1.0 - float(np.var(ret_np - values_np)) / max(1e-8, var_y)

    adv = torch.from_numpy(adv_np)
    adv = ((adv - adv.mean()) / (adv.std() + 1e-8)).clamp(-5.0, 5.0)
    ret = torch.from_numpy(ret_np)

    a_opt = torch.optim.AdamW(actor.parameters(), lr=args.lr, weight_decay=1e-4)
    stats = {}
    stopped_early = False

    for ep in range(args.epochs):
        actor.train()
        critic.train()
        perm = torch.randperm(n)
        kl_sum, clip_sum, ent_sum, vloss_sum, cnt = 0.0, 0.0, 0.0, 0.0, 0
        for s in range(0, n, args.batch):
            idx = perm[s:s + args.batch]
            xb = x[idx]
            corr = actor(xb)

            # 1. Movement PPO (only where defense acted, never on-ball freestyle)
            tb = temp[idx, None]
            m_logits = (base_move[idx] + def_mode[idx, None] * corr[:, :9]) / tb
            m_logp_all = F.log_softmax(m_logits, dim=-1)
            m_probs = m_logp_all.exp()
            m_lp = m_logp_all.gather(1, act_move[idx, None]).squeeze(1)
            m_log_ratio = (m_lp - old_move_lp[idx]).clamp(-5.0, 5.0)
            m_ratio = m_log_ratio.exp()
            ab = adv[idx]
            m_surr = torch.minimum(m_ratio * ab, m_ratio.clamp(1.0 - args.clip, 1.0 + args.clip) * ab)
            mm = m_move[idx]
            mm_sum = mm.sum().clamp_min(1.0)
            loss_move = -(m_surr * mm).sum() / mm_sum

            # KL anchor to frozen base movement & entropy
            kl_base_m = (m_probs * (m_logp_all - base_move_logp[idx])).sum(-1)
            ent_m = -(m_probs * m_logp_all).sum(-1)
            loss_kl_m = (kl_base_m * mm).sum() / mm_sum
            loss_ent_m = (ent_m * mm).sum() / mm_sum

            # 2. Sprint PPO
            s_base = raw_sprint[idx] / SPRINT_T
            s_logit = (raw_sprint[idx] + sprint_scale[idx] * corr[:, 9]) / SPRINT_T
            s_lp = -F.binary_cross_entropy_with_logits(s_logit, act_sprint[idx], reduction="none")
            s_ratio = (s_lp - old_sprint_lp[idx]).clamp(-5.0, 5.0).exp()
            s_surr = torch.minimum(s_ratio * ab, s_ratio.clamp(1.0 - args.clip, 1.0 + args.clip) * ab)
            ms = m_sprint[idx]
            ms_sum = ms.sum().clamp_min(1.0)
            loss_sprint = -(s_surr * ms).sum() / ms_sum
            ps_new = torch.sigmoid(s_logit)
            ps_base = torch.sigmoid(s_base)
            kl_s = ps_new * (F.logsigmoid(s_logit) - F.logsigmoid(s_base)) + (1 - ps_new) * (F.logsigmoid(-s_logit) - F.logsigmoid(-s_base))
            loss_kl_s = (kl_s * ms).sum() / ms_sum

            # 3. Defensive kick PPO (only non-freestyle eligible defensive kicks)
            k_base = (raw_kick[idx] - THRESHOLD) / KICK_T
            k_logit = (raw_kick[idx] - THRESHOLD + def_mode[idx] * corr[:, 10]) / KICK_T
            k_lp = -F.binary_cross_entropy_with_logits(k_logit, act_kick[idx], reduction="none")
            k_ratio = (k_lp - old_kick_lp[idx]).clamp(-5.0, 5.0).exp()
            k_surr = torch.minimum(k_ratio * ab, k_ratio.clamp(1.0 - args.clip, 1.0 + args.clip) * ab)
            mk = m_kick[idx]
            mk_sum = mk.sum().clamp_min(1.0)
            has_k = float(mk.sum().item() > 4)
            loss_kick = -(k_surr * mk).sum() / mk_sum * has_k
            pk_new = torch.sigmoid(k_logit)
            kl_k = pk_new * (F.logsigmoid(k_logit) - F.logsigmoid(k_base)) + (1 - pk_new) * (F.logsigmoid(-k_logit) - F.logsigmoid(-k_base))
            loss_kl_k = (kl_k * mk).sum() / mk_sum * has_k

            # Bounded residual output regularization
            loss_l2 = args.l2_out * corr.square().mean()

            a_loss = (
                loss_move
                + 0.35 * loss_sprint
                + 0.45 * loss_kick
                + args.kl_coef * (loss_kl_m + 0.5 * loss_kl_s + 0.6 * loss_kl_k)
                - args.ent_coef * loss_ent_m
                + loss_l2
            )
            a_opt.zero_grad(set_to_none=True)
            a_loss.backward()
            nn.utils.clip_grad_norm_(actor.parameters(), 1.0)
            a_opt.step()

            # Critic update (Huber loss prevents rare +-6.5 goal spikes from destabilizing V)
            v_pred = critic(xb).squeeze(-1)
            v_loss = F.smooth_l1_loss(v_pred, ret[idx], beta=1.0)
            c_opt.zero_grad(set_to_none=True)
            v_loss.backward()
            nn.utils.clip_grad_norm_(critic.parameters(), 2.0)
            c_opt.step()

            with torch.no_grad():
                approx_kl = ((m_ratio - 1.0) - m_log_ratio)
                kl_sum += float((approx_kl * mm).sum() / mm_sum)
                clip_sum += float((((m_ratio - 1.0).abs() > args.clip).float() * mm).sum() / mm_sum)
                ent_sum += float(loss_ent_m)
                vloss_sum += float(v_loss)
                cnt += 1

        mean_kl = kl_sum / max(1, cnt)
        stats = dict(
            epoch=ep + 1,
            steps=n,
            move_active=int(m_move.sum().item()),
            kick_active=int(m_kick.sum().item()),
            mean_reward=round(float(rewards_np.mean()), 6),
            explained_var=round(explained_var, 4),
            approx_kl=round(mean_kl, 5),
            clip_frac=round(clip_sum / max(1, cnt), 4),
            move_ent=round(ent_sum / max(1, cnt), 4),
            v_loss=round(vloss_sum / max(1, cnt), 5),
        )
        print(stats, flush=True)
        if mean_kl > args.target_kl:
            stopped_early = True
            print(f"Early stop at epoch {ep + 1}: approx_kl={mean_kl:.5f} > {args.target_kl}", flush=True)
            break

    with torch.no_grad():
        actor.eval()
        sample_corr = actor(x[:min(n, 8192)])
        stats["corr_move_rms"] = round(float(sample_corr[:, :9].square().mean().sqrt()), 4)
        stats["corr_sprint_rms"] = round(float(sample_corr[:, 9].square().mean().sqrt()), 4)
        stats["corr_kick_rms"] = round(float(sample_corr[:, 10].square().mean().sqrt()), 4)
        stats["stopped_early"] = stopped_early

    args.out.mkdir(parents=True, exist_ok=True)
    weights = export_actor_json(actor)
    (args.out / "defense.json").write_text(json.dumps(weights, allow_nan=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
    torch.save(critic.state_dict(), args.out / "critic.pt")
    (args.out / "ppo-fit.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8", newline="\n")
    print("Saved defense.json & critic.pt ->", args.out, stats, flush=True)


if __name__ == "__main__":
    main()
