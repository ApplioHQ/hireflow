"use strict";
// Trusted scene renderer. Hermes provides plain text and chooses illustrations by name.
const fs = require("node:fs");
const path = require("node:path");
const {spawn} = require("node:child_process");
const {once} = require("node:events");
const {chromium} = require("playwright-core");

async function setup({brief,theme,format,mark}) {
  // Draw on a 1200 x 630 artboard. All lettering is typeset here, never rasterized by a model.
  const canvas=document.createElement("canvas");
  const scale=format==="gif" ? 0.8 : 1;
  canvas.width=1200*scale;
  canvas.height=630*scale;
  const c=canvas.getContext("2d",{alpha:false});
  c.scale(scale,scale);
  c.lineJoin="round";
  c.lineCap="round";
  const dark=theme==="ink";
  const ink=dark?"#101824":"#20231e", paper=dark?"#efe7d0":"#f6efdb";
  const bg=dark?"#182334":paper, fg=dark?paper:ink;
  const red=dark?"#f89669":"#da482a", mid=dark?"#b5c4bf":"#d9cfb4";
  const serif='"Baskerville","Times New Roman",serif', sans='"Helvetica Neue",Arial,sans-serif';
  // Decode the homepage mark once. Preserve its transparent edges and native
  // padding, and use the same silhouette for the dark-on-paper variant.
  const logo=new Image();
  logo.src="data:image/png;base64,"+mark;
  await logo.decode();
  const stamp=document.createElement("canvas");
  stamp.width=logo.naturalWidth;
  stamp.height=logo.naturalHeight;
  const g=stamp.getContext("2d");
  g.drawImage(logo,0,0);
  if (!dark) {
    g.globalCompositeOperation="source-in";
    g.fillStyle="#1c1c1c";
    g.fillRect(0,0,stamp.width,stamp.height);
  }
  const tau=Math.PI*2;
  let seed=73;
  for (const ch of brief.title) seed=(Math.imul(seed,31)+ch.charCodeAt(0))>>>0;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const tile=(w,h,draw)=>{
    const el=document.createElement("canvas"); el.width=w; el.height=h;
    draw(el.getContext("2d"));
    return c.createPattern(el,"repeat");
  };
  function screen(color,radius) {
    return tile(6,6,g=>{
      g.fillStyle=color;
      for(const [x,y] of [[1.5,1.5],[4.5,4.5]]) {
        g.beginPath(); g.arc(x,y,radius,0,tau); g.fill();
      }
    });
  }
  const dots=screen(ink,1.05), fine=screen(ink,.62), highlight=screen(paper,.87);
  const hatching=tile(6,6,g=>{
    g.lineWidth=1.65; g.strokeStyle=ink;
    for(const x of [-6,0,6]) {g.beginPath(); g.moveTo(x,6); g.lineTo(x+6,0); g.stroke();}
  });
  // Fixed grain keeps the image steady on the animated exports.
  const grain=tile(397,389,g=>{
    const data=g.createImageData(397,389);
    for (let i=0;i<data.data.length;i+=4) {
      data.data.fill(random()>.56?255:0,i,i+3);
      data.data[i+3]=random()**3*28;
    }
    g.putImageData(data,0,0);
    for(let i=0;i<360;i++) {
      g.fillStyle=random()>.5?"#fff6dc55":"#15120b30";
      g.fillRect(random()*397,random()*389,.4+random()*2,.45+random()*.8);
    }
  });

  function path(d,fill=null,stroke=ink,w=2.5) {
    const p=typeof d==="string"?new Path2D(d):d;
    if(fill) {c.fillStyle=fill;c.fill(p);}
    if(stroke) {c.strokeStyle=stroke;c.lineWidth=w;c.stroke(p);}
  }
  const rect=(x,y,w,h,fill,stroke=null,r=0,lw=2)=>{
    const p=new Path2D();p.roundRect(x,y,w,h,r);path(p,fill,stroke,lw);
  };
  const oval=(x,y,rx,ry,fill,stroke=null,lw=2)=>{
    const p=new Path2D();p.ellipse(x,y,rx,ry,0,0,tau);path(p,fill,stroke,lw);
  };
  const line=(x,y,u,v,color=ink,width=2)=>path("M"+x+" "+y+"L"+u+" "+v,null,color,width);
  function plane(x,y,a,b,d,e,draw) {
    c.save(); c.transform(a,b,d,e,x,y); draw(); c.restore();
  }
  function letters(str,x,y,font,color=ink,spacing=0,width=1200) {
    c.font=font; c.letterSpacing=spacing+"px"; c.fillStyle=color;
    c.fillText(str,x,y,width);
  }

  // The monitor, screen, keyboard and cable share the same oblique projection.
  function computer(t,still) {
    path("M76 398l136-61 326 43-151 75z",dark?ink:hatching,null);
    path("M98 368Q72 403 134 416C144 422 128 436 97 431C28 420 18 452 52 469",null,ink,9);
    path("M98 366Q72 401 134 414C144 420 128 434 97 429C28 418 18 450 52 467",null,mid,2);
    path("M105 344L395 379V409L356 425L105 391Z",ink);
    path("M105 364L356 394L470 348V381L355 423L105 390Z",mid);
    path("M105 364L356 394L470 348V381L355 423L105 390Z",dots,ink);
    path("M354 394L470 347V383L354 424Z",ink);
    // Housing, folded seams and ventilation slots
    path("M82 68L203 25Q210 22 218 23L480 56Q493 58 493 73L486 332Q486 343 475 348L363 393Z",paper,ink,3);
    const side="M368 110L492 65L486 332Q486 343 475 348L363 393Z";
    path(side,mid);path(side,dots);
    path("M384 103L379 386M468 74L463 352",null,ink,1.5);
    for(let j=0;j<15;j++) {
      const x=396+j*4.25,y=137-j*1.54;
      line(x,y,x-1,y+45,ink,2.5); line(x-3,y+151,x-4,y+194,ink,2.5);
    }
    for(let i=0;i<12;i++) line(203+13*i,35+1.65*i,161+13*i,50+1.65*i,ink,3);
    plane(72,70,1,.126,-.018,1,()=>{
      rect(0,0,302,290,paper,ink,13,3.6);
      rect(9,10,284,270,null,ink,8,1.3);
      rect(19,21,264,197,ink,ink,15);
      rect(21,24,260,192,mid,null,14);
      rect(21,24,260,192,hatching,null,14);
      rect(30,34,242,172,ink,ink,20);
      rect(35,39,232,162,null,paper,17,1);
      const lines=[[0,65,41],[15,45,77],[30,33,69],[30,62,25],[15,24,0],[0,18,0]];
      const amount=still?7:Math.min(7,t*9);
      lines.forEach(([indent,first,second],i)=>{
        const n=Math.max(0,Math.min(1,amount-i));
        if(!n) return;
        const x=56+indent,y=59+16*i;
        rect(x,y,first*n,6,i===0||i===2?red:paper);
        if(second) rect(x+first+7,y,second*n,6,i===1?red:mid);
      });
      if(still || Math.floor(t*16)%2===0) rect(57,59+16*Math.min(6,Math.floor(amount)),10,14,red);
      rect(208,241,65,7,ink,null,2);
      rect(224,248,35,3,mid);
      rect(32,238,26,16,red,ink,2,1.5);
      for(let j=0;j<3;j++)line(38+j*6,241,35+j*6,251,paper,1.6);
      oval(188,245,4,4,ink);
      line(4,284,296,284,ink,1);
    });
    // Tapered key caps with individually inked legends.
    plane(92,410,1,.123,-.83,.61,()=>{
      path("M0 0H323L343 23V113H21L0 91Z",ink);
      path("M0 0H323V90H0Z",paper,ink,3);
      path("M0 90H323L343 113H21Z",mid,ink);
      path("M0 90H323L343 113H21Z",dots,ink);
      rect(9,7,305,75,ink);
      for(let row=0;row<5;row++) {
        const widths=row===4?[30,25,24,123,24,24,30]:[16+row*5,...Array(12).fill(18),24-row*5];
        let x=11;
        widths.forEach((w,col)=>{
          const y=row*14.6+9;
          rect(x,y,w,12,mid,ink,1,1);
          rect(x,y,w-2,9,paper,ink,1,1);
          if(row!==4) line(x+4,y+3,x+7+(col%3),y+3,ink,1.6);
          x+=w+3;
        });
      }
    });
    path("M473 344C572 375 499 419 458 435S424 453 434 463",null,ink,5);
    plane(428,465,1,.12,-.64,.66,()=>{
      rect(0,3,58,79,ink,ink,17);rect(-4,-5,58,78,paper,ink,17,3);
      rect(-2,39,53,32,fine,null,16);line(-3,22,54,22);line(24,-5,24,22);
    });
  }
  function typewriter(t,still) {
    oval(286,468,248,39,dark?ink:hatching);
    plane(280,285,.99,-.09,.09,.99,()=>{
      const feed=still?0:20-4*Math.floor(6*t);
      const shift=still?0:18-36*((6*t)%1);
      // Carriage, roller knobs, paper bail and return lever
      plane(shift,0,1,0,0,1,()=>{
        rect(-222,-107,444,23,mid,ink,4);
        for(const sign of [-1,1]) {
          rect(sign*220-13,-118,26,43,ink,ink,7);
          for(let i=0;i<4;i++)line(sign*220-9,-113+i*10,sign*220+8,-113+i*10,paper,1.5);
        }
        rect(-194,-140,388,92,ink,ink,11);
        path("M-133 -81L-151 "+(-239+feed)+"H137L148 -81Z",paper,ink,3);
        plane(-120,-207+feed,1,0,.1,1,()=>{
          rect(0,0,92,9,ink);
          for (let i=0;i<6;i++) {
            const w=[206,228,181,211,224,115][i];
            if (!still && i>6*t) break;
            for(let j=0;j<w-8;j+=9) {
              if((j/9+2*i)%7!==0) rect(j,22+12*i,7,3+(i+j)%3,ink);
            }
          }
          line(-3,52,183,50,red,3);
        });
        path("M-177 -77L-197 -159H-239V-171H-182L-156 -79Z",mid,ink,3);
        rect(-185,-104,370,6,paper,ink,3);
        for(const x of [-95,90])rect(x,-111,26,21,ink,ink,5);
      });
      path("M-192 -80Q-186 -89 -170 -89H170Q187 -89 192 -80L228 129V164Q228 185 202 185H-202Q-228 185 -228 164V129Z",ink);
      const body="M-192 -85H192L228 126Q232 155 200 155H-200Q-232 155 -228 126Z";
      path(body,red,ink,4);
      path("M-227 149L-192 -82H192L201 -33Q0 59 -201 -31Z",dots,null);
      path("M-131 -67Q-126 18 0 18Q126 18 131 -67Z",ink,ink,5);
      for(let i=-24;i<=24;i++) {
        const a=i*.061;
        line(130*Math.sin(a),-66+75*Math.cos(a),23*Math.sin(a),-76+26*Math.cos(a),paper,1.25);
      }
      for(const sign of [-1,1]) {
        oval(164*sign,-42,20,18,ink);oval(164*sign,-42,9,8,mid);oval(164*sign,-42,5,4,ink);
        for(let i=0;i<4;i++)line(sign*147,-10+6*i,sign*179,-10+6*i,ink,2);
      }
      rect(-13,-88,26,22,mid,ink,3);
      path("M-185 24H185L205 138H-205Z",ink,ink,4);
      const keys=["1234567890","QWERTYUIOP","ASDFGHJKL","ZXCVBNM"];
      keys.forEach((s,i)=>{
        [...s].forEach((letter,j)=>{
          const x=(j-(s.length-1)/2)*33+(i===1?7:0), y=35+i*26;
          const strike=!still && Math.floor(t*48)%s.length===j && Math.floor(t*48)%4===i;
          oval(x,y,14,11,strike?red:paper);
          oval(x,y,11,9,null,ink,1);
          letters(letter,x-4,y+4,"bold 12px Courier,monospace",ink);
        });
      });
      rect(-110,127,220,14,paper,ink,7);
      line(-199,166,199,166,paper,1.3);
    });
  }

  function files(t,still) {
    path("M14 422L235 344L539 398L310 520Z",dark?ink:hatching,null);
    const lid="M63 132L235 37L497 79L326 178Z";
    path(lid,paper); path(lid,fine);
    const side="M326 178L497 79V362L326 469Z";
    path(side,mid);path(side,hatching);
    path("M63 132L326 178V469L63 421Z",paper,ink,3.5);
    function drawer(x,y) {
      plane(x,y,1,.18,0,1,()=>{
        rect(0,0,242,126,mid,ink,2,3);
        rect(3,4,235,116,paper,ink,1,1.5);
        for(let i=0;i<4;i++)line(16,16+i*6,44,16+i*6,ink,2.5);
        rect(72,20,98,40,mid,ink,2);
        rect(78,25,86,27,paper,ink,1);
        for(let i=0;i<2;i++)line(89,34+i*7,145-i*16,34+i*7,ink,2);
        rect(80,78,82,17,ink,ink,3);rect(76,74,82,11,red,ink,2);
        oval(207,85,9,9,mid,ink);rect(205,81,4,9,ink);
      });
    }
    drawer(74,281);
    path("M74 143L316 187V315L74 271Z",ink);
    const dx=still?69:62+10*Math.sin(t*tau);
    plane(-dx,dx*.59,1,0,0,1,()=>{
      path("M316 205l"+dx+" "+(-dx*.59)+"v110l"+(-dx)+" "+(dx*.59)+"Z",ink);
      c.save();
      c.clip(new Path2D("M0 -50H"+(315+dx)+"V165L315 264L50 225Z"));
      for(let i=0;i<7;i++) {
        const x=151-i*12,y=135+i*7-(i===2?(still?63:53-24*Math.cos(t*tau)):0);
        plane(x,y,1,.18,-.06,1,()=>{
          const tab=10+(i%3)*68;
          const outline="M0 130V0H"+tab+"l6-14h51l6 14H225V130Z";
          path(outline,i===2?red:paper,ink,2.5);
          line(tab+13,-7,tab+46,-7,ink,1.5);
          if(i===2) {
            rect(18,12,111,7,ink);line(18,27,168,27,ink,2);line(18,35,147,35,ink,2);
          }
        });
      }
      c.restore();
      drawer(74,143);
    });
    // A folded index slip resting on top
    path("M174 104L242 66L375 87L309 126Z",paper);
    for(let i=0;i<4;i++)line(243-11*i,74+i*6,343-11*i,90+i*6,ink,1.7);
  }

  function phone(t,still) {
    oval(288,404,242,46,dark?ink:dots);
    plane(292,296,.995,-.094,.094,.995,()=>{
      path("M-154 -106H154L199 84V114Q198 140 176 140H-176Q-198 140 -199 114V84Z",ink,ink,4);
      path("M-178 116Q-208 116 -199 72L-151 -113Q-147 -137 -117 -137H117Q147 -137 151 -113L199 72Q208 116 178 116Z",red,ink,4);
      path("M-147 -113L-188 82Q-195 108 -168 110H169Q192 107 189 83L144 -112L115 72H-115Z",dots,null);
      oval(0,9,122,89,ink,ink,3);
      oval(0,0,122,89,paper,ink,4);
      plane(0,0,1,0,0,.73,()=>{
        c.rotate(still?0:.65*(1-Math.cos(t*tau*2)));
        for(let i=0;i<10;i++){
          const a=i*.50-.27;
          const x=90*Math.cos(a),y=-90*Math.sin(a);
          oval(x,y,15,15,ink);
          letters(String((i+1)%10),x-6,y+7,"bold 19px Arial",paper);
        }
        oval(0,0,58,58,mid,ink,3);
        oval(0,0,48,48,paper,ink,2);
        line(-37,-12,37,-12);line(-37,13,37,13);
      });
      path("M76 75L62 44L73 38L111 62Z",mid,ink,3);
      const cord="M-170 -100 C-292 -11 -180 172 -102 193 S102 178 115 132";
      path(cord,null,ink,15);
      c.lineCap="butt"; c.setLineDash([2,4]);path(cord,null,paper,11);c.setLineDash([]); c.lineCap="round";
      plane(0,still?0:Math.sin(t*tau*3)*2,1,0,0,1,()=>{
        const handset="M-215 -103Q-217 -180 -159 -192Q0 -219 159 -192Q217 -180 215 -103L124 -85Q118 -144 76 -146H-76Q-118 -144 -124 -85Z";
        path(handset,ink,ink,5);
        path("M-201 -149Q-193 -179 -150 -185Q0 -209 150 -185Q192 -180 202 -149Q156 -183 0 -180Q-153 -182 -201 -149Z",highlight,null);
        for(const s of [-1,1]) {
          plane(169*s,-91,1,.19*s,-.19*s,1,()=>{
            rect(-57,-25,114,53,ink,ink,17);
            line(-54,1,54,1,paper,2);
            line(-52,7,52,7,paper,1);
          });
        }
      });
      for(let i=0;i<3;i++) {
        const y=-222-i*13;
        line(123+i*16,y,130+i*19,y-14,red,4);
      }
    });
  }

  // Try all word breaks for the headline. Prefer balanced lines and avoid stranding a short preposition.
  function fit(str,width,limit,size,min,font,tracking) {
    const words=str.split(/\s+/);
    for (;size>=min;size-=2) {
      c.font=font(size);
      c.letterSpacing=size*tracking+"px";
      const best=[{cost:0,lines:[]}];
      for(let end=1;end<=words.length;end++) {
        for(let start=end-1;start>=0;start--) {
          const s=words.slice(start,end).join(" ");
          const w=c.measureText(s).width;
          if(w>width)break;
          const prev=best[start];
          if(!prev || prev.lines.length>=limit)continue;
          const penalty=end<words.length && /\b(?:a|an|the|to|of|with|for|my|and|in)$/i.test(s) ? .18 : 0;
          const cost=prev.cost+(1-w/width)**2+penalty;
          if(!best[end] || best[end].cost>cost) best[end]={cost,lines:[...prev.lines,s]};
        }
      }
      if(best[words.length])return {size,lines:best[words.length].lines};
    }
    // Fall back to grapheme boundaries for unspaced languages and long technical names.
    c.font=font(min);
    const lines=[""];
    for(const {segment} of new Intl.Segmenter().segment(str)) {
      if (c.measureText(lines.at(-1)+segment).width>width && lines.length<limit) lines.push("");
      lines[lines.length-1]+=segment;
    }
    return {size:min,lines};
  }

  const still=format==="png";
  const subject=brief.subject;
  const draw={computer,typewriter,phone,files}[subject];
  const heading=size=>"600 "+size+"px "+serif;
  const body=size=>"400 "+size+"px "+sans;
  const title=fit(brief.title,540,3,88,38,heading,-.022);
  const decks=(still ? [brief.excerpt] : brief.parts.map(p=>p.detail))
    .filter(Boolean).map(s=>fit(s,506,3,26,18,body,0));
  const height=title.size*title.lines.length*.99;
  const top=(decks.length ? 294 : 337)-height/2;
  window.frame = phase => {
    const t=Math.max(0,phase);
    rect(0,0,1200,630,bg);
    title.lines.forEach((s,i)=>letters(s,61,top+title.size*(.78+i*.99),heading(title.size),fg,-title.size*.022,540));
    if(decks.length) {
      const beat=Math.min(decks.length-1,Math.floor(t*3));
      const deck=decks[beat], baseline=Math.min(482,top+height+63);
      if (!still) {
        letters(brief.parts[beat].label,65,baseline-16,"bold 20px "+sans,red,0,505);
      } else {
        line(66,baseline-20,128,baseline-20,red,4);
      }
      deck.lines.forEach((s,i)=>letters(s,65,baseline+19+i*deck.size*1.22,body(deck.size),fg,0,506));
    }
    plane(620,46,1,0,0,1,()=>draw(t,still));
    rect(0,0,1200,630,grain);
    // Print after the grain so the logo stays clear in every frame.
    c.imageSmoothingQuality="high";
    c.drawImage(stamp,53,36,64,64);
    letters("Applio",120,79,'700 32px Sora, -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif',dark?"#fff":"#1c1c1c",-.8);
    return canvas.toDataURL("image/png").split(",")[1];
  };
}

