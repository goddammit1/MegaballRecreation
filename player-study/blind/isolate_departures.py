"""Compare matched departures in player coordinates, keeping event selection fixed."""
from departures import departures,here,simulate
import numpy as np,json,csv,base64,gzip

def paired(game):
    raw,smooth=game['balls']
    players=game['players']
    frames=list(simulate([[b,*p] for b,p in zip(raw,players,strict=True)]))
    for row in departures(frames,False):
        t=row[0]
        j=min(range(6),key=lambda j: np.hypot(*frames[t][3][j][:2]))
        ps=np.array([p[j][:2] for p in players[t-5:t+6]])
        for label,ball in [('raw',raw),('smooth',smooth)]:
            p=(np.array(ball[t-5:t+6])-ps)/100
            pre=(p[5]-p[2])/3
            post=(p[8]-p[5])/3
            peak=np.linalg.norm(np.diff(p,n=2,axis=0)[3:6],axis=1).max()
            values=np.round([np.linalg.norm(pre),np.linalg.norm(post),np.linalg.norm(post-pre),peak],2)
            if label=='raw':assert np.allclose(values,row[2:6],atol=.011)
            yield label,values

if __name__=='__main__':
    src=(here/'Isolate.html').read_text(encoding='utf8')
    clips=json.loads(gzip.decompress(base64.b64decode(src.split("atob('")[1].split("'")[0])))
    tracks=json.loads((here/'control_tracks.json').read_text())
    groups={'video':[r[2:6]for frames in tracks.values()for r in departures(frames,True)]}
    for clip in clips:
        for mode,game in clip['games'].items():
            for label,values in paired(game):
                groups.setdefault(mode+'_'+label,[]).append(values)
    with open(here/'isolate_departures.csv','w',newline='')as f:
        out=csv.writer(f,lineterminator='\n')
        out.writerow(['group','count','pre','post','delta','peak'])
        for key,rows in groups.items():
            out.writerow([key,len(rows),*np.round(np.median(rows,axis=0),3)])
