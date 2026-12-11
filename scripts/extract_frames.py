import cv2, os, numpy as np
from pathlib import Path

root = Path(__file__).resolve().parents[1]
video_path = str(root / 'references' / 'video' / 'Yn3ZQafecNY.mp4')
out_dir = root / 'references' / 'frames'
os.makedirs(out_dir, exist_ok=True)

cap = cv2.VideoCapture(video_path)
fps = cap.get(cv2.CAP_PROP_FPS)
total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
dur = total_frames / fps if fps else 0
print(f'Video: {w}x{h} @ {fps:.3f} fps, {total_frames} frames ({dur:.1f}s)')

# 1. Extract 16 evenly spaced frames for a 4x4 contact sheet + individual PNGs
timestamps = [5, 20, 45, 75, 120, 180, 240, 300, 360, 420, 480, 540, 600, 650, 685, 700]
tiles = []
for i, t in enumerate(timestamps):
    fidx = min(int(t * fps), total_frames - 1)
    cap.set(cv2.CAP_PROP_POS_FRAMES, fidx)
    ok, frame = cap.read()
    if not ok:
        continue
    # Save full-res PNG
    mm, ss = divmod(t, 60)
    fname = os.path.join(out_dir, f'frame_{i:02d}_{mm:02d}m{ss:02d}s.png')
    cv2.imwrite(fname, frame)
    # Create thumbnail for contact sheet
    thumb = cv2.resize(frame, (480, 270), interpolation=cv2.INTER_AREA)
    cv2.rectangle(thumb, (4, 4), (135, 34), (0, 0, 0), -1)
    cv2.putText(thumb, f'#{i:02d} {mm:02d}:{ss:02d}', (10, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 255, 255), 2)
    tiles.append(thumb)

# Assemble 4x4 grid (1920x1080)
rows = [np.hstack(tiles[r*4:(r+1)*4]) for r in range(4)]
sheet = np.vstack(rows)
sheet_path = os.path.join(out_dir, 'contact_sheet_overview.png')
cv2.imwrite(sheet_path, sheet)
print('Saved contact sheet:', sheet_path)

cap.release()
