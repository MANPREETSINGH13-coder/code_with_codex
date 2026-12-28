import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
const table=Array.from({length:256},(_,n)=>{
  for(let k=0;k<8;k++) n=n&1 ? 0xedb88320^(n>>>1) : n>>>1;
  return n>>>0;
});
function chunk(type,data) {
  const name=Buffer.from(type), size=Buffer.alloc(4), crc=Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  let c=0xffffffff;
  for(const byte of Buffer.concat([name,data])) c=table[(c^byte)&255]^(c>>>8);
  crc.writeUInt32BE((c^0xffffffff)>>>0);
  return Buffer.concat([size,name,data,crc]);
}
for(const n of [192,512]) {
  const pixels=Buffer.alloc(n*(n*4+1));
  for(let y=0;y<n;y++) for(let x=0;x<n;x++) {
    const i=y*(n*4+1)+1+x*4, t=(x+y)/(2*n), dx=Math.abs(x/n-.5), dy=Math.abs(y/n-.5);
    const cross=(dx<.105&&dy<.30)||(dy<.105&&dx<.30);
    pixels[i]=cross?255:Math.round(15+90*t);
    pixels[i+1]=cross?255:Math.round(175-95*t);
    pixels[i+2]=cross?255:Math.round(215+30*t);pixels[i+3]=255;
  }
  const header=Buffer.alloc(13);header.writeUInt32BE(n,0);header.writeUInt32BE(n,4);
  header[8]=8;header[9]=6;
  const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
    chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
  writeFileSync(new URL('../public/icon-'+n+'.png',import.meta.url),png);
}
