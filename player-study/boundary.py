import csv,math
from pathlib import Path
cam={int(n):(float(x),float(y)) for n,x,y in csv.reader(open('camera.csv'))}
def margin(row):
 n=row[0]
 if n not in cam:return -1
 x,y=cam[n]
 return min(min(814.75-abs(row[k]-x),405.25-abs(row[k+1]-y)) for k in (7,9))
def setting(video,near):
 if not video.startswith('Yn'):return 'unregistered'
 m=[margin(r) for r in near if r[0] in cam]
 if not m or len(m)<len(near)*.7:return 'unknown'
 return 'edge' if min(m)<65 else 'interior'
