import cv2, numpy as np, json, os
from pathlib import Path

root = Path(__file__).resolve().parents[1]
out_dir = root / 'references' / 'frames'
img_clean = cv2.imread(os.path.join(out_dir, 'frame_05_03m00s.png'))
img_kickoff = cv2.imread(os.path.join(out_dir, 'frame_01_00m20s.png'))
H, W = img_clean.shape[:2]

# 1. Detect white field lines on clean gameplay frame (high B,G,R >= 225)
white = (img_clean[:,:,0] > 225) & (img_clean[:,:,1] > 225) & (img_clean[:,:,2] > 225)

# Top & bottom horizontal white border lines
row_w = white[:, 400:1500].sum(axis=1)
top_ys = np.where(row_w[:150] > 800)[0]
bot_ys = np.where(row_w[750:] > 800)[0] + 750
y_top = float(np.mean(top_ys))
y_bot = float(np.mean(bot_ys))
line_thick_h = len(top_ys)

# Left, center, right vertical white lines
col_w = white[100:800, :].sum(axis=0)
left_xs = np.where(col_w[:300] > 400)[0]
center_xs = np.where(col_w[800:1120] > 400)[0] + 800
right_xs = np.where(col_w[1600:] > 400)[0] + 1600
x_left = float(np.mean(left_xs))
x_center = float(np.mean(center_xs))
x_right = float(np.mean(right_xs))
line_thick_v = len(center_xs)

# Penalty box (white)
pen_col_l = white[220:680, int(x_left)+80:int(x_left)+450].sum(axis=0)
pen_l_xs = np.where(pen_col_l > 300)[0] + int(x_left) + 80
pen_x_l = float(np.mean(pen_l_xs))

pen_col_r = white[220:680, int(x_right)-450:int(x_right)-80].sum(axis=0)
pen_r_xs = np.where(pen_col_r > 300)[0] + int(x_right) - 450
pen_x_r = float(np.mean(pen_r_xs))

pen_row_l = white[:, int(x_left)+15:int(pen_x_l)-10].sum(axis=1)
pen_ys_top = np.where(pen_row_l[150:350] > (pen_x_l - x_left)*0.7)[0] + 150
pen_ys_bot = np.where(pen_row_l[550:800] > (pen_x_l - x_left)*0.7)[0] + 550
pen_y_top = float(np.mean(pen_ys_top))
pen_y_bot = float(np.mean(pen_ys_bot))

# Colored goalkeeper box (blue left, red right)
blue_mask = (img_clean[:,:,0] > 180) & (img_clean[:,:,1] > 110) & (img_clean[:,:,2] < 70)
by, bx = np.where(blue_mask[250:650, int(x_left)+5:int(pen_x_l)-5])
gk_l_x_max = int(x_left) + 5 + int(np.max(bx))
gk_l_y_min = 250 + int(np.min(by))
gk_l_y_max = 250 + int(np.max(by))

red_mask = (img_clean[:,:,2] > 200) & (img_clean[:,:,1] < 60) & (img_clean[:,:,0] < 60)
ry, rx = np.where(red_mask[250:650, int(pen_x_r)+5:int(x_right)-5])
gk_r_x_min = int(pen_x_r) + 5 + int(np.min(rx))
gk_r_y_min = 250 + int(np.min(ry))
gk_r_y_max = 250 + int(np.max(ry))

# Center circle radius
y_mid = (y_top + y_bot) / 2.0
row_mid = white[int(round(y_mid)), :]
cc_left = np.where(row_mid[int(x_center)-250:int(x_center)-50])[0] + int(x_center) - 250
cc_right = np.where(row_mid[int(x_center)+50:int(x_center)+250])[0] + int(x_center) + 50
cc_r = (np.mean(cc_right) - np.mean(cc_left)) / 2.0

# Grass stripes: sample green channel along horizontal line y = y_top + 60
strip_y = int(y_top) + 60
g_prof = img_clean[strip_y, int(x_left)+10:int(x_right)-10, 1].astype(float)
# Smooth and find transitions between light and dark grass
g_med = np.median(g_prof)
is_light = g_prof > g_med
transitions = np.where(np.diff(is_light.astype(int)) != 0)[0]
# Filter out center line / small artifacts (min gap 50px)
stripe_edges = [0]
for t in transitions:
    if t - stripe_edges[-1] > 60:
        stripe_edges.append(int(t))
