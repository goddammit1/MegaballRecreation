"""Paired sensitivity to removing one scored event. Does not recalibrate."""
from control_data import D,np,pd
def summarize(table,stage,weight):
    for kind,g in table.groupby('kind'):
        mat=g.pivot(index='frame',columns='law',values='rmse')
        weights=g.groupby('frame').n.first().values if weight else np.ones(len(mat))
        def rms(law,omit=None):
            use=mat.index!=omit
            return np.sqrt(np.average(mat[law].values[use]**2,weights=weights[use]))
        for law in mat:
            diff=[rms(law,i)-rms('v1',i) for i in mat.index]
            yield dict(stage=stage,kind=kind,law=law,n=len(mat),rmse=rms(law),
              v1_wins=(mat.v1<mat[law]).sum(),delta=rms(law)-rms('v1'),
              delta_min=min(diff),delta_max=max(diff))
if __name__=='__main__':
    a=pd.read_csv(D/'drive_calibration.csv').query("method=='trap' and clock=='adjusted'")
    b=pd.read_csv(D/'drive_comparison.csv').query("method=='trap' and snap and hidden")
    df=pd.DataFrame([*summarize(a,'timing_fit',True),*summarize(b,'hidden_center',False)])
    df.to_csv(D/'drive_summary.csv',index=False)
    print(df.round(3).to_string(index=False))
