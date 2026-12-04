// WebGL-Effekte für tools.dombuzz.ch – ohne Bibliothek, ein gemeinsamer Zeichenkontext für alle Effekte der Seite.
// Hintergrund (Canvas hinter der Seite, per Attribut am <body>):
//   <body data-shader="labA">   Lab-Übersicht: orange Glut statt Millimeterpapier und Warnband
//   <body data-shader="e4d">    404-Seite: Blockfehler
//   <body data-shader="soA|soB|soC|soM|soT|soS">   Social (Prototypen): seitenfüllend, dunkel Rot auf Schwarz, hell Rot auf Weiss – A «Nebelraster», B «Auflösung», C «Bokeh» (Nebel + Raster)
//   <body data-shader="rcE" data-shader-origin="rec">   Audio-Recorder: Blob um das Element mit dieser ID, folgt dem Pegel
// Aufnahme-Pegel: dbzShader.level(0..1, übersteuert)  (0 = still, 1 = Vollausschlag)
// Dank-Moment: dbzShader.spark(element)   (diffuser Schimmer um das Element, z. B. «Gea»-Herz)
// Lade-Glanz: Knopf mit data-dbz-glint; aria-busy="true" setzen, solange etwas rechnet, danach entfernen → Abschlusswelle
// Hält an, wenn der Tab verdeckt ist; bei «Bewegung reduzieren» steht der Hintergrund still, Dank und Glanz entfallen.
(function () {
  'use strict';
  if (window.dbzShader) return;
  var d = document, root = d.documentElement;
  var RM = matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------------- GLSL ---------------- */
  var VS = '#version 300 es\nvoid main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.-1.,0.,1.);}';
  var PRE = [
    '#version 300 es', 'precision highp float;', 'precision highp int;',
    'uniform vec2 uRes;uniform vec2 uCss;uniform float uDpr;uniform float uTime;uniform float uLight;',
    'uniform float uLevel;uniform float uClip;uniform float uH[24];uniform vec2 uOrg;',
    'uniform float uT;uniform float uState;uniform vec4 uBox;uniform vec3 uTint;uniform float uAmp;',
    'out vec4 o;', 'const float PI=3.14159265;',
    'float h11(float p){p=fract(p*.1031);p*=p+33.33;p*=p+p;return fract(p);}',
    'float h21(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}',
    'float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1.,0.)),f.x),mix(h21(i+vec2(0.,1.)),h21(i+vec2(1.,1.)),f.x),f.y);}',
    'float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*vn(p);p=p*2.03+vec2(17.1,9.2);a*=.5;}return v;}',
    'vec3 ORG(){return mix(vec3(1.,.604,.235),vec3(.9,.47,.07),uLight);}',
    'vec3 ACC(){return mix(vec3(1.,.302,.392),vec3(.816,.157,.263),uLight);}',
    'vec4 outA(vec3 c,float a){a=clamp(a,0.,1.);return vec4(c*a,a);}',
    'float sdRR(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}',
    ''].join('\n');

  var SH = {};

  // Lab-Übersicht: Glut – verwirbeltes Orange, am oberen Rand heller
  SH.labA = [
    'void main(){',
    ' vec2 uv=gl_FragCoord.xy/uRes;float asp=uCss.x/uCss.y;vec2 p=vec2(uv.x*asp,uv.y);',
    ' float t=uTime*.05;',
    ' vec2 q=vec2(fbm(p*1.5+vec2(0.,t)),fbm(p*1.5+vec2(5.2,1.3)-t));',
    ' float f=fbm(p*1.3+2.2*q+vec2(t*.6,-t*.4));',
    ' float dtop=(1.-uv.y)*uCss.y;',
    ' float glow=exp(-dtop/60.)*(.5+.9*f);',
    ' float body=smoothstep(.45,.92,f)*.24;',
    ' float k=clamp(glow+body,0.,.85)*mix(1.,.7,uLight);',
    ' k+=(h21(gl_FragCoord.xy+fract(uTime))-.5)*.012;',
    ' vec3 hot=mix(vec3(1.,.84,.55),vec3(1.,.72,.32),uLight);',
    ' vec3 c=mix(ORG(),hot,smoothstep(.5,.85,k)*.5);',
    ' o=outA(c,k);',
    '}'].join('\n');

  // Social (Prototypen): Nebel + Raster. Dunkel: Rot auf Schwarz, hell: Rot auf Weiss. Titelbereich oben links und Kopf der Seite bewusst ruhig.
  var SOP = [
    'vec3 K0(){return mix(vec3(.05,.05,.056),vec3(1.),uLight);}',
    'vec3 RD(){return mix(vec3(.78,.09,.17),vec3(.9,.2,.3),uLight);}',
    'vec3 RH(){return mix(vec3(1.,.302,.392),vec3(.816,.157,.263),uLight);}',
    // ruhiger Bereich: oben allgemein, oben links (Titel) besonders; px = Pixel (CSS), y von unten
    'float calmP(vec2 px){float yt=uCss.y-px.y;',
    ' float t=exp(-pow((px.x-170.)/460.,2.))*exp(-pow((yt-100.)/150.,2.));',
    ' return mix(.55,1.,smoothstep(1.,.2,px.y/uCss.y))*(1.-.8*t);}',
    // Nebel: 0..1, grosse weiche Wolkenfelder
    'float fogF(vec2 uv,float t){float asp=uCss.x/uCss.y;vec2 p=vec2(uv.x*asp,uv.y);',
    ' float f=fbm(p*.85+vec2(t,-t*.6)+fbm(p*.6-t)*1.3);float k=smoothstep(.22,.95,f);return k*k*(3.-2.*k);}',
    // schräg gestelltes Punktraster: f = Lage in der Zelle (-.5..+.5), cpx = Zellmitte in Pixeln
    'void cellOf(float cs,float a,out vec2 f,out vec2 cpx){',
    ' vec2 px=gl_FragCoord.xy/uDpr;mat2 R=mat2(cos(a),-sin(a),sin(a),cos(a));',
    ' vec2 g=R*px/cs;vec2 id=floor(g);f=fract(g)-.5;cpx=transpose(R)*((id+.5)*cs);}',
    'vec4 fin(vec3 c,vec2 fc){c+=(h21(fc+fract(uTime))-.5)*.008;return vec4(clamp(c,0.,1.),1.);}',
    ''].join('\n');

  // A «Nebelraster»: Punktgrösse folgt der Nebeldichte – dichter Nebel = grosse Punkte, dazu ein leises Glühen
  SH.soA = SOP + [
    // Hochformat (Handy): das Bild deckte weniger als eine Nebelzelle ab und blieb zeitweise ganz schwarz –
    // dort feiner skalieren und eine zweite, gegenläufige Nebelschicht dazulegen. Querformat unverändert.
    'float fogA(vec2 uv,float t){if(uCss.x>=uCss.y)return .15+.85*fogF(uv,t);',
    ' return .2+.8*max(fogF(uv*2.,t),fogF(uv*1.7+vec2(2.3,4.1),7.-t*.8));}', // .2 = kleine Grundpunkte, nie leer
    'void main(){',
    ' vec2 uv=gl_FragCoord.xy/uRes;float t=uTime*.02;',
    ' vec2 f,cp;cellOf(14.,.38,f,cp);',
    ' float fc=fogA(cp/uCss,t)*calmP(cp);',
    ' float fg=fogA(uv,t)*calmP(gl_FragCoord.xy/uDpr);',
    ' float rad=clamp(fc*1.15,0.,1.)*.5;',
    ' float dm=smoothstep(rad+.07,rad-.07,length(f))*step(.04,rad);',
    ' vec3 c=mix(K0(),RD(),clamp(fg*.5*mix(1.35,.85,uLight),0.,1.));',
    ' vec3 col=mix(RD(),RH(),smoothstep(.35,.9,fc));',
    ' c=mix(c,col,dm*mix(.9,.8,uLight));',
    ' o=fin(c,gl_FragCoord.xy);',
    '}'].join('\n');

  // B «Auflösung»: Punkte nur am Rand der Nebelfelder – sie lösen sich im dichten Nebel auf und laufen im Freien aus
  SH.soB = SOP + [
    'void main(){',
    ' vec2 uv=gl_FragCoord.xy/uRes;float t=uTime*.02;',
    ' vec2 f,cp;cellOf(14.,.38,f,cp);',
    ' float fr=fogF(cp/uCss,t);',
    ' float edge=pow(4.*fr*(1.-fr),.9)*calmP(cp);',
    ' float rad=clamp(edge,0.,1.)*.5;',
    ' float dm=smoothstep(rad+.07,rad-.07,length(f))*step(.04,rad);',
    ' float fg=fogF(uv,t)*calmP(gl_FragCoord.xy/uDpr);',
    ' vec3 c=mix(K0(),RD(),clamp(fg*.66*mix(1.35,.85,uLight),0.,1.));',
    ' vec3 col=mix(RD(),RH(),smoothstep(.3,.8,edge));',
    ' c=mix(c,col,dm*mix(.85,.75,uLight));',
    ' o=fin(c,gl_FragCoord.xy);',
    '}'].join('\n');

  // C «Bokeh»: grosses, unscharfes Raster wie Lichter ausser Fokus über dem Nebel
  SH.soC = SOP + [
    'void main(){',
    ' vec2 uv=gl_FragCoord.xy/uRes;float t=uTime*.02;',
    ' vec2 f,cp;cellOf(34.,.38,f,cp);',
    ' float fc=pow(fogF(cp/uCss,t),.75)*calmP(cp);',
    ' float rad=clamp(fc,0.,1.)*.46;',
    ' float dm=smoothstep(rad+.34,rad-.2,length(f))*step(.03,rad);',
    ' float fg=fogF(uv,t)*calmP(gl_FragCoord.xy/uDpr);',
    ' vec3 c=mix(K0(),RD(),clamp(fg*.5*mix(1.35,.85,uLight),0.,1.));',
    ' c=mix(c,mix(RD(),RH(),.5),dm*mix(.62,.5,uLight));',
    ' o=fin(c,gl_FragCoord.xy);',
    '}'].join('\n');

  // S «Blubbers»: schillernde Seifenblasen steigen langsam auf, mit Glanzlichtern; Titelbereich oben links bleibt ruhig
  SH.soS = SOP + [
    // Lage der Blasen kommt aus bubbles() (unten): uB = x, y (von unten), Radius (0 = weg), Platz-Fortschritt (<0 = ganz)
    'uniform vec4 uB[48];',
    'vec3 film(float x){return .5+.5*cos(6.28318*(x+vec3(0.,.33,.67)));}',
    'void main(){',
    ' vec2 px=gl_FragCoord.xy/uDpr;vec2 uv=px/uCss;float t=uTime;',
    ' vec3 bg=mix(mix(vec3(.025,.028,.05),vec3(.07,.05,.11),uv.y),mix(vec3(.93,.95,.99),vec3(.99,.96,.98),uv.y),uLight);',
    ' vec3 c=bg;float calm=calmP(px);',
    ' float S=min(uCss.x,uCss.y);',
    ' for(int i=0;i<48;i++){',
    '  vec4 B=uB[i];if(B.z<=0.)continue;',
    '  float f=float(i);float R=B.z;float depth=sqrt(clamp((R/S-.025)/.15,0.,1.));',
    '  vec2 p=(px-B.xy)/R;',
    '  if(B.w>=0.){',
    // Platzen: auseinanderlaufender Ring und Tröpfchen
    '   float k=B.w,l=length(p);if(l>2.8)continue;float q=1.-k;',
    '   float ring=smoothstep(.09*q+.5/R,0.,abs(l-1.-k*.75));',
    '   float an=atan(p.y,p.x)/6.28318*11.+f*.37;float id=floor(an);',
    '   vec2 dp=vec2((fract(an)-.5)*6.28318/11.*l,l-1.-k*(.9+.8*h11(id+f*7.)));',
    '   float drop=smoothstep(.13*q,.13*q-1.5/R,length(dp));',
    '   c=mix(c,mix(film(an*.13+f*.2),vec3(1.),.35*(1.-uLight)),clamp((ring+drop)*q,0.,1.)*mix(.45,1.,calm));',
    '   continue;',
    '  }',
    '  float a=atan(p.y,p.x);',
    '  p*=1.+.025*sin(a*2.+t*.9+f)+.015*sin(a*3.-t*.7);',
    '  float r=length(p);if(r>1.06)continue;',
    '  float ins=smoothstep(1.015,.985,r);',
    '  float z=sqrt(max(0.,1.-r*r));',
    '  float n=fbm(p*1.4+vec2(f*7.,t*.07)+fbm(p*2.1-t*.05)*1.6);',
    '  vec3 col=film(n*1.7+(1.-z)*1.3+f*.13);',
    '  col=mix(col,vec3(1.),.15);',
    '  float rim=pow(1.-z,2.2);',
    '  float al=(.04+.78*rim)*ins;',
    '  float hl=exp(-dot(p-vec2(-.45,.52),p-vec2(-.45,.52))*38.)+.45*exp(-dot(p-vec2(.5,-.55),p-vec2(.5,-.55))*70.);',
    '  float dim=(.45+.55*depth)*mix(.45,1.,calm);',
    '  vec3 lc=mix(col,col*.82,uLight);',
    '  c=mix(c,lc,al*dim*mix(.9,.75,uLight));',
    '  c=mix(c,vec3(1.),clamp(hl*ins*dim,0.,.9));',
    ' }',
    ' o=fin(c,gl_FragCoord.xy);',
    '}'].join('\n');

  // W «Glischs da Nadal»: unscharfe Christbaumlichter in Gold, Rot und Tannengrün; nur 24.–26. Dezember (siehe window.dbzXmas in theme.js)
  SH.soW = SOP + [
    'vec3 pal(float h){if(h<.45)return vec3(1.,.72,.28);if(h<.68)return vec3(.95,.18,.18);if(h<.86)return vec3(.12,.6,.34);return vec3(1.,.9,.7);}',
    'void main(){',
    ' vec2 px=gl_FragCoord.xy/uDpr;vec2 uv=px/uCss;float t=uTime;',
    ' float neb=fbm(uv*vec2(uCss.x/uCss.y,1.)*2.+t*.012);',
    ' vec3 dk=mix(vec3(.025,.035,.028),vec3(.11,.025,.028),smoothstep(.3,.8,neb));',
    ' vec3 lt=mix(vec3(.995,.975,.94),vec3(.97,.91,.85),smoothstep(.3,.8,neb));',
    ' vec3 c=mix(dk,lt,uLight);float calm=calmP(px);',
    ' for(int L=0;L<3;L++){',
    '  float f=float(L);float cs=70.+f*55.;',
    '  vec2 g=(px+vec2(sin(t*.05+f)*30.,t*(2.+f*1.5)))/cs;vec2 id=floor(g),q=fract(g)-.5;',
    '  float dens=.35+.65*smoothstep(.25,.75,fbm(g*.28+f*5.));',
    '  for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){',
    '   vec2 n=vec2(float(i),float(j));vec2 k=id+n+f*53.;float h=h21(k);if(h<.52)continue;',
    '   vec2 p=q-n-(vec2(h21(k+2.),h21(k+5.))-.5)*.8;',
    '   float rad=.14+.28*h21(k+11.);float d=length(p)/rad;',
    '   float disc=smoothstep(1.08,.86,d)*(.72+.28*smoothstep(.4,.95,d))+exp(-d*d*.9)*.28;',
    '   float tw=.62+.38*sin(t*(.35+h21(k+13.))+h*40.);',
    '   float a=disc*tw*dens*(.62-f*.1)*mix(.3,1.,calm);',
    '   vec3 col=pal(h21(k+21.));',
    '   vec3 add=c+col*a*.72;',
    '   vec3 mx=mix(c,col,a*.6);',
    '   c=mix(add,mx,uLight);',
    '  }',
    ' }',
    ' o=fin(c,gl_FragCoord.xy);',
    '}'].join('\n');

  // U «Mar profunda» (Karibik): Wasseroberfläche von unten, um 180° gedreht – oben Abendrot mit Sonne, unten dunkel (nur im Zufallsmodus)
  SH.soU = SOP + [
    'float net(vec2 p,float t){',
    ' p+=vec2(vn(p*.9+t*.35),vn(p*.9+7.3-t*.3))*.75;',
    ' vec2 id=floor(p),f=fract(p);float d1=9.,d2=9.;',
    ' for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){',
    '  vec2 n=vec2(float(i),float(j));vec2 k=id+n;float a=h21(k),b=h21(k+31.);',
    '  vec2 s=n+.5+.42*sin(t*(.6+a*.7)+6.2832*vec2(a,b))-f;',
    '  float d=length(s);if(d<d1){d2=d1;d1=d;}else if(d<d2)d2=d;',
    ' }',
    ' return pow(1.-smoothstep(0.,.55,d2-d1),3.);',
    '}',
    'float wav(vec2 p,float t){return vn(p+vec2(t*.5,t*.2))+.5*vn(p*2.1-vec2(t*.4,-t*.55))+.25*vn(p*4.3+t*.7);}',
    'void main(){',
    ' vec2 sp=gl_FragCoord.xy/uDpr;vec2 px=vec2(uCss.x-sp.x,sp.y);vec2 uv=px/uCss;float t=uTime*.55;',
    ' float persp=1./(1.28-uv.y);',
    ' vec2 p=vec2((px.x-.5*uCss.x)/260.*persp,persp*3.1);',
    ' float h=wav(p,t);vec2 n=vec2(wav(p+vec2(.09,0.),t)-h,wav(p+vec2(0.,.09),t)-h)*5.;',
    ' vec2 sun=vec2((px.x-.62*uCss.x)/uCss.y,uv.y-.93);',
    ' float dist=length(sun*vec2(.62,1.5)+n*.1);',
    ' float win=smoothstep(.72,.05,dist);',
    ' vec3 deep=mix(vec3(.004,.022,.066),vec3(.58,.68,.84),uLight);',
    ' vec3 mid=mix(vec3(.075,.075,.19),vec3(.78,.67,.78),uLight);',
    ' vec3 sky=mix(vec3(.74,.23,.15),vec3(1.,.77,.58),uLight);',
    ' vec3 gold=mix(vec3(1.,.50,.20),vec3(1.,.64,.38),uLight);',
    ' vec3 c=mix(deep,mid,smoothstep(0.,.72,uv.y));',
    ' c=mix(c,mix(vec3(.29,.06,.13),vec3(.95,.68,.66),uLight),smoothstep(.5,1.,uv.y)*.75);',
    ' float calm=calmP(sp);',
    ' c=mix(c,sky,win*(.4+.45*smoothstep(-.5,.7,n.x+n.y))*.82*mix(.45,1.,calm));',
    ' float surf=smoothstep(.2,.8,uv.y);',
    ' float gl=pow(1.-smoothstep(0.,.5,abs(h-.9+n.y*.12)),5.);',
    ' c+=mix(vec3(.30,.20,.36),sky,smoothstep(.45,.9,uv.y))*gl*surf*mix(.24,.18,uLight)*calm;',
    ' float l=net(p*1.35+n*.35,t*1.4);',
    ' c+=mix(vec3(.25,.19,.38),gold,win)*l*surf*(.07+.27*win)*mix(1.,.6,uLight)*calm;',
    ' c=mix(c,gold,clamp(exp(-dist*dist*60.)*.72,0.,1.)*calm);',
    ' ',
    ' o=fin(c,gl_FragCoord.xy);',
    '}'].join('\n');

  // N «Glisch dal nord»: Nordlicht mit Sternen (nur im Zufallsmodus)
  SH.soN = SOP + [
    'void main(){',
    ' vec2 px=gl_FragCoord.xy/uDpr;vec2 uv=px/uCss;float t=uTime;float asp=uCss.x/uCss.y;',
    ' vec3 c=mix(mix(vec3(.012,.03,.06),vec3(.004,.008,.028),uv.y),mix(vec3(.86,.92,.97),vec3(.97,.98,1.),uv.y),uLight);',
    ' float calm=calmP(px);',
    ' vec2 g=floor(px/3.);float h=h21(g);',
    ' c+=(1.-uLight)*step(.9972,h)*(.5+.5*sin(t*1.3+h*900.))*.7;',
    ' for(int i=0;i<3;i++){',
    '  float f=float(i);float x=uv.x*asp;',
    '  float base=.34+f*.19+.15*(fbm(vec2(x*1.3+f*5.+t*.025,f*3.))-.5)*2.+.035*sin(x*5.+t*.17+f*2.);',
    '  float d=uv.y-base;',
    '  float curtain=exp(-max(d,0.)*(5.2-f))*smoothstep(-.035,.012,d);',
    '  float str=.35+.65*pow(vn(vec2(x*26.+fbm(vec2(x*3.,t*.05))*9.,t*.11+f*7.)),1.5);',
    '  float patch1=smoothstep(.25,.75,fbm(vec2(x*1.7-t*.03,f*11.)));',
    '  vec3 col=mix(vec3(.1,.95,.55),vec3(.55,.25,.9),smoothstep(0.,.26,d));',
    '  float k=curtain*str*(.35+.65*patch1)*(.78-f*.14)*mix(.45,1.,calm)*mix(1.,1.25,uLight);',
    '  c=mix(c+col*k,mix(c,col*.8+.12,k*.8),uLight);',
    ' }',
    ' o=fin(c,gl_FragCoord.xy);',
    '}'].join('\n');

  // H «Curvas d’autezza»: sich langsam verformende Höhenlinien (nur im Zufallsmodus)
  SH.soH = SOP + [
    'void main(){',
    ' vec2 px=gl_FragCoord.xy/uDpr;float t=uTime*.012;',
    ' vec2 p=px/330.;',
    ' float h=fbm(p+vec2(t,-t*.6)+fbm(p*.7-t*.5)*.9)*17.;',
    ' float fw=max(fwidth(h),.001);',
    ' float d=abs(fract(h-.5)-.5)/fw;',
    ' float major=step(abs(mod(floor(h+.5),5.)),.5);',
    ' float line=1.-smoothstep(.35+major*.65,1.35+major*.65,d);',
    ' vec3 bg=mix(vec3(.06,.062,.058),vec3(.965,.95,.915),uLight);',
    ' bg+=(floor(h)/17.-.4)*mix(.075,-.1,uLight);',
    ' vec3 ink=mix(vec3(.80,.66,.44),vec3(.55,.36,.17),uLight);',
    ' vec3 red=mix(vec3(1.,.30,.39),vec3(.82,.16,.26),uLight);',
    ' float calm=calmP(px);',
    ' vec3 c=mix(bg,mix(ink,red,major),line*(.34+.38*major)*mix(.35,1.,calm));',
    ' o=fin(c,gl_FragCoord.xy);',
    '}'].join('\n');

  // R «Orizont retro»: Sonne und fahrendes Gitternetz (nur im Zufallsmodus)
  SH.soR = SOP + [
    'void main(){',
    ' vec2 px=gl_FragCoord.xy/uDpr;vec2 uv=px/uCss;float t=uTime;',
    ' float hor=.3;float calm=calmP(px);',
    ' vec3 c;',
    ' if(uv.y>hor){',
    '  float y=(uv.y-hor)/(1.-hor);',
    '  c=mix(mix(vec3(.30,.04,.28),vec3(.018,.012,.07),smoothstep(0.,.75,y)),mix(vec3(1.,.78,.72),vec3(.93,.91,1.),smoothstep(0.,.75,y)),uLight);',
    '  vec2 s=px-vec2(.5*uCss.x,uCss.y*hor+min(uCss.x,uCss.y)*.04);',
    '  float R=min(uCss.x,uCss.y)*.23;',
    '  float disc=smoothstep(R+1.,R-1.,length(s));',
    '  float sy=(s.y+R)/(2.*R);',
    '  float th=.28+(sy-.41)*2.;float aa=6.5/R;',
      '  float cut=th<1.?smoothstep(-aa,aa,abs(fract(sy*13.)-(1.+th)*.5)-(1.-th)*.5):1.;',
    '  vec3 sc=mix(vec3(1.,.16,.46),vec3(1.,.82,.28),sy);',
    '  c+=vec3(1.,.2,.45)*exp(-max(length(s)-R,0.)/70.)*.28*(1.-uLight);',
    '  c=mix(c,sc,disc*cut*mix(.8,.75,uLight)*mix(.4,1.,calm));',
    ' }else{',
    '  float dy=hor-uv.y;float z=.16/(dy+.004);',
    '  vec2 g=vec2((uv.x-.5)*uCss.x/uCss.y*z*5.,z*3.+t*.55);',
    '  vec2 w=fwidth(g);vec2 d=abs(fract(g)-.5);',
    '  vec2 l=1.-smoothstep(vec2(0.),w*1.6,.5-d);',
    '  float line=max(l.x,l.y)*smoothstep(0.,.07,dy);',
    '  c=mix(mix(vec3(.025,.008,.06),vec3(.96,.93,.99),uLight),mix(vec3(.15,.85,1.),vec3(.45,.2,.75),uLight),line*.7);',
    ' }',
    ' c+=mix(vec3(1.,.3,.6),vec3(.2,0.,.1),uLight)*exp(-abs(uv.y-hor)*uCss.y/5.)*.55;',
    ' o=fin(c,gl_FragCoord.xy);',
    '}'].join('\n');

  // G «Strivlas dals 70»: grosse Welle quer durchs Bild, Bögen oben links und unten rechts (nur im Zufallsmodus)
  var CALMC = `
float calmC(vec2 px){float yt=uCss.y-px.y;float t=exp(-pow((px.x-.5*uCss.x)/360.,2.))*exp(-pow((yt-110.)/130.,2.));return mix(.6,1.,smoothstep(1.,.2,px.y/uCss.y))*(1.-.75*t);}
`;
  SH.soG = SOP + CALMC + `
vec3 pal(int i){vec3 c=i==0?vec3(.97,.88,.64):i==1?vec3(.98,.68,.13):i==2?vec3(.93,.40,.09):i==3?vec3(.76,.16,.13):vec3(.48,.24,.13);if(uLight>.5&&i==0)c=vec3(.14,.48,.45);return c;}
vec3 stripes(vec3 c,float k,float w,float vis){
 if(k>=0.&&k<5.){int i=int(k);float f=fract(k);float e=smoothstep(0.,1.5/w,f)*smoothstep(.87,.87-1.5/w,f);
  vec3 s=pal(i)*(1.+.07*(1.-abs(f-.43)*2.));c=mix(c,s,e*vis);}
 return c;
}
void main(){
 vec2 px=gl_FragCoord.xy/uDpr;float t=uTime;float m=min(uCss.x,uCss.y);float calm=calmC(px);
 vec3 c=mix(vec3(.10,.063,.045),vec3(.97,.93,.85),uLight);
 float vis=mix(.93,.96,uLight);
 for(int s=0;s<2;s++){
  vec2 o0=s==0?vec2(-.06*m,uCss.y*1.06):vec2(uCss.x*1.05,-.1*m);
  vec2 d=px-o0;float a=atan(d.y,d.x);
  float r=length(d)+sin(a*5.+t*.2+float(s)*2.)*m*.028+sin(a*9.-t*.14)*m*.01;
  float R0=m*(s==0?.17:.13);float w=m*(s==0?.056:.05);
  c=stripes(c,(r-R0)/w,w,vis*mix(.55,1.,calm));
 }
 float x=px.x/uCss.x;
 float mid=uCss.y*(.13+.46*x)+sin(x*5.6+t*.16)*m*.11+sin(x*11.-t*.11)*m*.025;
 float slope=(uCss.y*.46+cos(x*5.6+t*.16)*m*.62)/uCss.x;
 float w=m*.076;
 float k=(mid-px.y)/sqrt(1.+slope*slope)/w+2.5;
 float edge=smoothstep(-.3,-.06,k)*smoothstep(5.25,5.0,k);
 c=mix(c,mix(vec3(.10,.063,.045),vec3(.97,.93,.85),uLight),edge*calm);
 c=stripes(c,k,w,vis*mix(.62,1.,calm));
 c+=(h21(floor(px/1.5))-.5)*.045;
 o=fin(c,gl_FragCoord.xy);
}`;

  // V «Videocassetta»: VHS-Bildstörung mit gezackten Farbsäulen, Bandriss und buntem Rauschen, gedämpft (nur im Zufallsmodus)
  SH.soV = SOP + CALMC + `
float n3(vec2 p){return vn(p)*.58+vn(p*2.07+3.1)*.28+vn(p*4.3+7.7)*.14;}
float field(vec2 u,float t){
 // senkrechte Farbsäulen mit gezackten, nach unten laufenden Kanten
 float sc=abs(fract(u.y*5.3-t*.16+n3(vec2(u.x*1.3,t*.05))*.7)-.5);
 float wav=sin(u.y*8.5-t*.55+sin(u.x*2.1)*1.6)*.115+sc*.17+(n3(vec2(u.y*3.4-t*.2,floor(u.x*1.6)))-.5)*.24;
 float x=u.x+wav;
 float col=sin(x*10.5+n3(vec2(x*1.4,u.y*.9-t*.07))*5.)*.5+.5;
 float f=mix(col,n3(vec2(x*4.2,u.y*2.1-t*.11)),.46);
 return clamp((f-.5)*1.12+.485,0.,1.);
}
vec3 ramp(float f){
 vec3 c=mix(vec3(.0,.005,.04),vec3(.02,.08,.62),smoothstep(.30,.43,f));
 c=mix(c,vec3(.02,.55,1.),smoothstep(.44,.55,f));
 c=mix(c,vec3(.55,.96,1.),smoothstep(.57,.66,f));
 c=mix(c,vec3(1.),smoothstep(.69,.76,f));
 return c;
}
vec3 glitch(vec2 px,float t,out float jit){
 vec2 uv=px/uCss;float asp=uCss.x/uCss.y;
 float line=floor(px.y/3.);float fr=mod(floor(t*14.),512.);
 float saw=vn(vec2(line*.55,t*6.))-.5;float fine=h11(line*1.7+fr)-.5;
 float big=sin(uv.y*13.-t*1.1)*.018+sin(uv.y*31.+t*2.3)*.008;
 // schräger Bandriss, wandert langsam
 float ly=uv.y-(fract(.42+t*.028)*1.3-.15)-(uv.x-.5)*.17;
 float rip=exp(-pow(ly*20.,2.));
 float block=step(.82,h11(floor(uv.y*34.)+floor(t*5.)*7.))*(h11(floor(uv.y*34.)+fr)-.5);
 jit=saw*.028+fine*.012+big+block*.07+rip*(.09+saw*.12)+smoothstep(.09,0.,uv.y)*(.1+saw*.2);
 vec2 u=vec2((uv.x+jit)*min(asp,1.6),uv.y);
 float ab=.045+rip*.05+abs(block)*.09;
 float fR=field(u+vec2(ab,.012),t),fG=field(u,t),fB=field(u-vec2(ab,.012),t);
 vec3 c=vec3(ramp(fR).r,ramp(fG).g,ramp(fB).b);
 // orange-rote und magentafarbene Zonen
 float hot=smoothstep(.54,.70,n3(vec2(u.x*1.9-t*.06,u.y*2.7+9.)));
 c=mix(c,mix(vec3(1.,.22,.02),vec3(1.,.15,.75),smoothstep(.35,.65,vn(u*5.+t*.1)))*(smoothstep(.34,.62,fG)*1.1),hot*.85);
 // Bandriss: schwarzer Spalt mit heller Kante
 c*=1.-.92*exp(-pow(ly*75.,2.));
 c+=vec3(.55,.9,1.)*exp(-pow((ly-.022)*120.,2.))*.7;
 // Zeilenstreifen
 float st=h11(line*3.1+floor(t*8.));
 c*=.76+.46*smoothstep(.1,.9,vn(vec2(uv.x*2.+st*20.,line*.8)));
 c=mix(c,c.brg,step(.965,st)*.8);
 // buntes Rauschen
 vec2 cell=floor(vec2(px.x/3.,px.y/2.))+fr*vec2(17.,31.);
 vec3 n=vec3(h21(cell),h21(cell+5.3),h21(cell+11.9));
 c+=(n-.5)*.30;
 float sn=h21(vec2(floor(px.x/8.+h11(line)*9.),line+fr*13.));
 c=mix(c,vec3(.95),step(.994-rip*.12,sn)*.85);
 c*=.74+.26*step(.5,fract(px.y/3.));
 return clamp(c,0.,1.);
}
void main(){
 vec2 px=gl_FragCoord.xy/uDpr;vec2 uv=px/uCss;float t=uTime;float calm=calmC(px);float jit;
 vec3 g=glitch(px,t,jit);
 float l=dot(g,vec3(.3,.6,.1));
 vec3 dk=g*.50*mix(.42,1.,calm);
 vec3 lt=mix(vec3(.95,.95,.97),mix(vec3(l),g,1.35)*.8+.2,.40*mix(.4,1.,calm));
 vec3 c=mix(dk,lt,uLight);
 c*=mix(mix(.45,1.,smoothstep(8.,110.,px.y)),1.,uLight);
 o=fin(c,gl_FragCoord.xy);
}`;

  // F «Collascha da colurs»: Aquarellflächen, Kreisbüschel, Spritzer, Strahlen und breite Diagonalstreifen (nur im Zufallsmodus)
  SH.soF = SOP + CALMC + `
float n3(vec2 p){return vn(p)*.56+vn(p*2.13+3.7)*.29+vn(p*4.51+8.1)*.15;}
vec3 ramp(float h,float warm){
 vec3 c[6];
 if(warm>.5){c[0]=vec3(.30,.15,.05);c[1]=vec3(.90,.20,.26);c[2]=vec3(.96,.48,.10);c[3]=vec3(.98,.74,.10);c[4]=vec3(.99,.88,.34);c[5]=vec3(.86,.30,.40);}
 else{c[0]=vec3(.12,.10,.38);c[1]=vec3(.05,.30,.68);c[2]=vec3(.02,.58,.60);c[3]=vec3(.36,.66,.18);c[4]=vec3(.96,.86,.20);c[5]=vec3(.72,.07,.42);}
 float x=fract(h)*6.;int i=int(x);return mix(c[i],c[(i+1)%6],smoothstep(.28,.72,fract(x)));
}
vec3 paint(vec2 px,float t,float warm,float m){
 vec2 p=px/m;
 vec2 w=vec2(n3(p*2.1+t*.018),n3(p*2.1+7.3-t*.015));
 vec2 q=p+(w-.5)*.85;
 float h=n3(q*1.35+2.)*2.5-.55+warm*.12;
 vec3 c=ramp(h,warm);
 // Aquarellflächen mit dunklen Trockenrändern
 float a=n3(q*3.3+11.);float rim=smoothstep(.035,.0,abs(a-.56));
 c=mix(c,ramp(h+.34,warm),smoothstep(.55,.62,a)*.8);
 c*=1.-rim*.28;
 float d=n3(q*2.4+31.);c=mix(c,c*vec3(.30,.22,.24),smoothstep(.62,.72,d)*.85);
 float l=n3(q*2.9+53.);c=mix(c,vec3(.99,.94,.66),smoothstep(.64,.76,l)*.75);
 // Körnung und abgeriebene Stellen
 float g=n3(px/7.);c*=.86+.28*g;
 c=mix(c,vec3(.96,.92,.72),step(.80,n3(px/2.6+9.))*smoothstep(.35,.7,n3(p*4.+5.))*.55);
 return c;
}
// Kreisbüschel: überlappende Ringe in Wolken
vec3 rings(vec3 c,vec2 px,float t,float warm,float m){
 float cs=m*.088;vec2 g=px/cs;vec2 id=floor(g);
 for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
  vec2 k=id+vec2(float(i),float(j));
  float cl=n3(k*cs/(m*.30)+41.+warm*13.)+.20*smoothstep(.55,.0,k.y*cs/uCss.y)-.085;if(cl<.585)continue;
  float h=h21(k+7.);if(h<.22)continue;
  vec2 ctr=(k+.5+(vec2(h21(k+1.),h21(k+2.))-.5)*.9)*cs;
  float R=cs*(.28+.75*h21(k+3.))*smoothstep(.585,.66,cl)*(1.+.045*sin(t*.8+h*40.));
  float r=length(px-ctr);if(r>R+1.)continue;
  float n=2.+floor(h21(k+4.)*3.);float s=fract(r/R*n);
  vec3 a=ramp(h21(k+5.),warm),b=mix(vec3(.10,.06,.08),vec3(.98,.92,.58),step(.55,h21(k+6.)));
  vec3 col=mix(a,b,smoothstep(.46,.52,s)*smoothstep(.98,.92,s));
  if(r<R*.17)col=vec3(.98,.93,.62);
  c=mix(c,col,smoothstep(R+1.,R-1.,r)*.93);
 }
 return c;
}
// Farbspritzer: unregelmässige Kleckse mit Tropfen
vec3 splat(vec3 c,vec2 px,float cs,float seed,vec3 col,float prob){
 vec2 g=px/cs+seed;vec2 id=floor(g);
 for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
  vec2 k=id+vec2(float(i),float(j));if(h21(k+seed)>prob)continue;
  vec2 q=g-k-.5-(vec2(h21(k+1.),h21(k+2.))-.5)*.8;float a=atan(q.y,q.x);
  float R=.07+.17*h21(k+3.);float edge=R*(.72+.62*vn(vec2(a*3.2+h21(k)*30.,k.x))+.4*pow(vn(vec2(a*8.5,k.y+3.)),4.));
  float s=smoothstep(edge+.012,edge-.012,length(q));
  for(int n=0;n<5;n++){float f=float(n);float an=h21(k+f*3.1)*6.283;float rr=R*(1.35+1.5*h21(k+f*5.7));
   s=max(s,smoothstep(.012,-.006,length(q-vec2(cos(an),sin(an))*rr)-R*(.05+.11*h21(k+f))));}
  c=mix(c,col,s*.92);
 }
 return c;
}
// Strahlenfächer
vec3 fan(vec3 c,vec2 px,vec2 o,float R,float t,vec3 col){
 vec2 d=px-o;float r=length(d)/R;if(r>1.)return c;float a=atan(d.y,d.x)+t*.012;
 float s=smoothstep(.55,.8,abs(sin(a*38.+sin(r*14.)*.7)));
 return mix(c,col,s*smoothstep(1.,.35,r)*smoothstep(.1,.28,r)*(.35+.65*n3(px/23.))*.75);
}
// schräge, abgewetzte Streifen
vec3 bands(vec3 c,vec2 px,vec2 o,float ang,float W,float L){
 vec2 d=px-o;vec2 q=vec2(cos(ang)*d.x+sin(ang)*d.y,-sin(ang)*d.x+cos(ang)*d.y);
 float v=q.y/W;if(v<0.||v>4.)return c;
 float k=floor(v);float len=L*(.65+.35*h11(k+L));
 float s=smoothstep(.0,.04,fract(v))*smoothstep(.56,.52,fract(v));
 s*=smoothstep(len+2.,len-2.,abs(q.x)+abs(fract(v)-.28)*W*.9);
 float wear=smoothstep(.70,.80,n3(px/9.+k*5.));
 return mix(c,vec3(.99,.93,.55),s*(1.-wear*.75)*.95);
}
vec3 collage(vec2 px,float t,float warm){
 float m=max(min(uCss.x,uCss.y),520.);vec2 dr=vec2(sin(t*.021),t*.9);
 vec2 P=px+vec2(sin(t*.05)*14.,cos(t*.041)*14.);
 vec3 c=paint(P,t,warm,m);
 c=fan(c,P,uCss*vec2(.80,.86),m*.62,t,vec3(.99,.93,.55));
 vec2 sd=P-uCss*.5;float v=(sd.x*.60+sd.y*.80)/(m*.088)+.35*sin(t*.03);
 float along=sd.x*.80-sd.y*.60;
 float st=smoothstep(.0,.035,fract(v))*smoothstep(.50,.465,fract(v))*step(-4.6,v)*step(v,.4)*smoothstep(m*.95,m*.75,abs(along+m*.12)+vn(vec2(floor(v)*7.,1.))*m*.25);
 c=mix(c,vec3(.98,.88,.42),st*(.92-.7*smoothstep(.62,.76,n3(P/11.+floor(v)*3.))));
 c=bands(c,P,uCss*vec2(.80,.30),-.93,m*.022,m*.30);
 c=rings(c,P,t,warm,m);
 c=splat(c,P,m*.36,3.,vec3(.99,.94,.63),.34);
 c=splat(c,P,m*.46,17.,vec3(.16,.08,.05),.34);
 c=splat(c,P,m*.085,29.,vec3(.99,.97,.80),.12);
 // gemeinsame Druckpatina über allem: Korn, Flecken, ausgeblichene Stellen
 float pg=n3(P/3.2+19.);float wp=n3(P/95.+23.);
 c*=.84+.32*pg;
 c=mix(c,ramp(wp*3.+warm*.2,warm),.16*smoothstep(.45,.7,wp));
 c=mix(c,vec3(.97,.91,.66),smoothstep(.66,.80,n3(P/2.1+71.))*smoothstep(.42,.68,wp)*.7);
 return clamp(c,0.,1.);
}
void main(){
 vec2 px=gl_FragCoord.xy/uDpr;float t=uTime;float calm=calmC(px);
 vec3 g=collage(px,t,1.);
 vec3 dk=g*.46*mix(.4,1.,calm);
 vec3 lt=mix(vec3(.98,.95,.86),g,.46*mix(.35,1.,calm));
 o=fin(mix(dk,lt,uLight),gl_FragCoord.xy);
}`;

  // L «Glisch»: warme Lichtflecken wie Sonne durch Blätter, im Wind bewegt (nur im Zufallsmodus)
  SH.soL = SOP + CALMC + `
float spots(vec2 p,float seed,float r,float soft){
// Ruhig halten (auf grossen Bildschirmen wirkte schnelles Auf- und Abblenden wie Flackern); Radius höchstens .84, sonst Nähte an den Zellgrenzen
 vec2 g=p+seed;vec2 id=floor(g),q=fract(g);float s=0.;
 for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
  vec2 n=vec2(float(i),float(j));vec2 k=id+n;float h=h21(k+seed);
  vec2 o2=vec2(h21(k+2.),h21(k+5.))+.09*vec2(sin(uTime*(.16+h*.16)+h*30.),cos(uTime*(.13+h*.14)+h*50.));
  float R=r*(.45+.8*h21(k+9.));
  float on=.4+.6*smoothstep(.15,.85,vn(vec2(h*40.,uTime*(.035+.035*h))));
  float r1=min(R*(1.+soft),.84),r0=min(R*(1.-soft),r1-.02);
  s+=smoothstep(r1,r0,length((q-n-o2)*vec2(1.,1.18)))*on;
 }
 return s;
}
void main(){
 vec2 px=gl_FragCoord.xy/uDpr;vec2 uv=px/uCss;float t=uTime;float calm=calmC(px);
 float wind=sin(t*.13)+.35*sin(t*.29+2.);
 vec2 p=px+vec2(wind*9.,sin(t*.19)*4.);
 float dens=smoothstep(.28,.72,fbm(p/290.+vec2(t*.005,0.)+wind*.012)+(uv.x+uv.y-1.)*.2);
 float a=spots(p/130.,3.,.36,.45)*.55;
 float b=spots((p+vec2(wind*5.,0.))/66.,17.,.31,.3)*.45;
 float c2=spots((p-vec2(wind*3.,0.))/230.,41.,.42,.8)*.5;
 float l=clamp((a+b+c2)*dens*1.15+dens*.12,0.,1.);
 vec3 shade=mix(vec3(.040,.048,.050),vec3(.88,.80,.66),uLight);
 vec3 sun=mix(vec3(.40,.28,.12),vec3(1.,.975,.88),uLight);
 vec3 c=mix(shade,sun,l*mix(.4,1.,calm)+ (1.-calm)*mix(0.,.45,uLight));
 c+=(vn(px/2.)-.5)*.022;
 o=fin(c,gl_FragCoord.xy);
}`;

  // Marmor (Giessfarbe mit Glitzer): verwirbelte Strömung, helle Schaumlinien, feine Glitzerpunkte entlang der Wirbel.
  // soM in den Seitenfarben (dunkel Rot/Schwarz, hell Weiss/Rot), soT als Referenz in Petrol und Gold.
  function marble(pal) { return SOP + [
    pal,
    'void main(){',
    ' vec2 uv=gl_FragCoord.xy/uRes;float asp=uCss.x/uCss.y;float t=uTime*.012;',
    ' vec2 p=vec2(uv.x*asp,uv.y)*1.7;',
    ' vec2 q=vec2(fbm(p+t),fbm(p+vec2(5.2,1.3)-t));',
    ' vec2 r=vec2(fbm(p+3.*q+vec2(1.7,9.2)+t*.6),fbm(p+3.*q+vec2(8.3,2.8)-t*.6));',
    ' float f=fbm(p+3.2*r);',
    ' float calm=calmP(gl_FragCoord.xy/uDpr);',
    ' float s=sin((f*9.+r.x*4.)*1.0+t*8.);float ridge=pow(1.-abs(s),6.);',
    ' float body=smoothstep(.2,.85,f);',
    ' vec3 c=mix(M0(),mix(M1(),M2(),smoothstep(.35,.9,f)),body);',
    ' c=mix(c,M3(),ridge*smoothstep(.3,.8,f)*.7*calm);',
    ' c=mix(c,M0(),(1.-calm)*.45*(1.-body));',
    // Glitzer
    ' vec2 px=gl_FragCoord.xy/uDpr;vec2 id=floor(px/3.);float h=h21(id);',
    ' float dens=(ridge*.9+body*.25)*smoothstep(.25,.7,f)*calm;',
    ' vec2 cf=fract(px/3.)-.5;float sp=step(1.-.24*dens,h)*smoothstep(.5,.2,length(cf));',
    ' float tw=.65+.35*sin(uTime*1.6+h*60.);',
    ' c=mix(c,G(),sp*tw*.9);',
    ' o=fin(c,gl_FragCoord.xy);',
    '}'].join('\n'); }
  SH.soM = marble([
    'vec3 M0(){return mix(vec3(.05,.04,.05),vec3(.97,.95,.95),uLight);}',
    'vec3 M1(){return mix(vec3(.42,.05,.11),vec3(.93,.55,.6),uLight);}',
    'vec3 M2(){return mix(vec3(.78,.09,.17),vec3(.85,.2,.3),uLight);}',
    'vec3 M3(){return mix(vec3(1.,.55,.6),vec3(1.),uLight);}',
    'vec3 G(){return mix(vec3(1.,.8,.75),vec3(.72,.1,.2),uLight);}'].join('\n'));
  SH.soT = marble([
    'vec3 M0(){return vec3(.012,.062,.056);}',
    'vec3 M1(){return vec3(.02,.18,.168);}',
    'vec3 M2(){return vec3(.065,.4,.375);}',
    'vec3 M3(){return vec3(.62,.86,.82);}',
    'vec3 G(){return vec3(.95,.78,.4);}'].join('\n'));

  // K «Tinte» (Option 4): Tintenwolke im Wasser nach Vorbild einer Fotografie – dichte, wulstige Masse am Boden, darüber durchscheinende Schleier
  // mit dünnen, scharfen Rändern, aufsteigende Säulen und einzelne Blasen. Dunkel: Violett auf Schwarz-Violett, hell: Violett auf Weiss.
  SH.soK = SOP + [
    'void main(){',
    ' vec2 uv=gl_FragCoord.xy/uRes;float asp=uCss.x/uCss.y;vec2 p=vec2(uv.x*asp,uv.y);float t=uTime*.0055;',
    ' float calm=mix(1.,calmP(gl_FragCoord.xy/uDpr),.8);',
    // verwirbeltes Feld: Schwaden, Schleier und feine Fäden einer Tintenwolke im Wasser
    ' vec2 q=vec2(fbm(p*1.1+vec2(t,-t*.5)),fbm(p*1.1+vec2(5.2,1.3)-t*.6));',
    ' vec2 r=vec2(fbm(p*1.4+3.4*q+vec2(1.7,9.2)+t*.4),fbm(p*1.4+3.4*q+vec2(8.3,2.8)-t*.4));',
    ' float f=fbm(p*1.0+3.6*r);',
    ' vec2 c0=vec2(asp*.55+.07*sin(t*3.),.45+.05*cos(t*2.4));',
    ' float dist=length((p-c0)*vec2(.85,1.05));',
    ' float ds=(f*1.3-dist*.7+.6)*mix(1.,.6,1.-calm);',
    ' float sheet=smoothstep(.2,.62,ds);',
    // feine, scharfe Fäden (gratige Linien) und Kern mit blumenkohlartiger Struktur
    ' float rid=1.-abs(fbm(p*3.4+r*3.2+t)*2.-1.);',
    ' float lines=pow(rid,9.)*sheet*(1.-.5*smoothstep(.7,1.1,ds));',
    ' float tb=abs(vn(p*6.+r*5.)-.5)*2.+.5*abs(vn(p*13.+r*6.)-.5)*2.;',
    ' float core=smoothstep(.5,.95,ds)*(.55+.45*smoothstep(.2,.9,tb));',
    ' float edge=sheet*(1.-sheet)*4.;',
    // dunkel: leuchtender Violett-Schleier mit dunklem Kern; hell: Tinte auf Weiss
    ' vec3 bgD=mix(vec3(.012,.012,.035),vec3(.032,.024,.075),smoothstep(.0,.9,1.-uv.y)),',
    '      veD=vec3(.29,.19,.6),liD=vec3(.5,.4,.88),coD=mix(vec3(.06,.025,.14),vec3(.24,.13,.46),tb*.6);',
    ' vec3 cD=mix(bgD,veD,sheet*.38*(.6+.4*rid));cD+=liD*(lines*.5+edge*.07);cD=mix(cD,coD,core*.9);',
    ' vec3 bgL=vec3(.99,.985,1.),veL=vec3(.58,.45,.95),liL=vec3(.3,.18,.72),coL=mix(vec3(.2,.1,.55),vec3(.36,.24,.75),tb*.5);',
    ' vec3 cL=mix(bgL,veL,sheet*.38*(.6+.4*rid));cL=mix(cL,liL,lines*.4+edge*.06);cL=mix(cL,coL,core*.7);',
    ' vec2 px=gl_FragCoord.xy/uDpr;vec2 id=floor(px/3.);float h=h21(id+7.);',
    ' float dens=(lines*1.2+core*.5+sheet*.1)*calm;',
    ' vec2 cf=fract(px/3.)-.5;float sp=step(1.-.06*dens,h)*smoothstep(.5,.2,length(cf));',
    ' float tw=.6+.4*sin(uTime*1.5+h*60.);',
    ' vec3 cS=mix(mix(cD,vec3(.86,.88,.98),sp*tw*.9),mix(cL,vec3(.34,.3,.58),sp*tw*.85),uLight);',
    ' o=fin(cS,gl_FragCoord.xy);',
    '}'].join('\n');

  // 404-Seite: Blockfehler – Rechtecke blitzen auf wie ein defektes Display, die Textspalte bleibt ruhig
  SH.e4d = [
    'void main(){',
    ' vec2 px=gl_FragCoord.xy/uDpr;float t=uTime;',
    ' vec2 g=floor(px/vec2(28.,22.));float tt=floor(t*6.);',
    ' float on=step(.965,h21(g+tt*3.1));',
    ' vec2 g2=floor(px/vec2(75.,52.));float on2=step(.93,h21(g2+floor(t*3.)*5.7+9.));',
    ' float row=step(.985,h11(floor(px.y/10.)+floor(t*12.)*7.))*.5;',
    ' float x=px.x-.5*uCss.x;float y=uCss.y-px.y;',
    ' float mid=1.-.65*exp(-pow(x/300.,2.))*exp(-pow((y-330.)/330.,2.));',
    ' float k=(on*.4+on2*.2+row)*mid;',
    ' o=outA(ACC(),clamp(k,0.,.8)*mix(1.,.85,uLight));',
    '}'].join('\n');

  // Audio-Recorder: Blob – wabernde Blase um den Aufnahmeknopf, wächst mit dem Pegel, ein zweiter Ring hinkt hinterher
  SH.rcE = [
    'void main(){',
    ' vec2 uv=gl_FragCoord.xy/uRes;float t=uTime;float L=uLevel;',
    ' vec2 p=(uv-uOrg)*uCss;float r=length(p);float a=atan(p.y,p.x);',
    ' float R=44.+100.*L;',
    ' float wob=1.+L*(.22*sin(a*5.+t*3.)+.14*sin(a*3.-t*2.3)+.08*sin(a*8.+t*5.));',
    ' float d=r-R*wob;',
    ' float L2=uH[7];float R2=44.+100.*L2;float d2=r-R2*(1.+L2*.2*sin(a*4.-t*1.7));',
    ' float k=exp(-max(d,0.)/60.)*.5*step(0.,d)+step(d,0.)*.22+exp(-abs(d)/5.2)*.7;',
    ' k+=exp(-abs(d2)/5.8)*.35;',
    ' k*=smoothstep(.01,.08,L);',
    ' vec3 lc=mix(ACC(),vec3(1.,.2,.2),uClip);',
    ' o=outA(lc,clamp(k,0.,.9)*mix(1.,.8,uLight));',
    '}'].join('\n');

  // Dank-Moment: Schimmer – weiches Aufleuchten, rauchiger Ring und grosse unscharfe Lichtpunkte
  SH.dkG = [
    'void main(){',
    ' vec2 p=gl_FragCoord.xy/uDpr-uCss*.5;float t=uT;',
    ' if(t<0.||t>3.){o=vec4(0.);return;}',
    ' float r=length(p);',
    ' vec3 c1=ACC();vec3 c2=mix(vec3(1.,.78,.4),vec3(.85,.5,.05),uLight);',
    ' float e=1.-exp(-t*2.2);',
    ' float bloom=exp(-r/(34.+90.*e))*exp(-t*1.5)*.55;',
    ' float n=fbm(p/110.*1.6+vec2(t*.35,-t*.25));',
    ' float R=(30.+120.*e)*(.85+.3*n);',
    ' float ring=exp(-pow((r-R)/(26.+30.*e),2.))*smoothstep(0.,.25,t)*exp(-max(t-.4,0.)*1.5)*(.35+.65*n);',
    ' vec3 acc=c1*bloom*.9+mix(c1,c2,.5)*ring*.5;float al=bloom+ring*.5;',
    ' for(int i=0;i<12;i++){',
    '  float fi=float(i);float a=h11(fi*1.7)*6.2832;float sp=40.+90.*h11(fi*2.9+1.);',
    '  float life=1.6+1.2*h11(fi*4.1);float ph=t/life;if(ph>1.) continue;',
    '  vec2 pos=vec2(cos(a),sin(a))*sp*(1.-exp(-t*1.6))+vec2(0.,22.*t);',
    '  float rad=10.+22.*h11(fi*6.3);float dd=length(p-pos)/rad;',
    '  float v=exp(-dd*dd*1.8)*sin(ph*PI)*.24;',
    '  vec3 cc=h11(fi*8.1)<.5?c1:c2;acc+=cc*v;al+=v;',
    ' }',
    ' al*=smoothstep(310.,240.,r);',
    ' o=outA(acc/max(al*1.2,1e-3)*1.0,al);',
    '}'].join('\n');

  // Lade-Glanz: schräger Lichtstreif läuft über den Knopf; beim Fertigwerden eine Welle von der Mitte nach aussen
  SH.ldAB = [
    'void main(){',
    ' if(uState<.5){o=vec4(0.);return;}',
    ' vec2 bp=gl_FragCoord.xy/uDpr;bp.y=uCss.y-bp.y;',
    ' vec2 lp=bp-uBox.z;vec2 c=lp-uBox.xy*.5;',
    ' float sd=sdRR(c,uBox.xy*.5,uBox.w);float ins=smoothstep(.6,-.6,sd);',
    ' float W=uBox.x;float k=0.;',
    ' if(uState<1.5){',
    '  float u=lp.x-lp.y*.55;float ph=fract(uT/1.1);float ctr=mix(-50.,W+50.,ph);',
    '  k=exp(-pow((u-ctr)/24.,2.))*.5+exp(-pow((u-ctr)/70.,2.))*.12;',
    ' }else{',
    '  float q=length(c/(uBox.xy*.5));float R=uT*2.6;',
    '  k=exp(-pow((q-R)/.14,2.))*exp(-uT*2.2)*.7+.18*exp(-uT*5.);',
    ' }',
    ' o=outA(uTint,k*ins*uAmp);',
    '}'].join('\n');

  /* ---------------- WebGL-Kern ---------------- */
  var glc, gl, progs = {}, items = [], raf = 0, LIGHT = 0;
  function initGL() {
    if (gl) return true;
    if (gl === false) return false;
    try {
      glc = d.createElement('canvas');
      gl = glc.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, powerPreference: 'low-power' });
    } catch (e) { gl = null; }
    if (!gl) { gl = false; return false; }
    glc.addEventListener('webglcontextlost', function (e) { e.preventDefault(); gl = false; items.slice().forEach(kill); }, false);
    return true;
  }
  function sh(type, src) {
    var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  function prog(key) {
    if (progs[key] !== undefined) return progs[key];
    var P = null;
    try {
      var p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, key === 'gen' ? window.dbzGen.FS : PRE + SH[key])); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      P = { p: p, loc: {} };
    } catch (e) { if (window.console) console.warn('dbzShader ' + key + ': ' + e.message); }
    progs[key] = P; return P;
  }
  function setU(P, name, v) {
    var l = P.loc[name]; if (l === undefined) l = P.loc[name] = gl.getUniformLocation(P.p, name);
    if (l === null) return;
    if (typeof v === 'number') gl.uniform1f(l, v);
    else if (name === 'uH') gl.uniform1fv(l, v);
    else if (name === 'uB' || name === 'uW') gl.uniform4fv(l, v);
    else if (name === 'uP') gl.uniform3fv(l, v);
    else if (v.length === 2) gl.uniform2f(l, v[0], v[1]);
    else if (v.length === 3) gl.uniform3f(l, v[0], v[1], v[2]);
    else gl.uniform4f(l, v[0], v[1], v[2], v[3]);
  }

  /* Pegel (Recorder): weich nachgeführt, dazu ein Verlauf der letzten 2,4 s */
  var AU = { target: 0, level: 0, clip: false, hist: new Float32Array(24), lastHist: 0, lastT: 0 };
  function updAudio(now) {
    var dt = Math.min(.1, (now - (AU.lastT || now)) / 1000); AU.lastT = now;
    var tau = AU.target > AU.level ? .016 : .13;
    AU.level += (AU.target - AU.level) * (1 - Math.exp(-dt / tau));
    if (now - AU.lastHist >= 100) { AU.lastHist = now; for (var i = 23; i > 0; i--) AU.hist[i] = AU.hist[i - 1]; AU.hist[0] = AU.level; }
  }

  function render(it, now) {
    var sz = it.size(); if (!sz) return false;
    var cw = sz[0], ch = sz[1]; if (cw < 1 || ch < 1) return false;
    var coarse = PIX && it === bgItem; // Geheimcode: Hintergrund in groben Pixeln
    var dpr = coarse ? 1 / 6 : Math.min(window.devicePixelRatio || 1, it.maxDpr) * it.scale;
    if (it === bgItem) it.cv.style.imageRendering = coarse ? 'pixelated' : '';
    var w = Math.max(1, Math.round(cw * dpr)), h = Math.max(1, Math.round(ch * dpr));
    var P = prog(it.key); if (!P) { kill(it); return false; }
    if (it.cv.width !== w || it.cv.height !== h) { it.cv.width = w; it.cv.height = h; }
    if (glc.width < w || glc.height < h) { glc.width = Math.max(glc.width, w); glc.height = Math.max(glc.height, h); }
    gl.viewport(0, 0, w, h); gl.useProgram(P.p);
    setU(P, 'uRes', [w, h]); setU(P, 'uCss', [cw, ch]); setU(P, 'uDpr', w / cw);
    setU(P, 'uTime', it.still ? 14 : (now - it.t0) / 1000 + it.seed);
    setU(P, 'uLight', LIGHT); setU(P, 'uLevel', AU.level); setU(P, 'uClip', AU.clip ? 1 : 0); setU(P, 'uH', AU.hist);
    if (it.u) { var ex = it.u(now, cw, ch); for (var k in ex) setU(P, k, ex[k]); }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    it.ctx.clearRect(0, 0, w, h);
    it.ctx.drawImage(glc, 0, glc.height - h, w, h, 0, 0, w, h);
    return true;
  }
  function kill(it) {
    it.dead = true; var i = items.indexOf(it); if (i >= 0) items.splice(i, 1);
    if (it.cv.parentNode) it.cv.parentNode.removeChild(it.cv);
    if (it.onKill) it.onKill();
  }
  function frame(now) {
    raf = 0;
    if (d.hidden || gl === false) return;
    updAudio(now);
    var any = false;
    items.slice().forEach(function (it) {
      if (it.dead) return;
      var act = it.active ? it.active(now) : true;
      if (act === 'end') { kill(it); return; }
      if (!act) return;
      any = true;
      if (now - it.last >= it.minDt) { it.last = now; render(it, now); if (it.firstDone) { it.firstDone = 0; if (it.onFirst) it.onFirst(); } }
    });
    if (any) raf = requestAnimationFrame(frame);
  }
  function wake() { if (!raf && !d.hidden) raf = requestAnimationFrame(frame); }
  d.addEventListener('visibilitychange', function () { if (!d.hidden) { AU.lastT = 0; items.forEach(function (it) { it.last = 0; }); wake(); } });

  function mkCanvas(css) {
    var cv = d.createElement('canvas'); cv.setAttribute('aria-hidden', 'true'); cv.style.cssText = css;
    return cv;
  }
  function add(cv, key, o) {
    var it = { cv: cv, ctx: cv.getContext('2d'), key: key, scale: 1, maxDpr: 2, minDt: 0, last: 0, t0: performance.now(), seed: 0, firstDone: 1 };
    for (var k in o) it[k] = o[k];
    items.push(it); wake(); return it;
  }

  /* ---------------- Theme ---------------- */
  function readTheme() {
    var l = (window.dbzTheme ? window.dbzTheme() : root.dataset.theme) === 'light' ? 1 : 0;
    try {
      var m = getComputedStyle(d.body).backgroundColor.match(/[\d.]+/g);
      if (m && m.length >= 3 && (m.length < 4 || +m[3] > .5)) l = (.2126 * m[0] + .7152 * m[1] + .0722 * m[2]) / 255 > .5 ? 1 : 0;
    } catch (e) {}
    LIGHT = l;
  }
  window.addEventListener('dbz-theme', function () { readTheme(); stillDirty(); });

  /* ---------------- Buglias: Blasen zum Antippen (Easter Egg bei «soS») ---------------- */
  // Nach zehn geplatzten Blasen gibt es einen Blasenregen. Positionen werden hier gerechnet, damit Antippen und Bild übereinstimmen.
  function bubbles() {
    var data = new Float32Array(192), popped = {}, rain = [], count = 0, view = [], now_ = 0, W = 0, H = 0, toast = null;
    function h(p) { var f = Math.fround; p = f(p * .1031); p = f(p - Math.floor(p)); p = f(p * f(p + 33.33)); p = f(p * f(p + p)); return p - Math.floor(p); }
    function step(t, w, hh) {
      now_ = t; W = w; H = hh; view = []; data.fill(0);
      var S = Math.min(W, H);
      for (var i = 0; i < 16; i++) {
        var depth = h(i * 3.7 + 1), R = S * (.025 + .15 * depth * depth), L = H + 2 * R, raw = h(i * 9.3) * L + t * (9 + 16 * h(i * 5.1)), cyc = Math.floor(raw / L);
        var b = { x: h(i * 2.3 + 4) * W + Math.sin(t * .18 + i * 2.1) * 40, y: raw - cyc * L - R, R: R, s: -1, i: i, cyc: cyc }, p = popped[i];
        if (p && p.cyc === cyc) { b.s = (t - p.t) / .5; b.x = p.x; b.y = p.y; if (b.s >= 1) continue; } // geplatzt: kommt erst im nächsten Umlauf wieder
        view.push(b);
      }
      rain = rain.filter(function (r) {
        var b = { x: r.x + Math.sin(t * 1.3 + r.ph) * 14, y: r.y - (t - r.t) * r.sp, R: r.R, s: -1, r: r };
        if (r.pop !== undefined) { b.s = (t - r.pop) / .5; b.x = r.px; b.y = r.py; if (b.s >= 1) return false; }
        if (b.y < -r.R) return false;
        b.i = 16 + r.n; view.push(b); return true;
      });
      view.forEach(function (b) { data.set([b.x, b.y, b.R, b.s], b.i * 4); });
      return data;
    }
    function shower() {
      var S = Math.min(W, H);
      rain = [];
      for (var n = 0; n < 32; n++) rain.push({ n: n, x: (n + Math.random()) / 32 * W, y: H + 40 + Math.random() * H * .9, R: S * (.022 + .05 * Math.random() * Math.random()), sp: H * (.16 + .16 * Math.random()), ph: Math.random() * 6, t: now_ });
      if (toast) toast.remove();
      toast = d.createElement('div'); toast.textContent = 'Blubberdiblubblub!';
      toast.style.cssText = 'position:fixed;left:50%;top:18%;transform:translateX(-50%);z-index:10000;pointer-events:none;padding:10px 18px;border-radius:999px;background:#ff4d64;color:#fff;font:600 15px/1.2 system-ui,sans-serif;white-space:nowrap';
      d.body.appendChild(toast); setTimeout(function () { if (toast) { toast.remove(); toast = null; } }, 2600);
    }
    function click(e) {
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      if (e.target.closest && e.target.closest('a,button,input,select,textarea,label,summary,dialog,nav,[role=button],[contenteditable]')) return;
      var x = e.clientX, y = H - e.clientY;
      for (var k = view.length - 1; k >= 0; k--) {
        var b = view[k]; if (b.s >= 0 || Math.hypot(x - b.x, y - b.y) > b.R + 8) continue;
        b.s = 0;
        if (b.r) { b.r.pop = now_; b.r.px = b.x; b.r.py = b.y; }
        else { popped[b.i] = { cyc: b.cyc, t: now_, x: b.x, y: b.y }; if (!rain.length && ++count >= 10) { count = 0; shower(); } }
        return;
      }
    }
    d.addEventListener('click', click);
    return { step: step, end: function () { d.removeEventListener('click', click); if (toast) { toast.remove(); toast = null; } } };
  }

  /* ---------------- Hintergrund ---------------- */
  var bgItem = null, PIX = !!window.dbzPixel;
  function stillDirty() { if (bgItem && bgItem.still) { bgItem.need = 1; wake(); } }
  function bg(key) {
    if (bgItem || !(SH[key] || (key === 'gen' && genRc)) || !initGL()) return;
    var still = RM.matches;
    if (key === 'rcE' && still) return; // Pegelanzeige ohne Bewegung: weglassen, die Balken zeigen den Pegel
    var cv = mkCanvas('position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;display:block');
    cv.style.visibility = 'hidden';
    d.body.insertBefore(cv, d.body.firstChild); root.classList.add('dbz-sh');
    var orgSel = d.body.getAttribute('data-shader-origin'), orgEl = orgSel && d.getElementById(orgSel);
    var so = /^so[A-C]$|^so[MTKSWUNHRGVFL]$|^gen$/.test(key), heavy = key === 'labA';
    var bub = key === 'soS' ? bubbles() : null; // ohne Bewegung stehen die Blasen, dann auch kein Platzen nötig
    var wat = key === 'gen' && !still && window.dbzGen.water ? window.dbzGen.water() : null; // Zufallsbilder reagieren wie eine Wasserfläche
    bgItem = add(cv, key, {
      onKill: bub ? bub.end : wat ? wat.end : null,
      scale: key === 'soC' || key === 'soW' || key === 'soL' ? .5 : key === 'soF' ? .6 : so ? .75 : heavy ? .5 : 1, maxDpr: so ? 1 : 1.5, minDt: heavy || so ? 33 : 0, still: still, need: 1, seed: rndMode && key !== 'gen' ? rndSeed() : 0,
      size: function () { return [window.innerWidth, window.innerHeight]; },
      active: function () {
        if (key === 'rcE') return AU.level > .003 || AU.target > .003 || AU.clearPending ? true : false;
        return still ? !!this.need : true;
      },
      u: function (now, w, h) {
        if (this.need) this.need = 0;
        if (key === 'gen') {
          var ug = { uP: genRc.cols, uA: genRc.A, uB: genRc.B, uC: genRc.C, uD: genRc.D };
          if (wat) { var ws = wat.step(now, h); ug.uW = ws.uW; ug.uM = ws.uM; }
          return ug;
        }
        if (bub) return { uB: bub.step(this.still ? 14 : (now - this.t0) / 1000 + this.seed, w, h) };
        if (key === 'rcE') {
          AU.clearPending = AU.level > .003;
          if (!orgEl) return {};
          var r = orgEl.getBoundingClientRect();
          return { uOrg: [(r.left + r.width / 2) / window.innerWidth, 1 - (r.top + r.height / 2) / window.innerHeight] };
        }
        return {};
      },
      onFirst: function () { cv.style.visibility = ''; }
    });
    window.addEventListener('resize', stillDirty);
  }

  /* ---------------- Dank-Moment ---------------- */
  function spark(el) {
    if (RM.matches || !el || !initGL()) return;
    readTheme();
    var r = el.getBoundingClientRect(), S = 640;
    var cv = mkCanvas('position:fixed;left:' + (r.left + r.width / 2 - S / 2) + 'px;top:' + (r.top + r.height / 2 - S / 2) + 'px;width:' + S + 'px;height:' + S + 'px;z-index:10000;pointer-events:none;display:block');
    d.body.appendChild(cv);
    add(cv, 'dkG', {
      maxDpr: 1.5, minDt: 16,
      size: function () { return [S, S]; },
      active: function (now) { return (now - this.t0) / 1000 > 3 ? 'end' : true; },
      u: function (now) { return { uT: (now - this.t0) / 1000 }; }
    });
  }

  /* ---------------- Lade-Glanz ---------------- */
  var glints = new WeakMap();
  function setGlint(btn, on) {
    if (RM.matches || !initGL()) return;
    var g = glints.get(btn);
    if (!g) {
      if (!on) return;
      var M = 2, cv = mkCanvas('position:fixed;z-index:60;pointer-events:none;display:none');
      d.body.appendChild(cv);
      g = { state: 0, t0: 0 };
      g.it = add(cv, 'ldAB', {
        maxDpr: 2, minDt: 16,
        size: function () {
          var r = btn.getBoundingClientRect();
          if (!r.width || !r.height || !btn.isConnected) return null;
          cv.style.left = (r.left - M) + 'px'; cv.style.top = (r.top - M) + 'px';
          cv.style.width = (r.width + 2 * M) + 'px'; cv.style.height = (r.height + 2 * M) + 'px';
          return [r.width + 2 * M, r.height + 2 * M];
        },
        active: function (now) {
          if (g.state === 2 && now - g.t0 > 1400) { g.state = 0; cv.style.display = 'none'; return false; }
          return g.state > 0;
        },
        u: function (now) {
          var cs = getComputedStyle(btn), rad = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, btn.offsetHeight / 2);
          var m = cs.backgroundColor.match(/[\d.]+/g), lum = LIGHT ? 1 : 0;
          if (m && m.length >= 3 && (m.length < 4 || +m[3] > .2)) lum = (.2126 * m[0] + .7152 * m[1] + .0722 * m[2]) / 255 > .6 ? 1 : 0; else lum = LIGHT;
          return { uBox: [btn.offsetWidth, btn.offsetHeight, M, rad], uState: g.state, uT: (now - g.t0) / 1000,
            uTint: lum ? [.82, .16, .26] : [1, 1, 1], uAmp: lum ? .55 : 1 };
        },
        onKill: function () { glints.delete(btn); }
      });
      glints.set(btn, g);
    }
    var now = performance.now();
    if (on && g.state !== 1) { readTheme(); g.state = 1; g.t0 = now; g.it.cv.style.display = 'block'; wake(); }
    else if (!on && g.state === 1) { g.state = 2; g.t0 = now; wake(); }
  }
  new MutationObserver(function (ms) {
    ms.forEach(function (m) {
      var b = m.target;
      if (b.nodeType === 1 && b.hasAttribute('data-dbz-glint')) setGlint(b, b.getAttribute('aria-busy') === 'true');
    });
  }).observe(d, { attributes: true, attributeFilter: ['aria-busy'], subtree: true });

  window.dbzShader = {
    level: function (v, clip) {
      AU.target = v > 0 ? Math.min(1, v) : 0; AU.clip = !!clip;
      if (AU.target > .003) wake();
    },
    spark: spark,
    pixel: function (on) { PIX = !!on; if (bgItem) { bgItem.need = 1; bgItem.last = 0; wake(); } },
    bg: bg,
    setBg: function (key) { if (bgItem) { kill(bgItem); bgItem = null; } if (key) bg(key); else root.classList.remove('dbz-sh'); },
    // Wählbarer Hintergrund: <body data-shader-set="soA,soT"> – Zahnrad-Menü (theme.js) schaltet durch die Liste und «aus»; Wahl in dbz-bg gespeichert
    choices: function () { var v = d.body && d.body.getAttribute('data-shader-set'), s = v ? v.split(',') : []; if (s.length && xmas()) s.push('soW'); return s; },
    pool: function () { var s = window.dbzShader.choices(); return s.length ? s.concat(window.dbzRndOnly || []) : s; }, // inkl. der Hintergründe ohne eigenen Knopf
    rndPool: function () { return window.dbzShader.choices().length ? (window.dbzRndOnly || []).concat(xmas() ? ['soW'] : []) : []; }, // Zufall: nur Hintergründe ohne Nummernknopf (24.–26.12. zusätzlich soW)
    current: function () { return curBg; },
    // Zufallsmodus: bei jedem Seitenaufruf ein anderer Hintergrund aus dem Set (nie «off»), dazu ein zufälliger Zeit-Startwert; gespeichert als dbz-bg=rnd
    random: function () { return rndMode; },
    setRandom: function (on) {
      var set = window.dbzShader.rndPool();
      urlNum('');
      if (on) { rndMode = true; rndDone = true; try { localStorage.setItem('dbz-bg', 'rnd'); } catch (e) {} xmasStore('done'); pickBg(randPick(set), false); }
      else { rndMode = false; keep(curBg); window.dispatchEvent(new CustomEvent('dbz-bg', { detail: curBg })); }
    },
    pick: function (k) { var keepIt = !(curBg === 'gen' && !genSaved && k === 'off'); urlNum(''); pickBg(k, keepIt); }, // Zufallsbild aus einem fremden Link ausschalten ändert die gespeicherte Wahl nicht
    // Hintergrund aus einer Zahl (gen.js): anzeigen; gespeichert wird nur über useFav
    gen: function (seed, done, saved) {
      loadGen(function (ok) {
        if (ok) { genSeed = String(seed); genSaved = !!saved || lsGet('dbz-bg') === 'gen:' + genSeed; genRc = window.dbzGen.recipe(genSeed); rndMode = false; pickBg('gen', false); }
        if (done) done(ok);
      });
    },
    seed: function () { return curBg === 'gen' ? genSeed : ''; },
    // Gemerkte Zahlen aus /random (dbz-rnd-favs). Die aktive gilt als Hintergrund auf allen Seiten (dbz-bg = gen:Zahl) und wird an die Adresse gehängt
    favs: favList,
    activeFav: function () { var m = /^gen:(\d+)$/.exec(lsGet('dbz-bg')); return m && favList().indexOf(m[1]) >= 0 ? m[1] : ''; },
    useFav: function (n) {
      var list = favList(); n = String(n || lsGet('dbz-rnd-act') || list[0] || ''); if (list.indexOf(n) < 0) n = list[0]; if (!n) return;
      storeFav(n); rndMode = false; rndDone = true; xmasStore('done');
      if (window.dbzShader.pool().length) { urlNum(n); window.dbzShader.gen(n, null, true); }
    },
    dropFav: function (n) {
      if (lsGet('dbz-rnd-act') === String(n)) lsSet('dbz-rnd-act', '');
      if (lsGet('dbz-bg') !== 'gen:' + n) return;
      lsSet('dbz-bg', lsGet('dbz-bg-prev') || null); genSaved = false;
    },
    init: function () { if (!bgItem) auto(); }, // nach dem Setzen von data-shader-set (theme.js) erneut auswerten
    cycle: function () {
      var set = window.dbzShader.choices(); if (!set.length) return;
      var i = curBg === 'off' ? set.length : set.indexOf(curBg), n = (i + 1) % (set.length + 1);
      pickBg(n < set.length ? set[n] : 'off', true);
    }
  };

  var curBg = 'off', rndMode = false, rndDone = false;
  // «?Zahl» in der Adresse: gilt nur für diesen Aufruf (gleich beim Laden gelesen, bevor eine Seite die Adresse umschreibt)
  var urlSeed = (/[?&](\d{1,18})=?(?=&|$)/.exec(location.search) || [])[1] || '', genRc = null, genSeed = '', genSaved = false;
  function lsGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function lsSet(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function favList() { try { var a = JSON.parse(lsGet('dbz-rnd-favs') || '[]'); return Array.isArray(a) ? a.filter(function (s) { return /^\d{1,18}$/.test(s); }) : []; } catch (e) { return []; } }
  function storeFav(n) { var old = lsGet('dbz-bg'); if (!/^gen:/.test(old)) lsSet('dbz-bg-prev', old || null); lsSet('dbz-bg', 'gen:' + n); lsSet('dbz-rnd-act', n); }
  // Zahl in der Adresse setzen oder (n = '') entfernen, übrige Zusätze bleiben. /background und eingebettete Ansichten bleiben unverändert
  function urlNum(n) {
    if (/[?&]embed(=|&|$)/.test(location.search) || (n && /\/background(\.html)?$/.test(location.pathname))) return;
    var p = location.search.slice(1).split('&').filter(function (x) { return x && !/^\d{1,18}=?$/.test(x); });
    if (n) p.push(n);
    var q = p.length ? '?' + p.join('&') : '';
    if (q !== location.search) try { history.replaceState(history.state, '', location.pathname + q + location.hash); } catch (e) {}
  }
  function loadGen(cb) {
    if (window.dbzGen) return cb(true);
    var s = d.createElement('script'); s.src = '/gen.js';
    s.onload = function () { cb(!!window.dbzGen); }; s.onerror = function () { cb(false); };
    d.head.appendChild(s);
  }
  // Zufälliger Zeit-Startwert (Sekunden), einmal pro Seitenaufruf; nur im Zufallsmodus. Bis 3600 s: bei den Zeitfaktoren der Shader
  // (0,0055 bis 0,05) verschiebt das das Feld um ca. 20 bis 180 Einheiten, und die Werte bleiben in highp (WebGL2 Pflicht) genau genug.
  var rndSeedV = -1;
  function rndSeed() { if (rndSeedV < 0) rndSeedV = Math.random() * 3600; return rndSeedV; }
  // Zufallswahl: nie derselbe Hintergrund wie beim letzten Aufruf (dbz-bg-last), «off» gehört nicht zum Pool
  function randPick(set) {
    var all = set.slice(), last = ''; if (!all.length) return 'off'; try { last = localStorage.getItem('dbz-bg-last') || ''; } catch (e) {}
    var pool = all.filter(function (k) { return k !== last; }); if (!pool.length) pool = all;
    var k = pool[Math.floor(Math.random() * pool.length)]; try { localStorage.setItem('dbz-bg-last', k); } catch (e) {}
    return k;
  }
  // Weihnachtshintergrund «soW» (24.–26.12.): erscheint beim ersten Besuch in dieser Zeit von selbst. Merker dbz-xmas:
  // leer = noch nicht abgewählt, 'on' = selbst gewählt, 'done' = abgewählt oder ersetzt (kommt nur noch im Zufallsmodus).
  // soW wird nie in dbz-bg gespeichert, damit nach den Festtagen wieder die vorherige Wahl gilt.
  function xmas() { return !!(window.dbzXmas && window.dbzXmas()); }
  function xmasAuto() { var x = ''; try { x = localStorage.getItem('dbz-xmas') || ''; } catch (e) {} return xmas() && x !== 'done'; }
  function xmasStore(v) { if (!xmas() || /[?&]xmas(=|&|$)/.test(location.search)) return; try { localStorage.setItem('dbz-xmas', v); } catch (e) {} } // Vorschau ?xmas merkt nichts
  function keep(k) {
    xmasStore(k === 'soW' ? 'on' : 'done');
    try { if (k !== 'soW') localStorage.setItem('dbz-bg', k); else if (localStorage.getItem('dbz-bg') === 'rnd') localStorage.removeItem('dbz-bg'); } catch (e) {}
  }
  function pickBg(k, store) {
    curBg = k;
    if (store) { rndMode = false; keep(k); }
    window.dbzShader.setBg(k === 'off' ? null : k);
    window.dispatchEvent(new CustomEvent('dbz-bg', { detail: k }));
  }
  function auto() {
    readTheme();
    var set = window.dbzShader.pool();
    if (set.length) {
      if (urlSeed) {
        var seed = urlSeed; urlSeed = ''; curBg = 'gen';
        window.dbzShader.gen(seed, function (ok) { if (!ok) auto(); }); return;
      }
      if (curBg === 'gen') return;
      var favs = favList();
      if (favs.length && localStorage.getItem('dbz-rnd-act') === null) storeFav(favs[0]); // vor dieser Funktion gemerkte Zahlen einmalig übernehmen
      var fm = /^gen:(\d+)$/.exec(lsGet('dbz-bg'));
      if (fm && favs.indexOf(fm[1]) >= 0) {
        curBg = 'gen'; urlNum(fm[1]);
        window.dbzShader.gen(fm[1], function (ok) { if (!ok) curBg = 'off'; }, true); return;
      }
      var sv = ''; try { sv = localStorage.getItem('dbz-bg') || ''; } catch (e) {}
      if (sv === 'rnd') { if (rndDone) return; rndDone = true; rndMode = true; pickBg(randPick(window.dbzShader.rndPool()), false); return; }
      if (xmasAuto()) { pickBg('soW', false); return; }
      pickBg(sv === 'off' ? 'off' : set.indexOf(sv) >= 0 ? sv : (d.body.getAttribute('data-shader-default') || 'off'), false);
      return;
    }
    var k = d.body && d.body.getAttribute('data-shader');
    if (k) bg(k);
  }
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', auto); else auto();
})();
