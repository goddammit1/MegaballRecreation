import cv2, os, numpy as np

vid = r'C:\Users\goddammit\Desktop\MegaballRecreation\references\video\1b5aJt0Be88.mp4'
out_b = r'C:\Users\goddammit\.gemini\antigravity\brain\5d48dd1b-fd37-4c73-ad12-2df65f722efe\frames\elmanzho'
out_p = r'C:\Users\goddammit\Desktop\MegaballRecreation\references\frames\elmanzho'

cap = cv2.VideoCapture(vid)
fps = cap.get(cv2.CAP_PROP_FPS)

# Extract 8 frames during active play (01:05 .. 01:19 every 2s) and also 6 consecutive frames at 01:12 to inspect HUD rings & mouse cursor!
tiles = []
for t in [55, 62, 70, 78, 86, 95, 105, 115]:
    cap.set(cv2.CAP_PROP_POS_FRAMES, int(t * fps))
    ok, fr = cap.read()
    if ok:
        th = cv2.resize(fr, (480, 270), interpolation=cv2.INTER_AREA)
        mm, ss = divmod(t, 60)
        cv2.rectangle(th, (0, 0), (110, 24), (0, 0, 0), -1)
        cv2.putText(th, f'{mm:02d}:{ss:02d}', (6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 255, 255), 1)
        tiles.append(th)

grid = np.vstack([np.hstack(tiles[:4]), np.hstack(tiles[4:8])])
cv2.imwrite(os.path.join(out_b, 'pov_action_grid.png'), grid)
cv2.imwrite(os.path.join(out_p, 'pov_action_grid.png'), grid)

# Also save zoomed 300x300 crops around ElManzho's player (blue player with white stamina arc / yellow ring) across 4 moments!
# Find frames where ElManzho (wearing Mexican sombrero / Мегабол cap) has depleted stamina or yellow ring or ball!
# Let's grab full-res frame at t=70s and t=105s and also inspect Ep2 (Ibrahimovic) at t=60s!
cap.set(cv2.CAP_PROP_POS_FRAMES, int(70 * fps))
ok, fr70 = cap.read()
if ok:
    cv2.imwrite(os.path.join(out_b, 'ep1_pov_t70.png'), fr70)
    cv2.imwrite(os.path.join(out_p, 'ep1_pov_t70.png'), fr70)
cap.release()

# Also check Ep2 (gWQGfvGPWBA.mp4) at t=60s, 90s, 120s for Ibrahimovic POV gameplay & HUD!
cap2 = cv2.VideoCapture(r'C:\Users\goddammit\Desktop\MegaballRecreation\references\video\gWQGfvGPWBA.mp4')
fps2 = cap2.get(cv2.CAP_PROP_FPS)
t2s = []
for t in [40, 75, 110, 145]:
    cap2.set(cv2.CAP_PROP_POS_FRAMES, int(t * fps2))
    ok, fr = cap2.read()
    if ok:
        th = cv2.resize(fr, (480, 270), interpolation=cv2.INTER_AREA)
        mm, ss = divmod(t, 60)
        cv2.rectangle(th, (0, 0), (110, 24), (0, 0, 0), -1)
        cv2.putText(th, f'Ep2 {mm:02d}:{ss:02d}', (6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 255, 255), 1)
        t2s.append(th)
        if t == 75:
            cv2.imwrite(os.path.join(out_b, 'ep2_pov_t75.png'), fr)
            cv2.imwrite(os.path.join(out_p, 'ep2_pov_t75.png'), fr)
cap2.release()
if len(t2s) == 4:
    g2 = np.hstack(t2s)
    cv2.imwrite(os.path.join(out_b, 'ep2_pov_strip.png'), g2)
    cv2.imwrite(os.path.join(out_p, 'ep2_pov_strip.png'), g2)

print('Done POV inspection frames')