stripe_edges.append(len(g_prof))
stripe_widths = np.diff(stripe_edges)

# Ball at center of frame_01
cx_i, cy_i = int(round(x_center)), int(round(y_mid))
ball_crop = img_kickoff[cy_i-30:cy_i+30, cx_i-30:cx_i+30]
dark_ball = cv2.cvtColor(ball_crop, cv2.COLOR_BGR2GRAY) < 85
dy, dx = np.where(dark_ball)
ball_cx = cx_i - 30 + (dx.min() + dx.max()) / 2.0
ball_cy = cy_i - 30 + (dy.min() + dy.max()) / 2.0
ball_diam_x = int(dx.max() - dx.min() + 1)
ball_diam_y = int(dy.max() - dy.min() + 1)
ball_r = (ball_diam_x + ball_diam_y) / 4.0

# Players on kickoff frame (frame_01) - all 6 are cleanly separated on green grass!
# Detect exact outer circle of each player by finding non-grass pixels inside 6 expected bounding boxes or via connected components of non-grass (excluding white lines)
hsv_k = cv2.cvtColor(img_kickoff, cv2.COLOR_BGR2HSV)
# Background grass is H in [35..52], S in [80..180], V in [180..255]
is_grass = (hsv_k[:,:,0] >= 34) & (hsv_k[:,:,0] <= 54) & (hsv_k[:,:,1] >= 75) & (hsv_k[:,:,2] >= 170)
is_white = (img_kickoff[:,:,0] > 225) & (img_kickoff[:,:,1] > 225) & (img_kickoff[:,:,2] > 225)
fg = (~is_grass) & (~is_white)

# Restrict to central kickoff zone (x: 600..1300, y: 200..700)
roi_fg = fg[200:700, 600:1300].astype(np.uint8)
# Remove tiny text/speckles with morphological opening/closing
k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
k5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
# Measure ring directly using blue/red ring colors on kickoff frame!
red_ring = ((hsv_k[200:700, 600:1300, 0] < 12) | (hsv_k[200:700, 600:1300, 0] > 168)) & (hsv_k[200:700, 600:1300, 1] > 130) & (hsv_k[200:700, 600:1300, 2] > 100)
blue_ring = (hsv_k[200:700, 600:1300, 0] >= 92) & (hsv_k[200:700, 600:1300, 0] <= 118) & (hsv_k[200:700, 600:1300, 1] > 110) & (hsv_k[200:700, 600:1300, 2] > 100)

