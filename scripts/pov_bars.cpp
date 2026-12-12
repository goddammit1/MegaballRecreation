// Decode local HUD candidates in 1920x1080 YUV420p. Input via ffmpeg stdout.
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <algorithm>
#include <vector>
using namespace std;
constexpr int W=1920,H=1080,N=W*H;
unsigned char frame[N*3/2];
int Y(int x,int y){return frame[y*W+x];}
int U(int x,int y){return frame[N+y/2*(W/2)+x/2];}
int V(int x,int y){return frame[N+N/4+y/2*(W/2)+x/2];}
struct Bar{int x,y,q;};
int quality(int x,int y){
 int q=0;
 for(int k=-24;k<=24;k+=2){
  int i=x+k;
  int dark=(Y(i,y-1)+Y(i,y)+Y(i,y+1))/3;
  q+=min(Y(i,y-3),Y(i,y+3))-dark;
 }
 for(int i:{x-27,x+27})q+=3*(Y(i,y)-Y(i+(x>i?4:-4),y));
 return q;
}
int main(int argc,char**argv){
 int f=argc>1?atoi(argv[1]):0;
 while(fread(frame,1,sizeof frame,stdin)==sizeof frame){
 vector<Bar> b;
 for(int y=15;y<H-95;y++){
  for(int x=70;x<W-70;x+=8){
   if(Y(x,y)>186 || Y(x,y-3)<165 || Y(x,y+3)<165) continue;
   if(Y(x+16,y-3)<161||Y(x+16,y+3)<161||Y(x-16,y-3)<161||Y(x-16,y+3)<161)continue;
   if(Y(x,y-3)+Y(x,y+3)-2*Y(x,y)<65 || Y(x+16,y-3)+Y(x+16,y+3)-2*Y(x+16,y)<64||Y(x-16,y-3)+Y(x-16,y+3)-2*Y(x-16,y)<64)continue;
   int q=quality(x,y);
   if(q<1090)continue;
   Bar best={x,y,q};
   for(int i=x-6;i<=x+6;i++){
    int r=quality(i,y);if(r>best.q)best={i,y,r};
   }
   if(best.q>1400)b.push_back(best);
  }
 }
 sort(b.begin(),b.end(),[](Bar a,Bar b){return a.q>b.q;});
 vector<Bar> seen;
 for(auto z:b){
  int x=z.x,y=z.y;
  bool dup=false;for(auto a:seen)if(abs(a.x-x)<35&&abs(a.y-y)<4)dup=true;
  if(dup)continue;
  seen.push_back(z);
  int blue=0,yellow=0,white=0,trail=0;
  for(int j=y+8;j<=y+92;j+=2)for(int i=x-60;i<=x+60;i+=2){
   int r=(i-x)*(i-x)+(j-y-40)*(j-y-40);
   if(r<42*42&&U(i,j)>155)blue++;
   if(r>31*31&&r<52*52){
    if(Y(i,j)>176&&U(i,j)<62&&V(i,j)>116)yellow++;
    if(Y(i,j)>210&&U(i,j)>102&&V(i,j)<151)white++;
   }
   if(r>46*46&&U(i,j)>163&&V(i,j)<111)trail++;
  }
  if(blue<45&&yellow<100)continue;
  printf("%d,%d,%d,%d,%d,%d,%d,%d,",f,x,y,z.q,blue,yellow,white,trail);
  for(int i=x-25;i<x+25;i++){
   int l=(Y(i,y-1)+Y(i,y)+Y(i,y+1))/3;
   int v=(V(i,y-1)+V(i,y)+V(i,y+1))/3;
   int u=(U(i,y-1)+U(i,y)+U(i,y+1))/3;
   putchar(v>156?'R':l>162?'W':l>85&&u<111?'G':l>85?'M':'.');
  }
  putchar('\n');
  if(seen.size()>=15)break;
 }
 if(f%500==0)fflush(stdout);
 f++;
 }
}
