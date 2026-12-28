/* Draws the aim trainer's arena with WebGL2: a dark field in the site's colors
   and orbs shaded as balls. Everything is computed in the shaders; there are no
   textures or models to load. The eye stays at the origin, looking down -z. */

const HEADER = "#version 300 es\nprecision highp float;\n";
const RAD = Math.PI / 180;

const FIELD_VS = `${HEADER}
uniform mat3 uView; uniform vec2 uTan; out vec3 vRay;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
  vRay = uView * vec3(p * uTan, -1.);
  gl_Position = vec4(p, 0., 1.);
}`;

const FIELD_FS = `${HEADER}
in vec3 vRay; out vec4 color;
float hash(float n) { return fract(sin(n * 91.7) * 4373.5); }
float ridge(float x) { float i = floor(x), f = fract(x); return mix(hash(i), hash(i + 1.), f * f * (3. - 2. * f)); }
void main() {
  vec3 d = normalize(vRay);
  float ahead = .5 - .5 * d.z / max(length(d.xz), 1e-4);
  vec3 haze = mix(vec3(.105, .145, .175), vec3(.235, .175, .15), pow(ahead, 6.));
  vec3 c;
  if (d.y >= 0.) {
    c = mix(haze, vec3(.047, .063, .078), smoothstep(0., .42, d.y));
    // two ranges of hills, the nearer one darker
    float a = atan(d.x, -d.z);
    float far = .030 + .040 * ridge(a * 5. + 20.) + .012 * ridge(a * 19.);
    float near = .012 + .026 * ridge(a * 7. + 60.) + .008 * ridge(a * 31.);
    float edge = fwidth(d.y) + 1e-5;
    c = mix(mix(haze, vec3(.075, .1, .122), .62), c, smoothstep(far - edge, far + edge, d.y));
    c = mix(vec3(.058, .077, .094), c, smoothstep(near - edge, near + edge, d.y));
  } else {
    // the ground, 1.6 m below the eye, with a line every 5 m
    vec2 p = d.xz * 1.6 / -d.y;
    float dist = length(p);
    vec2 q = p / 5., w = fwidth(q) * 1.2;
    vec2 line = 1. - smoothstep(vec2(0.), w, abs(fract(q - .5) - .5));
    float grid = max(line.x, line.y) * exp(-dist * .028) * step(max(w.x, w.y), .5);
    c = mix(vec3(.052, .069, .084), vec3(.058, .077, .094), smoothstep(20., 120., dist));
    c += vec3(.07, .092, .108) * grid;
  }
  // a little noise, so the dark gradients do not show bands
  c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 255.;
  color = vec4(c, 1.);
}`;

const BALL_VS = `${HEADER}
uniform mat3 uView; uniform vec2 uTan; uniform vec4 uBall;
out vec2 vAt; out vec3 vRight, vUp, vFront;
void main() {
  vAt = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  vFront = -normalize(uBall.xyz);
  vRight = normalize(cross(vec3(0., 1., 0.), vFront));
  vUp = cross(vFront, vRight);
  vec3 p = (uBall.xyz + (vRight * vAt.x + vUp * vAt.y) * uBall.w * 1.06) * uView;
  gl_Position = vec4(p.xy / uTan, 0., -p.z);
}`;

const BALL_FS = `${HEADER}
in vec2 vAt; in vec3 vRight, vUp, vFront; uniform vec3 uColor; uniform float uFlash, uAlpha; out vec4 color;
void main() {
  float r = length(vAt) * 1.06, edge = fwidth(r);
  float cover = clamp((1. - r) / edge + .5, 0., 1.); // one pixel from full to nothing
  if (cover <= 0.) discard;
  vec3 n = normalize(vRight * vAt.x + vUp * vAt.y + vFront * sqrt(max(0., 1. - r * r)));
  vec3 sun = normalize(vec3(-.45, .8, .5));
  vec3 base = mix(uColor, vec3(1., .86, .68), uFlash);
  vec3 c = base * (.62 + .5 * max(dot(n, sun), 0.));
  c += vec3(1., .9, .8) * .4 * pow(max(dot(n, normalize(sun + vFront)), 0.), 40.);
  // a thin dark line keeps the edge clear where orbs overlap
  c *= mix(1., .45, clamp((r - 1.) / edge + 1., 0., 1.));
  color = vec4(c, 1.) * cover * uAlpha;
}`;

