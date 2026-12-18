// Draws a <video> frame through a 3D LUT on the GPU (WebGL2). The LUT comes
// from shared/color.js buildLut(), the same table the export feeds to FFmpeg.

const VERT = `#version 300 es
in vec2 pos;
uniform vec4 rect;   // x, y, w, h in clip space
out vec2 uv;
void main() {
  uv = vec2(pos.x, 1.0 - pos.y);
  gl_Position = vec4(rect.x + pos.x * rect.z, rect.y + pos.y * rect.w, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 uv;
uniform sampler2D frame;
uniform sampler3D lut;
uniform float lutSize;
uniform bool useLut;
uniform vec4 crop;   // texture-space crop for "fill" (x, y, w, h)
out vec4 color;
void main() {
  vec3 c = texture(frame, crop.xy + uv * crop.zw).rgb;
  if (useLut) {
    vec3 p = clamp(c, 0.0, 1.0) * ((lutSize - 1.0) / lutSize) + 0.5 / lutSize;
    c = texture(lut, p).rgb;
  }
  color = vec4(c, 1.0);
}`;

export class GradeRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: false, preserveDrawingBuffer: true, alpha: true });
    this.gl = gl;
    if (!gl) return;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    this.prog = prog;
    this.loc = Object.fromEntries(["rect", "frame", "lut", "lutSize", "useLut", "crop"].map((n) => [n, gl.getUniformLocation(prog, n)]));
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const p = gl.getAttribLocation(prog, "pos");
    gl.enableVertexAttribArray(p);
    gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);

    this.frameTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.frameTex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    this.lutTex = gl.createTexture();
    this.lutSize = 0;
  }

  get ok() {
    return !!this.gl;
  }

  setLut(lut) {
    const gl = this.gl;
    if (!gl) return;
    this.hasLut = !!lut;
    if (!lut) return;
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, lut.size, lut.size, lut.size, 0, gl.RGB, gl.FLOAT, lut.data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, k, v);
    this.lutSize = lut.size;
  }

  // Draw a video frame into the canvas with "fit" (letterbox) or "fill" (crop).
  draw(video, fit, clearOpaque) {
    const gl = this.gl;
    if (!gl || video.readyState < 2 || !video.videoWidth) return false;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    gl.viewport(0, 0, cw, ch);
    gl.clearColor(0, 0, 0, clearOpaque ? 1 : 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);

    const va = video.videoWidth / video.videoHeight;
    const ca = cw / ch;
    let rect = [-1, -1, 2, 2];
    let crop = [0, 0, 1, 1];
    if (fit === "fill") {
      if (va > ca) crop = [(1 - ca / va) / 2, 0, ca / va, 1];
      else crop = [0, (1 - va / ca) / 2, 1, va / ca];
    } else if (va > ca) {
      const h = (ca / va) * 2;
      rect = [-1, -h / 2, 2, h];
    } else {
      const w = (va / ca) * 2;
      rect = [-w / 2, -1, w, 2];
    }
    gl.uniform4fv(this.loc.rect, rect);
    gl.uniform4fv(this.loc.crop, crop);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.frameTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    gl.uniform1i(this.loc.frame, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.uniform1i(this.loc.lut, 1);
    gl.uniform1f(this.loc.lutSize, this.lutSize || 2);
    gl.uniform1i(this.loc.useLut, this.hasLut && this.lutSize > 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return true;
  }
}
