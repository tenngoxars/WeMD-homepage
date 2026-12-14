// 独立圆点半调引擎的 WebGL Navier-Stokes 与半调输出着色器

export const faceVert = `
  attribute vec3 position;
  uniform vec2 px;
  uniform vec2 boundarySpace;
  varying vec2 uv;
  precision highp float;
  void main(){
  vec3 pos = position;
  vec2 scale = 1.0 - boundarySpace * 2.0;
  pos.xy = pos.xy * scale;
  uv = vec2(0.5) + pos.xy * 0.5;
  gl_Position = vec4(pos, 1.0);
}
`;

export const mouseVert = `
  precision highp float;
  attribute vec3 position;
  attribute vec2 uv;
  uniform vec2 center;
  uniform vec2 scale;
  uniform vec2 px;
  varying vec2 vUv;
  void main(){
  vec2 pos = position.xy * scale * 2.0 * px + center;
  vUv = uv;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const advectionFrag = `
  precision highp float;
  uniform sampler2D velocity;
  uniform float dt;
  uniform vec2 fboSize;
  uniform vec2 px;
  varying vec2 uv;
  void main(){
  vec2 ratio = max(fboSize.x, fboSize.y) / fboSize;
  vec2 spot_new = uv;
  vec2 vel_old = texture2D(velocity, uv).xy;
  vec2 spot_old = spot_new - vel_old * dt * ratio;
  vec2 vel_new1 = texture2D(velocity, spot_old).xy;
  vec2 spot_new2 = spot_old + vel_new1 * dt * ratio;
  vec2 error = spot_new2 - spot_new;
  vec2 spot_new3 = spot_new - error / 2.0;
  vec2 vel_2 = texture2D(velocity, spot_new3).xy;
  vec2 spot_old2 = spot_new3 - vel_2 * dt * ratio;
  vec2 newVel2 = texture2D(velocity, spot_old2).xy;
  // 极轻微阻尼：保持与 fluid 同款轻盈飘逸感，同时确保残余微速最终归于纯白留白
  gl_FragColor = vec4(newVel2 * 0.9985, 0.0, 0.0);
}
`;

export const halftoneFrag = `
  precision highp float;
  uniform sampler2D velocity;
  uniform sampler2D textMask;
  uniform vec3 inkColor;
  uniform vec2 resolution;
  uniform float dpr;
  uniform float cellSize;
  varying vec2 uv;

  void main(){
  // 在每个网点中心采样流体速度大小，保证圆点形态规整且避让文字
  vec2 fragCss = uv * resolution;
  vec2 cellCenterCss = (floor(fragCss / cellSize) + 0.5) * cellSize;
  vec2 cellUv = clamp(cellCenterCss / resolution, vec2(0.001), vec2(0.999));

  float speed = clamp(length(texture2D(velocity, cellUv).xy), 0.0, 1.0);
  float keepOut = texture2D(textMask, cellUv).r;
  float ink = smoothstep(0.028, 0.72, speed);

  // 将文字让位系数直接作用于半径而非开方内部，防止边缘碎点残留压字
  float maxR = cellSize * 0.48;
  float rad = sqrt(ink) * keepOut * maxR;
  float dist = length(fragCss - cellCenterCss);
  float aa = max(0.7, 0.9 / max(dpr, 1.0));
  float dotAlpha = smoothstep(0.25, 0.65, rad) * (1.0 - smoothstep(rad - aa, rad + aa, dist));
  gl_FragColor = vec4(inkColor, dotAlpha * 0.94);
}
`;

export const divergenceFrag = `
  precision highp float;
  uniform sampler2D velocity;
  uniform float dt;
  uniform vec2 px;
  varying vec2 uv;
  void main(){
  float x0 = texture2D(velocity, uv - vec2(px.x, 0.0)).x;
  float x1 = texture2D(velocity, uv + vec2(px.x, 0.0)).x;
  float y0 = texture2D(velocity, uv - vec2(0.0, px.y)).y;
  float y1 = texture2D(velocity, uv + vec2(0.0, px.y)).y;
  float divergence = (x1 - x0 + y1 - y0) / 2.0;
  gl_FragColor = vec4(divergence / dt);
}
`;

export const externalForceFrag = `
  precision highp float;
  uniform vec2 force;
  uniform vec2 center;
  uniform vec2 scale;
  uniform vec2 px;
  varying vec2 vUv;
  void main(){
  vec2 circle = (vUv - 0.5) * 2.0;
  float d = 1.0 - min(length(circle), 1.0);
  d *= d;
  gl_FragColor = vec4(force * d, 0.0, 1.0);
}
`;

export const poissonFrag = `
  precision highp float;
  uniform sampler2D pressure;
  uniform sampler2D divergence;
  uniform vec2 px;
  varying vec2 uv;
  void main(){
  float p0 = texture2D(pressure, uv + vec2(px.x * 2.0, 0.0)).r;
  float p1 = texture2D(pressure, uv - vec2(px.x * 2.0, 0.0)).r;
  float p2 = texture2D(pressure, uv + vec2(0.0, px.y * 2.0)).r;
  float p3 = texture2D(pressure, uv - vec2(0.0, px.y * 2.0)).r;
  float div = texture2D(divergence, uv).r;
  float newP = (p0 + p1 + p2 + p3) / 4.0 - div;
  gl_FragColor = vec4(newP);
}
`;

export const pressureFrag = `
  precision highp float;
  uniform sampler2D pressure;
  uniform sampler2D velocity;
  uniform vec2 px;
  uniform float dt;
  varying vec2 uv;
  void main(){
  float p0 = texture2D(pressure, uv + vec2(px.x, 0.0)).r;
  float p1 = texture2D(pressure, uv - vec2(px.x, 0.0)).r;
  float p2 = texture2D(pressure, uv + vec2(0.0, px.y)).r;
  float p3 = texture2D(pressure, uv - vec2(0.0, px.y)).r;
  vec2 v = texture2D(velocity, uv).xy;
  vec2 gradP = vec2(p0 - p1, p2 - p3) * 0.5;
  v = v - gradP * dt;
  gl_FragColor = vec4(v, 0.0, 1.0);
}
`;
