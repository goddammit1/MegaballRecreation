import cv2, numpy as np, os, math

proj = r'C:\Users\goddammit\Desktop\MegaballRecreation'
vid_dir = os.path.join(proj, 'references', 'video')
out_proj = os.path.join(proj, 'references', 'frames', 'elmanzho')
out_brain = r'C:\Users\goddammit\.gemini\antigravity\brain\5d48dd1b-fd37-4c73-ad12-2df65f722efe\frames\elmanzho'
os.makedirs(out_proj, exist_ok=True)
os.makedirs(out_brain, exist_ok=True)

def save_both(name, img):
    cv2.imwrite(os.path.join(out_proj, name), img)
    cv2.imwrite(os.path.join(out_brain, name), img)

def grass_ratio(frame_small):
    hsv = cv2.cvtColor(frame_small, cv2.COLOR_BGR2HSV)
    g = (hsv[:,:,0] >= 34) & (hsv[:,:,0] <= 55) & (hsv[:,:,1] >= 75) & (hsv[:,:,2] >= 150)
    return float(g.mean())

def make_grid(items, cols=4, tile_w=480, tile_h=270):
    if not items:
        return None
    rows = math.ceil(len(items) / cols)
    blank = np.zeros((tile_h, tile_w, 3), dtype=np.uint8)
    grid_rows = []
    for r in range(rows):
        row_tiles = []
        for c in range(cols):
            idx = r * cols + c
            if idx < len(items):
                t_sec, tag, fr = items[idx]
                th = cv2.resize(fr, (tile_w, tile_h), interpolation=cv2.INTER_AREA)
                mm, ss = divmod(int(t_sec), 60)
                cv2.rectangle(th, (0, 0), (210, 28), (0, 0, 0), -1)
                cv2.putText(th, f'#{idx:02d} {mm:02d}:{ss:02d} {tag}', (6, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 255, 255), 1)
                row_tiles.append(th)
            else:
                row_tiles.append(blank)
        grid_rows.append(np.hstack(row_tiles))
    return np.vstack(grid_rows)

# 1. Craft video (33s) — sample every 2.5s
cap = cv2.VideoCapture(os.path.join(vid_dir, 'Ky-ac7U9Jf0.mp4'))
fps = cap.get(cv2.CAP_PROP_FPS)
n_tot = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
craft_items = []
for i, t in enumerate(np.arange(1.0, n_tot/fps - 0.5, 2.7)):
    cap.set(cv2.CAP_PROP_POS_FRAMES, int(t * fps))
    ok, fr = cap.read()
    if ok:
        craft_items.append((t, 'craft', fr))
        save_both(f'craft_{i:02d}_{int(t):02d}s.png', fr)
cap.release()
grid = make_grid(craft_items, cols=4)
if grid is not None:
    save_both('sheet_craft.png', grid)
print(f'Craft video: extracted {len(craft_items)} frames')

# 2. Ep1 (1b5aJt0Be88) and Ep2 (gWQGfvGPWBA) — scan every 2 seconds, pick ALL distinct menu/card screens + 4 POV gameplay frames!
for ep_name, vid_id in [('ep1', '1b5aJt0Be88'), ('ep2', 'gWQGfvGPWBA')]:
    cap = cv2.VideoCapture(os.path.join(vid_dir, f'{vid_id}.mp4'))
    fps = cap.get(cv2.CAP_PROP_FPS)
    n_tot = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    dur = n_tot / fps
    menu_frames = []
    pov_frames = []
    prev_menu_small = None

    for t in range(0, int(dur), 2):
        cap.set(cv2.CAP_PROP_POS_FRAMES, int(t * fps))
        ok, fr = cap.read()
        if not ok:
            continue
        sm = cv2.resize(fr, (320, 180), interpolation=cv2.INTER_AREA)
        gr = grass_ratio(sm)
        if gr < 0.25:
            # Menu / card / shop / lobby / post-match screen!
            # Keep if meaningfully different from previous saved menu frame
            if prev_menu_small is None or float(np.mean(np.abs(sm.astype(np.float32) - prev_menu_small.astype(np.float32)))) > 4.5:
                menu_frames.append((t, f'UI({int(gr*100)}%)', fr))
                prev_menu_small = sm
        elif gr > 0.35 and len(pov_frames) < 4:
            # Save a few spaced-out POV gameplay frames (every >= 90s)
            if not pov_frames or t - pov_frames[-1][0] >= 90:
                pov_frames.append((t, f'POV({int(gr*100)}%)', fr))

    cap.release()
    print(f'{ep_name} ({vid_id}, {dur:.0f}s): found {len(menu_frames)} distinct UI/menu frames + {len(pov_frames)} POV gameplay frames')

    # Save individual full-res PNGs (cap contact sheet at 24 evenly distributed if > 24, keep all key ones)
    if len(menu_frames) > 24:
        idxs = np.linspace(0, len(menu_frames)-1, 24, dtype=int)
        chosen_menus = [menu_frames[i] for i in idxs]
    else:
        chosen_menus = menu_frames

    for idx, (t, tag, fr) in enumerate(chosen_menus):
        mm, ss = divmod(int(t), 60)
        save_both(f'{ep_name}_ui_{idx:02d}_{mm:02d}m{ss:02d}s.png', fr)
    for idx, (t, tag, fr) in enumerate(pov_frames):
        mm, ss = divmod(int(t), 60)
        save_both(f'{ep_name}_pov_{idx:02d}_{mm:02d}m{ss:02d}s.png', fr)

    g_ui = make_grid(chosen_menus, cols=4)
    if g_ui is not None:
        save_both(f'sheet_{ep_name}_ui.png', g_ui)
    g_pov = make_grid(pov_frames, cols=4)
    if g_pov is not None:
        save_both(f'sheet_{ep_name}_pov.png', g_pov)
