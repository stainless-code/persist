/**
 * A steel drum with one byte in each column: eight holes, and the character under them.
 * One fragment shader draws it. A hole is open for a 1, and lit once the byte is saved.
 */
export const COLUMNS = 50;
export const LANES = 5;
export const BYTES = COLUMNS * LANES;
/** Around the drum, in cells: eight holes, then the character. */
const LANE = 10.5;
const RADIUS = (LANES * LANE) / (2 * Math.PI);
const HALF = COLUMNS / 2 + 1.1;
const GLYPH = 48;

export interface Byte {
  value: number;
  /** Empty for the later bytes of a character that takes more than one. */
  text: string;
}

export const toBytes = (text: string): Byte[] => {
  const encoder = new TextEncoder();
  return [...text].flatMap((character) =>
    [...encoder.encode(character)].map((value, index) => ({
      value,
      text: index === 0 ? character : "",
    })),
  );
};

export interface View {
  /** Middle of the drum, in CSS pixels from the top left of the canvas. */
  x: number;
  y: number;
  /** Size of a cell in CSS pixels. */
  cell: number;
  yaw: number;
  roll: number;
}

const VERTEX = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform vec2 uSize;
uniform vec3 uView; // middle x, middle y, cell, in device pixels
uniform mat3 uTurn; // drum to view
uniform float uSpin, uDark, uGlow;
uniform sampler2D uBits, uText, uMark;
out vec4 color;

const float R=${RADIUS.toFixed(4)}, H=${HALF.toFixed(4)}, C=.55, D=62.;
const float COLS=${COLUMNS}., LANES=${LANES}., LANE=${LANE}, PI=3.14159265;
const float DEEP=.46;
const vec3 AMBER=vec3(1.,.66,.1);

float hash(float n){return fract(sin(n*127.1)*43758.5453);}
float noise(float x){float i=floor(x),f=fract(x);return mix(hash(i),hash(i+1.),f*f*(3.-2.*f));}
float lines(float x){return noise(x*9.)*.45+noise(x*31.)*.35+noise(x*83.)*.2;}

// Studio light, in view space: a long soft box above, a dark horizon, the paper below.
float studio(vec3 r){
  float y=r.y+r.x*.06;
  float e=.34+.2*y;
  e+=.62*smoothstep(.36,.60,y)*(1.-smoothstep(.76,.95,y));
  e+=.26*smoothstep(-.14,.02,y)*(1.-smoothstep(.08,.24,y));
  e-=.20*smoothstep(.16,.28,y)*(1.-smoothstep(.36,.48,y));
  e+=.30*smoothstep(-.30,-.75,y);
  return max(e,.03);
}

struct Hit{float t;int kind;vec3 n;};

void nearer(inout Hit h,float t,int kind,vec3 n){if(t>0.&&t<h.t){h.t=t;h.kind=kind;h.n=n;}}

Hit strike(vec3 o,vec3 d){
  Hit h=Hit(1e9,0,vec3(0));
  float a=dot(d.yz,d.yz),b=dot(o.yz,d.yz),q=b*b-a*(dot(o.yz,o.yz)-R*R);
  if(q>0.){float t=(-b-sqrt(q))/a;vec3 p=o+d*t;if(abs(p.x)<H-C)nearer(h,t,1,vec3(0.,p.yz/R));}
  for(float s=-1.;s<2.;s+=2.){
    float t=(s*H-o.x)/d.x;vec3 p=o+d*t;
    if(dot(p.yz,p.yz)<(R-C)*(R-C)&&d.x*s<0.)nearer(h,t,2,vec3(s,0.,0.));
    // The bevel: a short cone between the side and the end.
    float k=R+H-C-s*o.x,m=-s*d.x;
    float A=a-m*m,B=b-k*m,Q=B*B-A*(dot(o.yz,o.yz)-k*k);
    if(Q>0.)for(float g=-1.;g<2.;g+=2.){
      float u=(-B+g*sqrt(Q))/A;vec3 c=o+d*u;
      if(s*c.x>H-C&&s*c.x<H&&dot(vec3(s,normalize(c.yz)),d)<0.)nearer(h,u,3,normalize(vec3(s,normalize(c.yz))));
    }
  }
  return h;
}

