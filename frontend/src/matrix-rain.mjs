const glyphs = '0123456789アカサタナハマヤラワキシチニヒミリフヲ';
const fields = new WeakMap();
const spriteWidth = 22;
const spriteHeight = 24;
let atlas, atlasScale;

function makeAtlas(scale) {
  const tile = document.createElement('canvas');
  tile.width = Math.ceil(glyphs.length * spriteWidth * scale);
  tile.height = Math.ceil(2 * spriteHeight * scale);
  const ctx = tile.getContext('2d');
  ctx.scale(scale, scale);
  ctx.font = '13px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let index = 0; index < glyphs.length; index++) {
    const x = index*spriteWidth + spriteWidth/2;
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#30e878';
    ctx.fillText(glyphs[index], x, spriteHeight/2);
    ctx.shadowColor = '#25d770';
    ctx.shadowBlur = 3*scale;
    ctx.fillStyle = '#a5f4bd';
    ctx.fillText(glyphs[index], x, spriteHeight*1.5);
  }
  return tile;
}

const pickGlyph = () => Math.floor(Math.random()*glyphs.length);

function resetStream(stream, height, warm = false) {
  const depth = Math.random();
  stream.speed = 28 + depth*73 + Math.random()*19;
  stream.spacing = 11.5 + depth*4;
  stream.scale = .73 + depth*.28;
  stream.light = .39 + depth*.55;
  stream.tail = Array.from({length: 14 + Math.floor(Math.random()*23)}, pickGlyph);
  stream.head = warm ? Math.random()*(height+stream.spacing*stream.tail.length)-height*.12
    : -22 - Math.random()*height*.65;
  stream.change = .2 + Math.random()*1.35;
}

export function drawMatrixRain(canvas, elapsed = 0) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const ctx = canvas.getContext('2d');
  if (!w || !h || !ctx) return;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(w*dpr) || canvas.height !== Math.round(h*dpr)) {
    canvas.width = Math.round(w*dpr);
    canvas.height = Math.round(h*dpr);
  }
  if (!atlas || atlasScale !== dpr) {
    atlasScale = dpr;
    atlas = makeAtlas(dpr);
  }
  let field = fields.get(canvas);
  if (!field || field.width !== w) {
    const step = 11;
    const streams = [];
    for (let x = 3; x < w; x += step) {
      if (Math.random() < .04) continue;
      const stream = {x: x + Math.random()*5};
      resetStream(stream, h, true);
      streams.push(stream);
    }
    field = {width:w, streams};
    fields.set(canvas, field);
  }
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,w,h);
  const sw = spriteWidth*dpr, sh = spriteHeight*dpr;
  for (const stream of field.streams) {
    stream.head += stream.speed*elapsed;
    if (stream.head - stream.tail.length*stream.spacing > h+spriteHeight) resetStream(stream, h);
    stream.change -= elapsed;
    if (stream.change <= 0) {
      const index = Math.floor(Math.random()*Math.min(6,stream.tail.length));
      stream.tail[index] = pickGlyph();
      stream.change = .18 + Math.random()*1.2;
    }
    const dw = spriteWidth*stream.scale, dh = spriteHeight*stream.scale;
    for (let index = stream.tail.length-1; index >= 0; index--) {
      const y = stream.head-index*stream.spacing;
      if (y < -dh/2 || y > h+dh/2) continue;
      const falloff = Math.pow(1-index/stream.tail.length, 1.55);
      ctx.globalAlpha = stream.light*falloff*(index === 0 ? 1 : .86);
      ctx.drawImage(atlas,stream.tail[index]*sw,index===0 ? sh : 0,sw,sh,
        stream.x-dw/2,y-dh/2,dw,dh);
    }
  }
  ctx.globalAlpha = 1;
}