async function main(req) {
  const mark=fs.readFileSync(path.join(__dirname,"../marketing/applio-mark.png"),"base64");
  const chrome=await chromium.launch({executablePath:req.chrome,chromiumSandbox:true,headless:true});
  try {
    const page=await chrome.newPage();
    await page.evaluate(setup,{...req,mark});
    const frame=async phase=>Buffer.from(await page.evaluate(p=>window.frame(p),phase),"base64");
    if(req.format==="png") return fs.writeFileSync(req.dest,await frame(-1));
    const gif=req.format==="gif", fps=gif?12:24;
    const opts=gif ? ["-filter_complex","split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer","-loop","0"]
      : ["-c:v","libx264","-preset","veryfast","-crf","18","-pix_fmt","yuv420p","-movflags","+faststart"];
    const proc=spawn("ffmpeg",["-v","error","-framerate",String(fps),"-f","image2pipe","-c:v","png","-i","pipe:0",...opts,req.dest],{stdio:["pipe","ignore","inherit"]});
    const done=once(proc,"close");
    proc.stdin.on("error",()=>{});
    try {
      for(let i=0;i<fps*8;i++) {
        const pixels=await frame(i/(fps*8));
        if (proc.stdin.destroyed) throw Error("Encoder stopped");
        if (!proc.stdin.write(pixels)) await once(proc.stdin,"drain");
      }
    } finally {proc.stdin.end();}
    if ((await done)[0]!==0) throw Error("Encoding failed");
  } finally {await chrome.close();}
}
main(JSON.parse(fs.readFileSync(0,"utf8"))).catch(err=>{console.error(err);process.exitCode=1;});