players = []
for team, mask in [('blue', blue_ring), ('red', red_ring)]:
    closed = cv2.morphologyEx(mask.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
    num, labels, stats, centroids = cv2.connectedComponentsWithStats(closed)
    for idx in range(1, num):
        bw = stats[idx, cv2.CC_STAT_WIDTH]
        bh = stats[idx, cv2.CC_STAT_HEIGHT]
        if 45 <= bw <= 95 and 45 <= bh <= 95:
            x0 = 600 + stats[idx, cv2.CC_STAT_LEFT]
            y0 = 200 + stats[idx, cv2.CC_STAT_TOP]
            players.append({
                'team': team,
                'cx': round(x0 + bw/2.0, 1),
                'cy': round(y0 + bh/2.0, 1),
                'w': int(bw), 'h': int(bh),
                'r_est': round((bw+bh)/4.0, 2)
            })

# Save zoomed crops for visual inspection
cv2.imwrite(os.path.join(out_dir, 'zoom_ball.png'), cv2.resize(ball_crop, (240, 240), interpolation=cv2.INTER_NEAREST))
if players:
    # Take a red player (clean ring, no avatar sticking out)
    rp = [p for p in players if p['team'] == 'red'][0]
    pcx, pcy = int(rp['cx']), int(rp['cy'])
    pcrop = img_kickoff[pcy-50:pcy+50, pcx-50:pcx+50]
    cv2.imwrite(os.path.join(out_dir, 'zoom_player.png'), cv2.resize(pcrop, (300, 300), interpolation=cv2.INTER_NEAREST))

goal_crop = img_clean[int(pen_y_top)-40:int(pen_y_bot)+40, 0:int(x_left)+80]
# Draw horizontal ruler ticks every 20px on a copy of goal_crop to inspect exact post y-coords!
goal_vis = goal_crop.copy()
y_off = int(pen_y_top) - 40
for gy in range(y_off, int(pen_y_bot)+40, 20):
    ry = gy - y_off
    cv2.line(goal_vis, (0, ry), (20, ry), (0, 255, 255), 1)
    if gy % 40 == 0:
        cv2.putText(goal_vis, str(gy), (22, ry+4), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (0, 255, 255), 1)
cv2.line(goal_vis, (int(round(x_left)), 0), (int(round(x_left)), goal_vis.shape[0]), (255, 0, 255), 1)
cv2.imwrite(os.path.join(out_dir, 'zoom_left_goal.png'), goal_vis)

# Annotated overlay on kickoff frame
ov = img_kickoff.copy()
cv2.rectangle(ov, (int(round(x_left)), int(round(y_top))), (int(round(x_right)), int(round(y_bot))), (255, 0, 255), 2)
cv2.rectangle(ov, (int(round(x_left)), int(round(pen_y_top))), (int(round(pen_x_l)), int(round(pen_y_bot))), (0, 255, 255), 2)
cv2.rectangle(ov, (int(round(x_left)), gk_l_y_min), (gk_l_x_max, gk_l_y_max), (255, 255, 0), 2)
cv2.circle(ov, (int(round(ball_cx)), int(round(ball_cy))), int(round(ball_r)), (0, 0, 255), 2)
cv2.circle(ov, (int(round(x_center)), int(round(y_mid))), int(round(cc_r)), (255, 0, 255), 2)
for p in players:
    cv2.circle(ov, (int(round(p['cx'])), int(round(p['cy']))), int(round(p['r_est'])), (0, 255, 0), 2)
cv2.imwrite(os.path.join(out_dir, 'geometry_overlay.png'), ov)

field_w = x_right - x_left
field_h = y_bot - y_top
res = {
    'frame_size': [W, H],
    'field': {
        'x_left': round(x_left, 1), 'x_right': round(x_right, 1), 'x_center': round(x_center, 1),
        'y_top': round(y_top, 1), 'y_bot': round(y_bot, 1), 'y_mid': round(y_mid, 1),
        'width_px': round(field_w, 1), 'height_px': round(field_h, 1),
        'aspect_W_over_H': round(field_w / field_h, 4),
        'line_thickness_px': [line_thick_h, line_thick_v],
        'center_circle_r_px': round(cc_r, 1),
        'center_circle_r_over_H': round(cc_r / field_h, 4),
        'grass_stripes_count': len(stripe_widths),
        'grass_stripe_widths_px': [int(x) for x in stripe_widths],
    },
    'penalty_box': {
        'depth_px_left': round(pen_x_l - x_left, 1),
        'depth_px_right': round(x_right - pen_x_r, 1),
        'height_px': round(pen_y_bot - pen_y_top, 1),
        'y_top': round(pen_y_top, 1), 'y_bot': round(pen_y_bot, 1),
    },
    'gk_colored_box': {
        'left_depth_px': round(gk_l_x_max - x_left, 1),
        'left_height_px': gk_l_y_max - gk_l_y_min,
        'left_y_range': [gk_l_y_min, gk_l_y_max],
        'right_depth_px': round(x_right - gk_r_x_min, 1),
        'right_height_px': gk_r_y_max - gk_r_y_min,
        'right_y_range': [gk_r_y_min, gk_r_y_max],
    },
    'ball': {
        'cx': round(ball_cx, 1), 'cy': round(ball_cy, 1),
        'diam_px': [ball_diam_x, ball_diam_y],
        'radius_px': round(ball_r, 2),
        'radius_over_field_H': round(ball_r / field_h, 5),
    },
    'players_detected': players,
}
print(json.dumps(res, indent=2, ensure_ascii=False))
with open(root / 'data' / 'geometry.json', 'w', encoding='utf-8') as f:
    json.dump(res, f, indent=2, ensure_ascii=False)
