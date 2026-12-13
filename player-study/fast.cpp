// Quarter-scale search for coloured annuli. Return local seeds only.
#include <cmath>
#include <algorithm>
#include <vector>
struct Hit {int x,y,s;};
extern "C" int seeds(unsigned char* im,int* dest,float radius){
 const int w=480,h=270;
 short a[w*h];int offsets[32],outer[32];
 for(int i=0;i<32;i++){
   double t=i*M_PI/16;
   auto off=[&](float r){return int(round(sin(t)*r))*w+int(round(cos(t)*r));};
   offsets[i]=off((radius-3.5)/4);outer[i]=off((radius+4)/4);
 }
 for(int y=0;y<h;y++)for(int x=0;x<w;x++){
   auto p=im+((4*y+2)*1920+4*x+2)*3;
   a[y*w+x]=int(p[2])-int(p[0]);
 }
 std::vector<Hit> hits;
 for(int y=11;y<h-11;y++)for(int x=11;x<w-11;x++){
   auto p=a+y*w+x;
   int red=0,blue=0;
   for(int i=0;i<32;i+=4){int v=p[offsets[i]];red+=v>85;blue+=v< -70;}
   if(std::max(red,blue)<3)continue;
   int k=red>blue?1:-1,s=0;
   for(int i=0;i<32;i++){
     int v=k*p[offsets[i]];
     s+=(v>65 && v-k*p[outer[i]]>55);
   }
   if(s>=12)hits.push_back({x*4+2,y*4+2,k*s});
 }
 std::sort(hits.begin(),hits.end(),[](Hit i,Hit j){return abs(i.s)>abs(j.s);});
 int n=0;
 for(auto h:hits){
   bool ok=true;
   for(int j=0;j<n;j++)if(std::hypot(h.x-dest[3*j],h.y-dest[3*j+1])<48)ok=false;
   if(ok){dest[n*3]=h.x;dest[n*3+1]=h.y;dest[n*3+2]=h.s;if(++n==14)break;}
 }
 return n;
}
