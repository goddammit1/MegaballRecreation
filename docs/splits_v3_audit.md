# Audit & Freeze of `splits_v3`

## 1. Changes from `splits_v2` → `splits_v3`
- **Eliminated 2018 vs. 2019 tournament confounding between `val` and `test`**:
  - In `splits_v2`, `val` included `NcgS1Iqrbf0` (`2019-04-27`, MCL #8), whereas `test` was 100% MCL #7 (`2018-05-20` to `2018-06-29`, `MegaballTV_stream`).
  - In `splits_v3`, `NcgS1Iqrbf0` is moved to `train`, and `a7caqNaM-CQ` (`2018-06-17`, MCL #7 Play-Off 1/8, `Kolich Club vs Adventus`, 15.9 min active, `half_scores: ["1:0", "1:1", "3:1"]`, 2/6 familiar in `train`) is moved from `train` to `val`.
  - Both `val` (4 matches, 64.7 min active) and `test` (5 matches, 83.3 min active) are now **100% MCL #7 (2018), `MegaballTV_stream`**.
- **Exclusion & hygiene invariants**:
  - **3 POV videos** (`1b5aJt0Be88`, `gWQGfvGPWBA`, `Ky-ac7U9Jf0`): excluded from all splits.
  - **9 early/exploratory matches** (`Yn3ZQafecNY`, `OxAPrumLgkY`, `Anj6vIjSbNg`, `aoP_jv_S0hM`, `GujBr5cMQEc`, `-TPrdQPuiX8`, `X7OZm4o-oWM`, `lG7w3FIQiZc`, `9zrMUS3LhjE`): locked in `train` only.
  - **3 blowout matches** (`I92dx3zR8ZQ`, `xhB74xg1dLk`, `30r6Ei2puNg`): locked in `train` only; `xhB74xg1dLk` is designated strictly as a qualitative visual diagnostic example (never a statistical benchmark).
  - **All 6 matches from 2019** (MCL #8 and MCL #9): in `train` only.
  - **Locked test**: `test.locked_until_final_eval = true`. No tuning, QA overlays, or validation runs touch `test` until final evaluation.

## 2. Split Summary

| Split | Matches | Active Min | Tournament / Year | Players (Slots) | Familiar in `train` (or `train+val` for `test`) |
|---|---:|---:|---|---|---|
| `train` | 21 | 343.0 | MCL #7 (15) + MCL #8/#9 (6) | 100 unique | — |
| `val` | 4 | 64.7 | 100% MCL #7 (2018) | 28 slots (28 unique?) | 15/28 slots (53.6% familiar, 13 unseen slots) |
| `test` *(locked)* | 5 | 83.3 | 100% MCL #7 (2018) | 31 slots (21 unique) | 6/31 slots (19.4%), 6/21 unique (28.6%), **15/21 (71.4%) unseen** |

### `val` Matches (MCL #7, 2018)
| Match ID | Date | Half Scores | Familiar in `train` | Match |
|---|---|---|---:|---|
| `a7caqNaM-CQ` | 2018-06-17 | `1:0, 1:1, 3:1` | 2/6 (33.3%) | MCL #7 · Play-Off 1/8 · Kolich Club vs Adventus |
| `G94prpSaE2Y` | 2018-06-29 | `0:2, 1:2, 1:0` | 5/7 (71.4%) | MCL #7 · Play-Off 1/4 · Style Evil vs Argentina |
| `YIyscL4qv2Q` | 2018-06-02 | `1:4, 2:0, 3:4` | 4/8 (50.0%) | MCL #7 · 5 Tour · Butterflies vs Gunners |
| `9_DsZOhNrqU` | 2018-05-30 | `0:1, 0:1, 0:1` | 4/7 (57.1%) | MCL #7 · 4 Tour · FC Torino vs Dragon Age |

## 3. Manual Audit of All 31 `test` Nickname Slots
All 31 player slots across the 5 frozen `test` matches were visually verified against the native-resolution roster sheets (`scratch/match_audit/roster_sheets/sheet_{2,3,4,6}.png`) and cross-checked with Cyrillic/Latin transliteration + fuzzy string matching (`difflib.SequenceMatcher`) against all nicknames in `train + val`:

| Match ID | Roster Sheet | Raw Nickname | Normalized (`norm_name`) | In `train+val`? | Audit Notes |
|---|---|---|---|---|---|
| `Gre6JSomPSc` | `sheet_2` row 3 | `METALLICA` | `metallica` | No | Verified in `sheet_2` |
| `Gre6JSomPSc` | `sheet_2` row 3 | `SFC Derskij` | `sfc derskij` | No | Verified in `sheet_2` |
| `Gre6JSomPSc` | `sheet_2` row 3 | `Mr Dazz` | `mr dazz` | No | Distinct from `mr lipa`/`mr enigma` |
| `Gre6JSomPSc` | `sheet_2` row 3 | `Серхио Бускетс` | `серхио бускетс` | No | Verified in `sheet_2` |
| `Gre6JSomPSc` | `sheet_2` row 3 | `Marcel Desailly` | `marcel desailly` | No | Verified in `sheet_2` |
| `Gre6JSomPSc` | `sheet_2` row 3 | `Stanimal` | `stanimal` | No | Distinct from `StanisV` (`Style Evil`) |
| `gE16svI7m6I` | `sheet_3` row 2 | `Chavez` | `chavez` | No | Verified in `sheet_3` |
| `gE16svI7m6I` | `sheet_3` row 2 | `FroDo` | `frodo` | No | Verified in `sheet_3` |
| `gE16svI7m6I` | `sheet_3` row 2 | `RoOLeX` | `roolex` | No | Verified in `sheet_3` |
| `gE16svI7m6I` | `sheet_3` row 2 | `Danger` | `danger` | No | Verified in `sheet_3` |
| `gE16svI7m6I` | `sheet_3` row 2 | `Marcel Desailly` | `marcel desailly` | No | Verified in `sheet_3` |
| `gE16svI7m6I` | `sheet_3` row 2 | `Stanimal` | `stanimal` | No | Verified in `sheet_3` |
| `gE16svI7m6I` | `sheet_3` row 2 | `Серхио Бускетс` | `серхио бускетс` | No | Verified in `sheet_3` |
| `8SMc-c1qrlk` | `sheet_4` row 2 | `Рональдинио` | `роналдинио` | **Yes** | Unified with `Ronaldinho`/`Рональдинио` in `train` |
| `8SMc-c1qrlk` | `sheet_4` row 2 | `Pavlov` | `pavlov` | **Yes** | In `train` (`xhB74xg1dLk`, `hkaTcddBk10`) |
| `8SMc-c1qrlk` | `sheet_4` row 2 | `WildVoron` | `wildvoron` | **Yes** | In `train` & `val` |
| `8SMc-c1qrlk` | `sheet_4` row 2 | `ZeUs` | `zeus` | No | Verified in `sheet_4` |
| `8SMc-c1qrlk` | `sheet_4` row 2 | `Marcel Desailly` | `marcel desailly` | No | Verified in `sheet_4` |
| `8SMc-c1qrlk` | `sheet_4` row 2 | `Stanimal` | `stanimal` | No | Verified in `sheet_4` |
| `PK2XPXGkhEg` | `sheet_6` row 4 | `JokerZ` | `jokerz` | **Yes** | In `train` (`KDZOpyrh4lY`) |
| `PK2XPXGkhEg` | `sheet_6` row 4 | `KaRaTeL` | `karatel` | **Yes** | Unified with `КаРаТеL` (`OxAPrumLgkY`) |
| `PK2XPXGkhEg` | `sheet_6` row 4 | `Трава` | `трава` | **Yes** | In `train` (`KDZOpyrh4lY`) |
| `PK2XPXGkhEg` | `sheet_6` row 4 | `z0nG` | `z0ng` | No | Verified in `sheet_6` |
| `PK2XPXGkhEg` | `sheet_6` row 4 | `KenZeY` | `kenzey` | No | Distinct from `kenzzz` (MCL #9 2019, blue octopus) |
| `PK2XPXGkhEg` | `sheet_6` row 4 | `Kqucki` | `kqucki` | No | Verified in `sheet_6` |
| `DGKpwKw6IpI` | `sheet_6` row 5 | `нагибашка` | `нагибашка` | No | Distinct from `ЗаGiBat0r` (different clan/player) |
| `DGKpwKw6IpI` | `sheet_6` row 5 | `FroDo` | `frodo` | No | Verified in `sheet_6` |
| `DGKpwKw6IpI` | `sheet_6` row 5 | `Chavez` | `chavez` | No | Verified in `sheet_6` |
| `DGKpwKw6IpI` | `sheet_6` row 5 | `z0nG` | `z0ng` | No | Verified in `sheet_6` |
| `DGKpwKw6IpI` | `sheet_6` row 5 | `Kqucki` | `kqucki` | No | Verified in `sheet_6` |
| `DGKpwKw6IpI` | `sheet_6` row 5 | `KenZeY` | `kenzey` | No | Verified in `sheet_6` |

**Audit Conclusion**: All 31/31 `test` nickname slots are accurately read and normalized, with **0 hidden alias leaks**. Exactly **15/21 unique players (71.4%)** and **25/31 slots (80.6%)** in `test` never appear in `train + val`.
