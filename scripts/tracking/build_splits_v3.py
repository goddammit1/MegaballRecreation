"""Build data/splits_v3.json from verified match rosters and audit metadata.

Changes from splits_v2 -> splits_v3:
- Replaces NcgS1Iqrbf0 (2019-04-27, MCL #8) in val with a7caqNaM-CQ (2018-06-17, MCL #7)
  so that both val (4 matches, 64.7 min) and test (5 matches, 83.3 min) are 100% MCL #7 (2018)
  broadcast streams, eliminating tournament/year confounding.
- Locks all 5 test matches (locked_until_final_eval: true) and keeps all 6 matches from 2019,
  all 9 exploratory matches, and all 3 blowouts in train.
"""
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8")

ALIAS_MAP = {
    "конор": "konor",
    "ronaldinho": "роналдинио",
    "роналдинио": "роналдинио",
    "роналдиньо": "роналдинио",
    "роналдино": "роналдинио",
    "роналдиньo": "роналдинио",
}


def norm_name(s: str) -> str:
    s = s.strip().lower().replace("✓", "").replace("★", "").strip()
    s_ascii = (
        s.replace("к", "k")
        .replace("а", "a")
        .replace("р", "r")
        .replace("т", "t")
        .replace("е", "e")
    )
    if s_ascii == "karatel":
        return "karatel"
    if "рональд" in s or s in ("ronaldinho", "роналдинио", "роналдиньо", "роналдино", "роналдиньo"):
        return "роналдинио"
    return ALIAS_MAP.get(s, s)


