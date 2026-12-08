import { LAND_COVER_CLASSES, LAND_COVER_MAP } from '../constants/landCover';
import type { PolygonFeature } from '../types/api';

export function renderReportMap(features: PolygonFeature[], version: number): string | undefined {
  if (!features.length) return undefined;
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 480;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器无法生成图斑示意图');
  const mercatorY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + Math.max(-85.0511,Math.min(85.0511,lat)) * Math.PI / 360));
  const shapes = features.map(({geometry,properties}) => ({
    color: LAND_COVER_MAP[properties.class_id],
    parts: (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates)
      .map((part) => part.map((ring) => ring.map(([lon,lat]) => [lon * Math.PI / 180, mercatorY(lat)]))),
  }));
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const shape of shapes) for (const part of shape.parts) for (const ring of part) for (const [x,y] of ring) {
    west=Math.min(west,x); east=Math.max(east,x); south=Math.min(south,y); north=Math.max(north,y);
  }
  const scale = Math.min(870/Math.max(east-west,1e-12),330/Math.max(north-south,1e-12));
  ctx.fillStyle = '#f2f4f1'; ctx.fillRect(0,0,960,480);
  for (const shape of shapes) for (const part of shape.parts) {
    ctx.beginPath();
    for (const ring of part) {
      ring.forEach(([x,y],i) => {
        const px=480+(x-(west+east)/2)*scale, py=230-(y-(north+south)/2)*scale;
        if (i===0) ctx.moveTo(px,py); else ctx.lineTo(px,py);
      });
      ctx.closePath();
    }
    ctx.fillStyle=shape.color.color; ctx.fill('evenodd'); ctx.strokeStyle=shape.color.borderColor; ctx.lineWidth=1; ctx.stroke();
  }
  ctx.fillStyle = '#263843'; ctx.font = '600 22px "Microsoft YaHei", sans-serif';
  ctx.fillText('图斑分布 · v' + version,20,30); ctx.fillText('↑ N',885,30);
  ctx.fillStyle='#ffffff'; ctx.fillRect(0,424,960,56);
  ctx.font='18px "Microsoft YaHei", sans-serif';
  LAND_COVER_CLASSES.forEach((c,i) => {const x=20+i*134;ctx.fillStyle=c.color;ctx.fillRect(x,444,18,18);ctx.fillStyle='#263843';ctx.fillText(c.label,x+25,460);});
  return canvas.toDataURL('image/png');
}
