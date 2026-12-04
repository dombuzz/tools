// Zufallshintergründe aus einer Zahl: /random und «?Zahl» auf allen Seiten mit Hintergrund (shader.js lädt diese Datei bei Bedarf).
// VERSION 2 (4.12.2026): 20 Strukturen, als Zugabe nur Sterne oder Glitzer. Dieselbe Zahl muss immer dasselbe Bild ergeben
// (verschickte Links, gemerkte Favoriten): Aussehen nicht mehr ändern. Zahlen in V1 behalten das Bild der ersten Version.
(function () {
  if (window.dbzGen) return;
var PAL=[['Rendida dal sulegl','2b1055','7b2d8e','e8456b','ff9f45','ffd86b'],['Laguna','062a3a','0f6b73','27b4a6','a6e3c8','f2e8c9'],['Onns 70','3a1d0f','b3361f','ee7b23','f6b52e','f4e3b2'],['Notg','070a1c','1b2a6b','4b4fb8','9a6be0','f0a8d8'],['Prada da muntogna','1d3326','3f6b3a','8fae4a','e6d36a','f4efe0'],['Glatsch','0e1b2e','2f5d8a','6fa8cf','bfe0ee','ffffff'],['Neon','120426','d9387f','6c3ad6','2bb8c4','e6df8a'],['Terracotta','3b2420','a4533c','d98c5f','e9c4a0','7f9a8a'],['Pastel','b8a9d9','f3b6c2','fbd9b3','fdf1d6','a8d8cf'],['Corall RTR','17171c','7a1f33','ff4d64','ff9a8b','f7ece8'],['Stampa','16191f','e63946','f1faee','3a7ca5','ffb703'],['Mistgel ed aur','10140f','2f4030','6d7b45','c9a23f','efe0b0'],['Bagas','230a2e','5c1a5e','a3246f','e0567a','f7b267'],['Grisch e signal','202226','4a4e57','8d929c','d9dbe0','ff5a1f']];
var V1={'181655038':1,'33':1};
var FN=['Colurs fluentas','Bindels undegiants','Rintgs','Cellas','Buglias che sa maschaidan','Lingias entortigliadas','Rasadas da culms','Raster da puncts','Spirala','Undas che s’inscuntran','Guttas sin l’aua','Marmel','Glisch dal nord','Glischettas','Favs d’avieuls','Triangels','Cubs','Mosaic','Tessanda','Stgaglias'];
var SN=['lom','en surfatschas','sco lingias','glischant'];
function rng(str){var h=2166136261;for(var i=0;i<str.length;i++){h^=str.charCodeAt(i);h=Math.imul(h,16777619);}var a=h>>>0;return function(){a=a+0x6D2B79F5|0;var t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
function hsl(c,dh,ds){var r=c[0],g=c[1],b=c[2],mx=Math.max(r,g,b),mn=Math.min(r,g,b),l=(mx+mn)/2,d=mx-mn,h=0,s=0;if(d){s=d/(1-Math.abs(2*l-1));h=mx===r?((g-b)/d+6)%6:mx===g?(b-r)/d+2:(r-g)/d+4;h/=6;}h=(h+dh+1)%1;s=Math.min(1,s*ds);var C=(1-Math.abs(2*l-1))*s,X=C*(1-Math.abs((h*6)%2-1)),m=l-C/2,k=Math.floor(h*6)%6;var v=[[C,X,0],[X,C,0],[0,C,X],[0,X,C],[X,0,C],[C,0,X]][k];return[v[0]+m,v[1]+m,v[2]+m];}
function recipe(seed){
 var v1=V1[seed]===1;
 var r=rng(seed),F=Math.floor(r()*(v1?8:20)),S=Math.floor(r()*4),pi=Math.floor(r()*PAL.length),dh=r()<.55?0:(r()-.5)*.5,ds=.82+r()*.22;
 if(F===6||F===7||F>=12)S=0;
 var cols=[];for(var i=1;i<6;i++){var x=PAL[pi][i];var c=[0,2,4].map(function(j){return parseInt(x.substr(j,2),16)/255});cols.push.apply(cols,hsl(c,dh,ds));}
 var sc=([1.1,1.4,1,1.15,1.45,.95,1,1][F]||(F===11?.75:1))*(.65+r()*.6);
 var upright=F===6||F===12; // Berge und Nordlicht stehen aufrecht
 var sym=r(),Y=upright?(sym<.2?1:0):(sym<.68?0:sym<.85?1:2);
 var ex=r(),E;
 if(v1){E=ex<.58?0:Math.floor(1+r()*3);if(Y===2&&E===3)E=0;}
 else E=ex<.55?0:ex<.8?2:4; // 2 = Sterne, 4 = Glitzer
 var A=[F,S,sc,.45+r()*1.1],B=[r(),r(),r(),r()],C=[F===1?(r()-.5)*.3:r(),Y,r(),.55+r()*.9],D=[r(),r(),(E+.5)/7,r()*400];
 var extra=E===2?' · cun stailas':E===4?' · cun glischur':'';
 var styled=!(F===6||F===7||F>=12);
 return{cols:new Float32Array(cols),A:A,B:B,C:C,D:D,text:FN[F]+(styled?' · '+SN[S]:'')+' · '+PAL[pi][0]+(dh?' (colur spustada)':'')+(Y===1?' · spievlà':Y===2?' · caleidoscop':'')+extra};
}
var FS=`#version 300 es
precision highp float;
precision highp int;
uniform vec2 uCss;uniform float uDpr,uTime,uLight,uThumb;
uniform vec3 uP[5];
uniform vec4 uA,uB,uC,uD;
uniform vec4 uW[32],uM; // Wasser: Wellenpunkte (x,y,Alter,Stärke) und Zeiger (x,y,Zug); ohne Bewegung alles 0
out vec4 o;
#define PI 3.14159265
float h21(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
vec2 h22(vec2 p){return vec2(h21(p),h21(p+19.19));}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+1.),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*vn(p);p=mat2(1.6,1.2,-1.2,1.6)*p;a*=.5;}return s/.9375;}
vec3 pal(float x){x=fract(x)*5.;int i=int(x);float f=smoothstep(0.,1.,fract(x));return mix(uP[i%5],uP[(i+1)%5],f);}
vec3 palI(float i){return uP[int(mod(i,5.))];}
// Struktur: gibt einen Wert und liefert in g eine Zusatzgrösse
float field(int F,vec2 p,float t,out float g){
 if(F==8){float r=length(p),a=atan(p.y,p.x);float arms=2.+floor(uB.y*5.);float n=fbm(p*1.1+t*.03);g=n;return .5+.42*sin(a*arms+log(r+.2)*(2.+uB.z*7.)-t*.35+n*uB.x*4.)+r*.22;}
 if(F==9){float s=0.;float f=4.+uB.y*6.;for(int i=0;i<3;i++){float k=float(i);vec2 h=h22(vec2(k,uB.w*70.));vec2 c=vec2(sin(t*(.04+.03*h.x)+h.y*20.),cos(t*(.03+.04*h.y)+h.x*20.))*1.1;s+=sin(length(p-c)*f-t*.5);}g=.5+s/6.;return .5+s*.27+(fbm(p)-.5)*uB.x*.3;}
 if(F==10){float s=0.;for(int i=0;i<7;i++){float k=float(i);float e=t*(.05+.03*h21(vec2(k,3.)))+h21(vec2(k,uB.w*40.));float ph=fract(e);vec2 c=(h22(vec2(floor(e)+k*17.,k+uB.y*9.))-.5)*vec2(2.6,3.4);float d=length(p-c)-ph*(1.4+uB.x);s+=sin(d*(15.+uB.z*10.))*exp(-d*d*22.)*(1.-ph);}g=.5+s;return .35+s*.55+fbm(p*.5+t*.02)*.45;}
 if(F==11){vec2 q=p+(vec2(fbm(p*1.1+t*.02),fbm(p*1.1+7.))-.5)*(1.4+uB.x*2.);float n=fbm(q*1.35);g=n;return abs(sin(q.x*(1.2+uB.y*2.2)+n*(3.+uB.z*4.)))*.85+n*.3;}

 g=0.;
 if(F==0){vec2 q=vec2(fbm(p*.8+t*.05),fbm(p*.8+5.2-t*.04));vec2 r=vec2(fbm(p+q*uB.x*2.5+1.7),fbm(p+q*uB.x*2.5+9.2+t*.03));g=r.y;return fbm(p*.7+r*(1.+uB.x*2.))*2.2-.6;}
 if(F==1){float w=fbm(p*.6+t*.04);g=w;return p.y*(.8+uB.y)+sin(p.x*(1.+uB.z*2.)+t*.25+w*3.)*(.15+.35*uB.x)+w*uB.x*1.4;}
 if(F==2){vec2 c1=vec2(sin(t*.07+uB.y*6.),cos(t*.05+uB.z*6.))*.8;vec2 c2=-c1.yx*1.2+vec2(uB.x-.5,.3);
  float d1=length(p-c1),d2=length(p-c2);float w=(fbm(p*1.3+t*.04)-.5)*uB.x*.6;g=step(d1,d2);return mix(d1+w,(d1-d2)*.9+w,step(.5,uB.w))*(1.3+uB.y)-t*.04;}
 if(F==3){vec2 q=p*(1.3+uB.y)+(fbm(p+t*.03)-.5)*uB.x;vec2 i=floor(q),f=fract(q);float a=9.,b=9.;vec2 id=vec2(0);
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 n=vec2(x,y);vec2 h=h22(i+n);vec2 r=n+.5+.38*sin(t*.15+h*6.28)-f;float d=dot(r,r);if(d<a){b=a;a=d;id=i+n;}else if(d<b)b=d;}
  g=sqrt(b)-sqrt(a);return h21(id)+sqrt(a)*uB.z*.5;}
 if(F==4){float s=0.,k=0.;for(int i=0;i<9;i++){float f=float(i);vec2 h=h22(vec2(f,uB.w*90.));vec2 c=vec2(sin(t*(.05+.06*h.x)+h.y*30.),cos(t*(.04+.05*h.y)+h.x*30.))*vec2(1.7,1.5);float w=(.12+.3*h21(h*7.))/(dot(p-c,p-c)+.12);s+=w;k+=w*f;}
  g=k/s/9.;return s*(.28+.24*uB.y)+(fbm(p*1.5)-.5)*uB.x*.5;}
 if(F==5){vec2 q=p*(1.4+uB.y*1.8)+vec2(t*.03,t*.02);vec2 i=floor(q),f=fract(q);if(h21(i+floor(uB.w*50.))<.5)f.x=1.-f.x;
  float d=min(abs(length(f)-.5),abs(length(f-1.)-.5));if(uB.z>.62)d=abs(f.x+f.y-1.)*.707;g=d;return d*(3.+uB.x*5.)+h21(i)*.15*step(.5,uB.z)+fbm(p*.5)*.4;}
 if(F==6){float lv=0.;float y=p.y;for(int i=0;i<6;i++){float f=float(i);float h=1.25-f*.46+(fbm(vec2(p.x*(.9+f*.12)+f*13.+t*.015*(1.+f*.3),f+uB.w*20.))-.5)*(.5+uB.x*.9)+sin(p.x*(1.+uB.y*3.)+f*2.+t*.1)*.12*uB.z;
   float m=smoothstep(h+.006,h-.006,y);lv=mix(lv,f+1.,m);g=mix(g,exp(-(h-y)*7.)*step(y,h),m);}return lv/6.;}
 /* 7: Punktraster, Grösse folgt dem Nebel */
 vec2 q=p*(5.+uB.y*6.);if(uB.z>.5)q.x+=.5*mod(floor(q.y),2.);vec2 i=floor(q),f=fract(q)-.5;vec2 c=(i+.5)/(5.+uB.y*6.);
 float n=fbm(c*.9+vec2(t*.07,-t*.04)+uB.x*fbm(c+t*.03));float r=smoothstep(.25,.8,n)*.62;float d=uB.w>.6?max(abs(f.x),abs(f.y)):length(f);g=smoothstep(r+.05,r-.05,d);return n*2.-.4;
}
// Strukturen mit eigener Färbung (12–19)
vec4 hexa(vec2 q){vec2 s=vec2(1.,1.7320508);vec2 a=mod(q,s)-s*.5,b=mod(q-s*.5,s)-s*.5;vec2 v=dot(a,a)<dot(b,b)?a:b;return vec4(v,q-v);}
vec3 direct(int F,vec2 p,float t){
 float k=floor(uD.x*5.);
 if(F==12){vec3 c=palI(k)*.16;for(int i=0;i<4;i++){float f=float(i);float yb=-1.15+f*.55+(fbm(vec2(p.x*(.7+uB.z*.8)+f*7.+uB.w*30.,t*.05+f))-.5)*1.5;float h=p.y-yb;
   float band=smoothstep(-.03,.07,h)*exp(-max(h,0.)*(1.7+uB.y*2.2));float st=.45+.55*vn(vec2(p.x*(9.+uB.x*20.)+f*31.+fbm(vec2(p.x*2.,t*.1+f))*5.,t*.12));c+=palI(k+1.+f)*band*st*.8;}return c;}
 if(F==13){vec3 c=mix(palI(k),palI(k+1.),clamp(p.y*.3+.5,0.,1.))*.34;for(int l=0;l<3;l++){float f=float(l);vec2 q=p*(1.5+uB.y*1.6+f*.8)+vec2(sin(t*.05+f)*.4,-t*(.025+.02*f))+f*5.3;vec2 i=floor(q),g=fract(q);
   for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 n=vec2(x,y);vec2 h=h22(i+n+uB.w*40.);float R=.16+.34*h21(h*9.);float d=length(n+h-g);float soft=.02+.16*uB.x+.05*f;
    float m=smoothstep(R+soft,R-soft,d)*(.7+.3*smoothstep(R*.55,R,d));c=mix(c,palI(k+1.+floor(h.x*4.))*1.08,m*(.22+.3*h.y)*step(.35,h21(h*3.)));}}return c;}
 if(F==14){vec2 q=p*(2.2+uB.y*3.)+(fbm(p+t*.03)-.5)*uB.x*.5;vec4 H=hexa(q);vec2 v=H.xy,id=H.zw;float e=.5-max(abs(v.x),dot(abs(v),vec2(.5,.8660254)));float h=h21(floor(id*10.+.5));
   float n=fbm(id*.22+vec2(t*.07,-t*.04));vec3 c=pal(n*(1.+uC.w)+uD.x+h*.14);c*=.82+.3*sin(t*.35+h*6.28)*uB.z+.18;c=mix(c,c*(.55+1.1*smoothstep(.0,.5,e)),step(.5,uB.w));return mix(palI(k)*.22,c,smoothstep(.025,.025+fwidth(q.x)*1.5,e));}
 if(F==15){vec2 q=p*(2.+uB.y*3.);q+=(vec2(fbm(p+t*.04),fbm(p+4.-t*.03))-.5)*uB.x*.6;vec2 s=vec2(q.x-q.y*.5773503,q.y*1.1547005);vec2 i=floor(s),g=fract(s);float up=step(1.,g.x+g.y);vec2 m=i+mix(vec2(.333),vec2(.667),up);
   float h=h21(i+up*.37+floor(uB.w*60.));float n=fbm(m*.2+vec2(t*.05,t*.03));vec3 c=pal(n*(1.2+uC.w)+uD.x+h*.22*uB.z);return c*(.86+.24*h+.08*sin(t*.4+h*30.));}
 if(F==16){vec2 q=p*(1.8+uB.y*2.6)+vec2(t*.02,t*.012);vec4 H=hexa(q);vec2 v=H.xy,id=H.zw;float h=h21(floor(id*10.+.5)+floor(uB.w*50.));float a=atan(v.x,v.y);
   float face=abs(a)<1.0471976?0.:a>0.?1.:2.;vec3 base=pal(uD.x+fbm(id*.18+t*.04)*(.6+uB.x)+step(.8,h)*.4);vec3 c=face<.5?base*1.18+.05:face<1.5?base*.78:base*.5;
   float e=.5-max(abs(v.x),dot(abs(v),vec2(.5,.8660254)));return mix(c*.6,c,smoothstep(.0,fwidth(q.x)*1.6,e));}
 if(F==17){vec2 q=p*(1.6+uB.y*2.)+vec2(0.,t*.025);vec2 i=floor(q),g=fract(q);float h=h21(i+floor(uB.w*80.));if(h<.35+uB.x*.4){q*=2.;i=floor(q);g=fract(q);h=h21(i+31.+floor(uB.w*80.));}
   vec2 h2=h22(i+h*7.);vec3 a=pal(uD.x+floor(h2.x*5.)/5.),b=pal(uD.x+floor(h2.x*5.+1.+floor(h2.y*3.))/5.);
   if(h2.y<.5)g.x=1.-g.x;if(fract(h*13.)<.5)g.y=1.-g.y;float w=fwidth(q.x)*1.3;float ty=floor(fract(h*29.)*4.);
   float d=ty<.5?length(g)-1.:ty<1.5?(g.x+g.y-1.)*.707:ty<2.5?length(g-.5)-.34:max(length(g-vec2(.5,0.))-.5,length(g-vec2(.5,1.))-2.);
   if(ty>2.5)d=min(length(g-vec2(.5,0.))-.5,length(g-vec2(.5,1.))-.5);
   vec3 c=mix(b,a,smoothstep(-w,w,d));return c*(.9+.2*fbm(i*.3+t*.08));}
 if(F==18){vec2 q=p*(3.+uB.y*4.);q+=vec2(sin(q.y*.7+t*.3),sin(q.x*.6-t*.25))*(.08+.3*uB.x);vec2 i=floor(q),g=fract(q)-.5;float W=.36+.1*uB.z;float over=mod(i.x+i.y,2.);float w=fwidth(q.x)*1.2;
   vec3 hc=pal(uD.x+floor(h21(vec2(i.y,3.+floor(uB.w*30.)))*5.)/5.),vc=pal(uD.x+.4+floor(h21(vec2(i.x,9.))*5.)/5.);
   float mh=smoothstep(W+w,W-w,abs(g.y)),mv=smoothstep(W+w,W-w,abs(g.x));vec3 H=hc*(1.1-1.1*g.y*g.y)*(over<.5?.72+.42*cos(g.x*PI):1.05-.4*cos(g.x*PI)),V=vc*(1.1-1.1*g.x*g.x)*(over>.5?.72+.42*cos(g.y*PI):1.05-.4*cos(g.y*PI));
   vec3 c=palI(k)*.14;if(over<.5){c=mix(c,V,mv);c=mix(c,H,mh);}else{c=mix(c,H,mh);c=mix(c,V,mv);}return c;}
 /* 19: Schuppen */
 vec2 q=p*(2.+uB.y*2.8)+vec2(0.,t*.02);float row=floor(q.y*2.);vec3 c=palI(k);float w=fwidth(q.x)*1.4;
 for(int n=2;n>=-1;n--){float j=row+float(n);float off=.5*mod(j,2.);float ix=floor(q.x-off+.5);vec2 m=vec2(ix+off,j*.5);float d=length(q-m)/.64;
  float h=h21(vec2(ix,j)+floor(uB.w*70.));float ring=d*(2.+floor(uB.z*4.))-t*.12*step(.5,uB.x);vec3 s=pal(uD.x+fbm(m*.3+t*.03)*(.5+uB.x)+floor(ring)*.2+h*.08);s*=.8+.3*fract(ring);
  c=mix(c,s*(1.-.35*smoothstep(.82,1.,d)),smoothstep(1.+w,1.-w,d));}
 return c;
}
// Wasserfläche: Ringwellen entlang der Spur des Zeigers, dazu ein träger Zug in Bewegungsrichtung
vec2 water(vec2 px,out float shine){
 vec2 d=vec2(0.);shine=0.;
 for(int i=0;i<32;i++){vec4 w=uW[i];if(w.w<=0.)continue;vec2 q=px-w.xy;float r=length(q)+.001;float width=32.+w.z*26.;float x=r-(14.+w.z*62.);if(abs(x)>width*2.6)continue;
  float env=w.w*smoothstep(0.,.5,w.z)*pow(max(0.,1.-w.z/3.8),2.);float wv=sin(x/width*3.9)*exp(-x*x/(width*width))*env;d+=q/r*wv;shine+=wv*dot(q/r,vec2(-.6,.8));}
 d*=15./(1.+length(d)*.5);shine/=1.+abs(shine)*.8;
 vec2 q=px-uM.xy;d-=uM.zw*exp(-dot(q,q)/12000.);
 return d;
}
void main(){
 vec2 px=gl_FragCoord.xy/uDpr;float shine;px+=water(px,shine);vec2 uv=px/uCss;float t=uTime*uA.w+uD.w;
 vec2 p=(px-.5*uCss)/(.5*min(uCss.x,uCss.y));
 float an=uC.x*6.2832;mat2 R=mat2(cos(an),sin(an),-sin(an),cos(an));
 int F=int(uA.x),S=int(uA.y),Y=int(uC.y);
 if(Y==1)p.x=abs(p.x);
 if(Y==2){float r=length(p),a=atan(p.y,p.x);float n=3.+floor(uC.z*5.);float s=6.2832/n;a=abs(mod(a+t*.01,s)-s*.5);p=r*vec2(cos(a),sin(a));}
 if(F!=6&&F!=12)p=R*p; else p.x+=uC.x*7.;
 p*=uA.z;
 float g=0.;float v=F<12?field(F,p,t,g):0.;
 vec3 c;float x=v*uC.w+uD.x;
 if(F>=12){c=direct(F,p,t);}
 else if(F==6){c=mix(pal(uD.x+.6+uv.y*.25),palI(floor(v*6.+.5)+floor(uD.x*5.)),step(.01,v));c=mix(c,c*1.3+.07,g*.6);}
 else if(F==7){vec3 base=palI(floor(uD.x*5.));c=mix(base*.55,pal(x*.6+uD.x+.35),g);}
 else if(S==0){c=pal(x*.5);c*=.88+.24*g;}
 else if(S==1){float n=x*(2.6+uD.y*3.);float i=floor(n);float w=fwidth(n)*1.2;float f=fract(n);c=mix(palI(i-1.),palI(i),smoothstep(0.,w,f));c*=1.-uD.z*.28*exp(-f*7.);}
 else if(S==2){float n=x*(4.+uD.y*4.5);float w=fwidth(n);float l=1.-smoothstep(w*.6,w*1.8,abs(fract(n)-.5));float big=step(mod(floor(n),4.),.5);c=mix(pal(floor(uD.x*5.)/5.)*.42+pal(x*.3)*.18,pal(x*.35+.4)*1.15,l*(.65+.35*big));}
 else{float n=x*(2.+uD.y*3.);float d=abs(fract(n)-.5);c=palI(floor(uD.x*5.))*.18+pal(floor(n)/5.)*(exp(-d*13.)*1.05+exp(-d*3.5)*.25);}
 if(F==3)c=mix(c,S==3?c+pal(uD.x+.5)*.8:c*.35,1.-smoothstep(.02,.02+fwidth(g)*2.+uD.z*.04,g));
 /* Zugaben */
 int E=int(uB.w*0.+uD.z*7.);
 if(E==2){vec2 q=px/34.;vec2 i=floor(q);float h=h21(i+7.);float d=length(fract(q)-.2-.6*h22(i));c+=step(.8,h)*smoothstep(.07,.02,d)*(.6+.4*sin(t*2.+h*40.))*.8;}
 if(E==4){for(int l=0;l<2;l++){float f=float(l);float cell=24.+22.*f;vec2 q=(px+vec2(sin(uTime*.2+f)*6.,uTime*(5.+4.*f)))/cell+f*11.3;vec2 i=floor(q);vec2 h=h22(i+3.);vec2 d=(fract(q)-.2-.6*h22(i+8.))*cell;
   float tw=pow(.5+.5*sin(uTime*(1.2+2.8*h.y)+h.x*40.),5.);float dot_=smoothstep(1.7+f,.2,length(d));float ray=exp(-abs(d.x)*1.9-abs(d.y)*.34)+exp(-abs(d.y)*1.9-abs(d.x)*.34);
   float m=step(.55-.12*f,h21(i+5.))*(dot_*(.35+.65*tw)+ray*tw*(.35+.35*f));c+=mix(vec3(1.),pal(h.x)*1.3+.15,.45)*m*.95;}}
 float lu=dot(c,vec3(.2126,.7152,.0722));c=mix(c,vec3(lu),.07+.13*smoothstep(.65,.95,lu));
 c+=(vn(px/1.6)-.5)*.035;
 c=clamp(c,0.,1.);
 float yt=uCss.y-px.y;float calm=1.-.7*exp(-pow((px.x-.5*uCss.x)/360.,2.))*exp(-pow((yt-150.)/180.,2.));calm=mix(calm,1.,uThumb);
 vec3 dk=mix(vec3(.045,.045,.058),c,mix(.56,.85,uThumb)*mix(.5,1.,calm));
 vec3 lt=mix(vec3(.97,.96,.955),c,mix(.55,.85,uThumb)*mix(.45,1.,calm));
 c=mix(dk,lt,uLight);
 c+=shine*mix(.07,.05,uLight);
 c+=(h21(gl_FragCoord.xy)-.5)*.007;
 o=vec4(c,1.);
}`;
  // Zahl aus der Adresse: ?23456789 (auch kombiniert, z. B. ?23456789&8bit)
  function fromUrl(q) { var m = /[?&](\d{1,18})=?(?=&|$)/.exec(q); return m ? m[1] : ''; }
  // Wasserfläche: Maus (oder Finger) zieht träge eine Spur. Der nachlaufende Punkt hängt an einer gedämpften Feder.
  function water() {
    var N = 32, LIFE = 3.8, data = new Float32Array(N * 4), pts = [], next = 0, tx = null, ty = 0, x = 0, y = 0, vx = 0, vy = 0, last = 0, ex = 0, ey = 0, eT = 0;
    function to(cx, cy) { if (tx === null) { x = ex = cx; y = ey = cy; } tx = cx; ty = cy; }
    function mouse(e) { if (e.pointerType !== 'touch') to(e.clientX, e.clientY); }
    function touch(e) { var p = e.touches[0]; if (p) { if (e.type === 'touchstart') tx = null; to(p.clientX, p.clientY); } }
    var o = { passive: true };
    window.addEventListener('pointermove', mouse, o); window.addEventListener('touchstart', touch, o); window.addEventListener('touchmove', touch, o);
    return {
      step: function (now, h) {
        var t = now / 1000, dt = last ? Math.min(.05, t - last) : .016; last = t;
        if (tx !== null) {
          vx += ((tx - x) * 5 - vx * 4.3) * dt; vy += ((ty - y) * 5 - vy * 4.3) * dt; x += vx * dt; y += vy * dt;
          var speed = Math.hypot(vx, vy);
          if (Math.hypot(x - ex, y - ey) > 28 && t - eT > .12) { pts[next] = { x: x, y: y, t: t, s: Math.min(1, .35 + speed / 900) }; next = (next + 1) % N; ex = x; ey = y; eT = t; }
        }
        for (var i = 0; i < N; i++) {
          var p = pts[i], age = p ? t - p.t : LIFE;
          data.set(age < LIFE ? [p.x, h - p.y, age, p.s] : [0, 0, 0, 0], i * 4);
        }
        var k = Math.min(1, 20 / (Math.hypot(vx, vy) * .06 + .001)) * .06; // Zug höchstens 20 px
        return { uW: data, uM: [x, h - y, vx * k, -vy * k] };
      },
      end: function () { window.removeEventListener('pointermove', mouse, o); window.removeEventListener('touchstart', touch, o); window.removeEventListener('touchmove', touch, o); }
    };
  }
  window.dbzGen = { VERSION: 2, FS: FS, recipe: recipe, fromUrl: fromUrl, water: water };
})();