function program(gl, vertex, fragment) {
  const linked = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(linked, shader);
  }
  gl.linkProgram(linked);
  if (!gl.getProgramParameter(linked, gl.LINK_STATUS) && !gl.isContextLost()) {
    const logs = gl.getAttachedShaders(linked).map((shader) => gl.getShaderInfoLog(shader));
    throw new Error([gl.getProgramInfoLog(linked), ...logs].filter(Boolean).join("\n"));
  }
  const at = {};
  for (let i = 0; i < gl.getProgramParameter(linked, gl.ACTIVE_UNIFORMS); i += 1) {
    const { name } = gl.getActiveUniform(linked, i);
    at[name] = gl.getUniformLocation(linked, name);
  }
  return { linked, at };
}

/** Returns null where the browser has no WebGL2. */
export function createScene(canvas) {
  // desynchronized: Chrome shows frames sooner, so an orb is closer to where it is drawn when a click
  // is judged. It then draws straight onto what is on screen, which flickers unless the buffer is kept.
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance", desynchronized: true, preserveDrawingBuffer: true });
  if (!gl) return null;
  let field;
  let ball;
  const build = () => {
    field = program(gl, FIELD_VS, FIELD_FS);
    ball = program(gl, BALL_VS, BALL_FS);
    gl.bindVertexArray(gl.createVertexArray());
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  };
  build();
  // A driver reset drops the context; the browser gives it back empty.
  canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
  canvas.addEventListener("webglcontextrestored", build);

  let sparks = [];

  return {
    /** Fragments flying off a popped orb. */
    burst([x, y, z], radius) {
      for (let i = 0; i < 14; i += 1) {
        const v = [Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1];
        const speed = (radius * (5 + Math.random() * 6)) / (Math.hypot(...v) || 1);
        sparks.push({ p: [x, y, z], v: v.map((n) => n * speed), radius: radius * 0.2, age: 0, life: 0.18 + Math.random() * 0.16 });
      }
    },
    clearSparks() {
      sparks = [];
    },
    /** fov = horizontal degrees on a 16:9 screen, as in Battlefield; wider screens see more.
        color = the orbs', as #rrggbb. part = how much of the screen's height this
        canvas stands for: less than 1 draws a crop of the full view, at its size. */
    draw({ yaw, pitch, fov, part, color, orbs, time, dt }) {
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      // Not clientWidth: it is rounded, and one pixel off would blur the whole picture.
      const box = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.round(box.width * scale));
      const height = Math.max(1, Math.round(box.height * scale));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      if (gl.isContextLost()) return;
      const tall = ((Math.tan((fov / 2) * RAD) * 9) / 16) * part;
      const tan = [(tall * width) / height, tall];
      const [cy, sy, cp, sp] = [Math.cos(yaw * RAD), Math.sin(yaw * RAD), Math.cos(pitch * RAD), Math.sin(pitch * RAD)];
      // columns: the camera's right, up and back
      const view = [cy, 0, sy, sy * -sp, cp, cy * sp, -sy * cp, -sp, cy * cp];

      gl.viewport(0, 0, width, height);
      gl.useProgram(field.linked);
      gl.uniformMatrix3fv(field.at.uView, false, view);
      gl.uniform2fv(field.at.uTan, tan);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.useProgram(ball.linked);
      gl.uniformMatrix3fv(ball.at.uView, false, view);
      gl.uniform2fv(ball.at.uTan, tan);
      gl.uniform3fv(ball.at.uColor, [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255));
      const drawBall = ([x, y, z], radius, flash, alpha) => {
        gl.uniform4f(ball.at.uBall, x, y, z, radius);
        gl.uniform1f(ball.at.uFlash, flash);
        gl.uniform1f(ball.at.uAlpha, alpha);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };
      const far = (p) => p[0] * p[0] + p[1] * p[1] + p[2] * p[2];
      for (const orb of [...orbs].sort((a, b) => far(b.position) - far(a.position))) {
        const grown = Math.min(1, (time - orb.born) / 0.1);
        drawBall(orb.position, orb.radius * Math.max(0.01, grown), Math.max(0, 1 - (time - orb.lastHit) / 0.12), 1);
      }
      sparks = sparks.filter((spark) => (spark.age += dt) < spark.life);
      for (const spark of sparks) {
        const slow = Math.exp(-5 * dt);
        spark.p = spark.p.map((n, i) => n + spark.v[i] * dt);
        spark.v = spark.v.map((n) => n * slow);
        drawBall(spark.p, spark.radius, 0.35, 1 - spark.age / spark.life);
      }
    },
    dispose() {
      canvas.removeEventListener("webglcontextrestored", build);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  };
}