def main():
    with open("scratch/match_audit/match_rosters.json", encoding="utf-8") as f:
        rosters = json.load(f)
    with open("scratch/match_audit/audit_results.json", encoding="utf-8") as f:
        audit = {r["id"]: r for r in json.load(f)}
    with open("scratch/match_audit/splits_v2_by_players.json", encoding="utf-8") as f:
        v2 = json.load(f)

    test_ids = [m["id"] for m in v2["test"]["matches"]]
    val_ids = ["a7caqNaM-CQ", "G94prpSaE2Y", "YIyscL4qv2Q", "9_DsZOhNrqU"]
    assert len(set(test_ids) & set(val_ids)) == 0
    assert set(test_ids) | set(val_ids) <= set(rosters.keys())

    train_ids = [vid for vid in rosters.keys() if vid not in set(test_ids) and vid not in set(val_ids)]
    assert len(train_ids) == 21 and len(val_ids) == 4 and len(test_ids) == 5

    train_players = {norm_name(p) for vid in train_ids for p in rosters[vid]["players"]}
    tv_players = {norm_name(p) for vid in (train_ids + val_ids) for p in rosters[vid]["players"]}

    def build_match_entry(vid: str) -> dict:
        r = audit[vid]
        info = rosters[vid]
        raw_p = info["players"]
        norm_p = [norm_name(p) for p in raw_p]
        fam_tr = sorted({p for p in norm_p if p in train_players})
        fam_tv = sorted({p for p in norm_p if p in tv_players})
        return {
            "id": vid,
            "date": r["date"],
            "year": int(r["date"][:4]),
            "tournament": "MCL #7" if "MCL #7" in r["title"] else ("MCL #8" if "MCL #8" in r["title"] else "MCL #9"),
            "src": r["src"],
            "title": r["title"],
            "active_min": r["active_min"],
            "total_min": r["total_min"],
            "scale": r["scale"],
            "half_scores": info["half_scores"],
            "exploratory": info["exploratory"],
            "blowout": info["blowout"],
            "players_raw": raw_p,
            "players_norm": norm_p,
            "n_players": len(raw_p),
            "familiar_in_train_count": len(fam_tr),
            "familiar_in_train_pct": round(100.0 * len(fam_tr) / len(raw_p), 1),
            "familiar_in_train_val_count": len(fam_tv),
            "familiar_in_train_val_pct": round(100.0 * len(fam_tv) / len(raw_p), 1),
            "familiar_nicknames_vs_train_val": fam_tv,
        }

    train_entries = [build_match_entry(v) for v in train_ids]
    val_entries = [build_match_entry(v) for v in val_ids]
    test_entries = [build_match_entry(v) for v in test_ids]

    # Verify tournament homogeneity of val and test
    assert all(m["year"] == 2018 and m["tournament"] == "MCL #7" for m in val_entries)
    assert all(m["year"] == 2018 and m["tournament"] == "MCL #7" for m in test_entries)
    assert all(not m["exploratory"] and not m["blowout"] for m in val_entries + test_entries)

    val_unique = sorted({p for m in val_entries for p in m["players_norm"]})
    test_unique = sorted({p for m in test_entries for p in m["players_norm"]})

    out = {
        "version": "v3",
        "excluded_pov": v2["excluded_pov"],
        "exploratory_locked_out_of_val_and_test": v2["exploratory_locked_out_of_test"],
        "blowouts_locked_out_of_val_and_test": v2["blowouts_locked_out_of_test"],
        "qualitative_blowout_example": "xhB74xg1dLk",
        "qualitative_blowout_note": "Single diagnostic blowout in train for qualitative visual inspection only; never a statistical benchmark.",
        "val_tournament_matched_to_test": "MCL #7 (2018)",
        "changes_from_v2": "Moved NcgS1Iqrbf0 (2019, MCL #8) from val to train; moved a7caqNaM-CQ (2018, MCL #7) from train to val so val and test are 100% MCL #7 (2018).",
        "test_nickname_manual_audit": "verified_31_of_31_slots_zero_hidden_overlap",
        "train": {
            "count": len(train_entries),
            "active_min": round(sum(m["active_min"] for m in train_entries), 1),
            "total_min": round(sum(m["total_min"] for m in train_entries), 1),
            "unique_players": len(train_players),
            "matches": train_entries,
        },
        "val": {
            "count": len(val_entries),
            "active_min": round(sum(m["active_min"] for m in val_entries), 1),
            "total_min": round(sum(m["total_min"] for m in val_entries), 1),
            "unique_players": len(val_unique),
            "unique_familiar_in_train": len([p for p in val_unique if p in train_players]),
            "slot_familiar_in_train": sum(m["familiar_in_train_count"] for m in val_entries),
            "slot_total": sum(m["n_players"] for m in val_entries),
            "matches": val_entries,
        },
        "test": {
            "locked_until_final_eval": True,
            "count": len(test_entries),
            "active_min": round(sum(m["active_min"] for m in test_entries), 1),
            "total_min": round(sum(m["total_min"] for m in test_entries), 1),
            "unique_players": len(test_unique),
            "unique_familiar_in_train_val": len([p for p in test_unique if p in tv_players]),
            "unique_familiar_pct": round(100.0 * len([p for p in test_unique if p in tv_players]) / len(test_unique), 1),
            "slot_familiar_in_train_val": sum(m["familiar_in_train_val_count"] for m in test_entries),
            "slot_total": sum(m["n_players"] for m in test_entries),
            "matches": test_entries,
        },
    }

    os.makedirs("data", exist_ok=True)
    with open("data/splits_v3.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)

    print(f"train: {out['train']['count']} matches, {out['train']['active_min']}m active, {out['train']['unique_players']} unique players")
    print(f"val:   {out['val']['count']} matches, {out['val']['active_min']}m active, {out['val']['unique_players']} unique ({out['val']['unique_familiar_in_train']} fam), {out['val']['slot_familiar_in_train']}/{out['val']['slot_total']} slots fam")
    print(f"test:  {out['test']['count']} matches, {out['test']['active_min']}m active, {out['test']['unique_players']} unique ({out['test']['unique_familiar_in_train_val']} fam = {out['test']['unique_familiar_pct']}%), {out['test']['slot_familiar_in_train_val']}/{out['test']['slot_total']} slots fam")


if __name__ == "__main__":
    main()