float segment(vec3 o,vec3 d,vec3 a,vec3 b){
  vec3 ab=b-a,ao=o-a;float dd=1.,ab2=dot(ab,ab),x=dot(d,ab),y=dot(d,ao),z=dot(ab,ao);
  float s=clamp((z-x*y)/(ab2-x*x),0.,1.);float t=max(dot(a+ab*s-o,d),0.);
  return length(o+d*t-a-ab*s);
}

vec2 bit(float column,float lane,float row){
  if(column<0.||column>=COLS||row<0.||row>7.)return vec2(0.);
  return texelFetch(uBits,ivec2(int(column),int(mod(lane,LANES))*8+int(row)),0).rg;
}

void main(){
  vec2 px=vec2(gl_FragCoord.x,uSize.y-gl_FragCoord.y);
  vec3 eye=vec3(0.,0.,D);
  mat3 back=transpose(uTurn);
  float cover=0.;Hit h;vec3 o=back*eye,d;bool found=false;
  for(int i=0;i<4;i++){
    vec2 j=(vec2(i&1,i>>1)-.5)*.5;
    vec2 q=(px+j-uView.xy)/uView.z;
    vec3 e=back*normalize(vec3(q.x,-q.y,0.)-eye);
    Hit g=strike(o,e);
    if(g.kind>0){cover+=.25;if(!found){h=g;d=e;found=true;}}
  }
  vec2 q0=(px-uView.xy)/uView.z;
  vec3 dv=normalize(vec3(q0.x,-q0.y,0.)-eye);

  // On the paper: the shadow, and in the dark some of the light.
  vec3 ax=uTurn*vec3(H-1.,0.,0.);
  vec3 off=vec3(1.5,-R*1.05,-R*1.2);
  float sd=segment(eye,dv,off-ax,off+ax);
  float near=1.-smoothstep(R*.1,R*1.55,sd),far=1.-smoothstep(R*.4,R*2.5,sd);
  float shade=mix(.30*near*near+.20*far*far,.55*near+.25*far,uDark);
  vec4 under=vec4(0.,0.,0.,shade);
  float warm=uGlow*far*far*.1;
  under=vec4(AMBER*warm*mix(.6,.8,uDark),max(under.a*(1.-warm),warm*.5));

  float dust=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5)/255.;
  under+=vec4(vec3(dust)*uGlow,dust*2.);
  if(!found){color=max(under,0.);return;}

  vec3 p=o+d*h.t,n=h.n;
  float foot=h.t/(D*uView.z);
  float streak,ao=1.;vec3 lit=vec3(0.);float dull=0.;
  vec3 base=vec3(.93,.93,.915);

  if(h.kind==1){
    float angle=atan(p.y,p.z)+uSpin;
    float around=mod(-angle/(2.*PI)*LANES*LANE,LANES*LANE);
    float lane=floor(around/LANE),row=around-lane*LANE-.55;
    float along=p.x+COLS*.5,column=floor(along);
    streak=lines(p.x*1.3+3.);
    vec3 side=normalize(vec3(0.,n.z,-n.y)); // down, around the drum
    vec3 local=vec3(d.x,dot(d,side),-dot(d,n));
    float f=foot/max(local.z,.12);
    float clear=smoothstep(.06,.24,local.z);

    // Light that falls out of the holes onto the steel around them.
    for(float i=-1.;i<2.;i++)for(float j=-1.;j<2.;j++){
      vec2 b=bit(column+i,lane,floor(row)+j);
      vec2 c=vec2(along-(column+i+.5),row-(floor(row)+j+.5));
      lit+=AMBER*b.x*b.y*.42*exp(-max(length(c)-.33,0.)*5.2);
    }

    if(row>0.&&row<8.&&column>=0.&&column<COLS){
      vec2 b=bit(column,lane,floor(row));
      vec2 c=vec2(along-column-.5,fract(row)-.5);
      const float r=.335;
      float l=length(c),inside=1.-smoothstep(r-f*.7,r+f*.7,l);
      // The edge is broken: light above, dark below.
      float ring=smoothstep(r+.09,r+.02,l)*(1.-inside);
      n=normalize(n+(vec3(1.,0.,0.)*c.x+side*c.y)/max(l,.01)*-.45*ring*clear);
      if(inside>0.){
        vec2 v=local.xy/max(local.z,.05);
        float A=dot(v,v),B=dot(c,v),S=max(B*B-A*(l*l-r*r),0.);
        float wall=A<1e-5?9.:(-B+sqrt(S))/A;
        float deep=b.x*DEEP;
        vec3 inner;
        if(wall<deep){
          float k=wall/DEEP;
          inner=vec3(.13,.13,.125)*(1.-k*.6)*(1.-uDark*.5)+AMBER*b.y*(.10+.62*k*k);
        }else{
          vec2 e=c+v*deep;float m=length(e)/r;
          float gap=smoothstep(.86,.98,m);
          vec3 plug=vec3(studio(reflect(uTurn*d,normalize(uTurn*(n+(vec3(1,0,0)*e.x+side*e.y)*.18))))*.86*(1.-gap*.75))*mix(1.,.42,uDark);
          vec3 lamp=mix(vec3(.03),mix(vec3(1.5,1.22,.72),AMBER*1.04,smoothstep(.05,.9,m)),b.y);
          inner=mix(plug,lamp,smoothstep(.04,.4,b.x));
        }
        color.rgb=inner;dull=inside*clear;
      }
    }
    // The character, cut into the steel.
    if(row>=8.&&row<LANE-.55){
      vec2 uv=vec2(along/COLS,(lane+(row-7.95)/1.9)/LANES);
      float g=texture(uText,uv,-.6).a;
      vec2 e=vec2(0.,.05/LANES/1.9);
      float up=texture(uText,uv-e,-.6).a,down=texture(uText,uv+e,-.6).a;
      n=normalize(n+side*(up-down)*-.6*clear);
      ao*=1.-.88*g*clear;
    }
    // A fine groove between the lanes.
    float groove=min(abs(row+.55),abs(row-LANE+.55));
    ao*=1.-.55*clear*(1.-smoothstep(.03,.03+f*1.4,groove));
  }else if(h.kind==2){
    float rho=length(p.yz);
    streak=lines(rho*1.6);
    // Turned on a lathe: the light fans out from the middle.
    vec2 ring=vec2(-p.z,p.y)/max(rho,.01);
    vec3 v=normalize(back*vec3(-.35,.75,.55));
    float fan=pow(abs(dot(ring,normalize(v.yz))),5.);
    float g1=min(abs(rho-R*.86),abs(rho-R*.83));
    ao=1.-.5*(1.-smoothstep(.02,.02+foot*2.,g1));
    vec2 w=vec2(p.z*sign(-p.x)*-1.,-p.y)/(R*1.08)*.5+.5;
    vec4 mark=texture(uMark,w,-.6);
    base*=.62+.75*(1.-fan);
    float body=mark.r,core=mark.g;
    ao*=1.-.88*body;
    lit+=AMBER*core*mix(.35,1.35,uGlow)+AMBER*.16*uGlow*texture(uMark,w,4.5).g;
    ao*=1.-core;
  }else{
    streak=.5;ao=1.;
  }

  vec3 nv=normalize(uTurn*n),vv=uTurn*d;
  vec3 r=reflect(vv,nv);
  float e=studio(r);
  if(h.kind==2)e=.52+.12*nv.y;
  float grain=mix(.86,1.1,streak);
  vec3 steel=base*e*grain*ao;
  float tone=mix(.80,.36,uDark);
  steel*=tone;
  steel+=vec3(.05)*uDark*e*e;
  if(h.kind==3)steel*=1.25;
  vec3 c=steel+lit*mix(.85,1.,uDark);
  c=mix(c,color.rgb,dull);
  c=c/(1.+max(max(c.r,max(c.g,c.b))-1.,0.)*.55);
  c=pow(clamp(c,0.,1.),vec3(.86));
  color=vec4(c*cover,cover)+under*(1.-cover);
}`;

const compile = (gl: WebGL2RenderingContext, type: number, source: string) => {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    throw new Error(gl.getShaderInfoLog(shader) ?? "The shader has an error.");
  return shader;
};

const sheet = (width: number, height: number) => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d", { willReadFrequently: true })!;
};

export interface Drum {
  /** 0 to 1 for each bit of each byte: how far it is open, and how bright. */
  setBits: (open: Float32Array, lit: Float32Array) => void;
  setText: (bytes: readonly Byte[]) => void;
  draw: (view: View, spin: number, glow: number, dark: boolean) => void;
  resize: (width: number, height: number, ratio: number) => void;
}

/** Radians that turn a lane to the front. */
export const spinTo = (lane: number): number =>
  -((lane + 0.5) * 2 * Math.PI) / LANES;

export const createDrum = (
  canvas: HTMLCanvasElement,
  mark: { body: string; answer: string },
  font: string,
): Drum | undefined => {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
  });
  if (!gl) return;
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const names = ["uSize", "uView", "uTurn", "uSpin", "uDark", "uGlow"] as const;
  const [size, middle, turn, spinAt, darkAt, glowAt] = names.map(at);

  const texture = (unit: number, name: string, smooth: boolean) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    const filter = smooth ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MAG_FILTER,
      smooth ? gl.LINEAR : gl.NEAREST,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(at(name), unit);
  };
  texture(0, "uBits", false);
  texture(1, "uText", true);
  texture(2, "uMark", true);
  const upload = (unit: number, source: HTMLCanvasElement) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
  };

  const face = sheet(512, 512);
  face.fillStyle = "#000";
  face.fillRect(0, 0, 512, 512);
  face.translate(256, 256);
  face.scale(5.6, 5.6);
  face.translate(-24.2, -24);
  face.fillStyle = "#f00";
  face.fill(new Path2D(mark.body), "evenodd");
  face.fillStyle = "#0f0";
  face.fill(new Path2D(mark.answer));
  upload(2, face.canvas);

  const words = sheet(COLUMNS * GLYPH, LANES * GLYPH * 2);
  const bits = new Uint8Array(BYTES * 8 * 4);

  return {
    setBits(open, lit) {
      for (let index = 0; index < BYTES * 8; index++) {
        const byte = index >> 3;
        const column = byte % COLUMNS;
        const row = Math.floor(byte / COLUMNS) * 8 + (index & 7);
        const to = (row * COLUMNS + column) * 4;
        bits[to] = open[index]! * 255;
        bits[to + 1] = lit[index]! * 255;
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        COLUMNS,
        LANES * 8,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        bits,
      );
    },
    setText(bytes) {
      words.clearRect(0, 0, words.canvas.width, words.canvas.height);
      words.font = `700 ${GLYPH * 1.18}px ${font}`;
      words.textAlign = "center";
      words.textBaseline = "alphabetic";
      bytes.slice(0, BYTES).forEach(({ text }, index) => {
        const x = ((index % COLUMNS) + 0.5) * GLYPH;
        const y = (Math.floor(index / COLUMNS) * 2 + 1.34) * GLYPH;
        words.fillText(text, x, y);
      });
      upload(1, words.canvas);
    },
    draw(view, spin, glow, dark) {
      const ratio = canvas.width / Math.max(canvas.clientWidth, 1);
      const [cy, sy, cr, sr] = [
        Math.cos(view.yaw),
        Math.sin(view.yaw),
        Math.cos(view.roll),
        Math.sin(view.roll),
      ];
      gl.uniform2f(size!, canvas.width, canvas.height);
      gl.uniform3f(middle!, view.x * ratio, view.y * ratio, view.cell * ratio);
      // Column by column: roll on the screen after yaw into the depth.
      gl.uniformMatrix3fv(turn!, false, [
        cr * cy,
        sr * cy,
        -sy,
        -sr,
        cr,
        0,
        cr * sy,
        sr * sy,
        cy,
      ]);
      gl.uniform1f(spinAt!, spin);
      gl.uniform1f(darkAt!, dark ? 1 : 0);
      gl.uniform1f(glowAt!, glow);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    resize(width, height, ratio) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
  };
};
