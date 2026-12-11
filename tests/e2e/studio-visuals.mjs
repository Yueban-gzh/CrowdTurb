import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const base=process.env.CROWDTURB_STUDIO_URL||'http://127.0.0.1:8873';
const run=process.env.CROWDTURB_STUDIO_RUN||'preview-c4f8b2e83e624e72ac60ac86a86dd3a0';
const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'chrome'});
const page=await browser.newPage({viewport:{width:1600,height:1000},reducedMotion:'reduce'});
const errors=[],writes=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='POST')writes.push(r.url());});
const wait=async(fn,label)=>{for(let n=0;n<80;n++){if(await fn())return;await page.waitForTimeout(100);}throw Error('Timeout: '+label);};
const engine=fn=>page.locator('.scene-host').first().evaluate((el,source)=>Function('e',`return (${source})(e)`)(el.__studioScene),fn.toString());
async function labelsAreClear(){
 const result=await page.locator('.scene-host').evaluateAll(hosts=>hosts.map(host=>{
  const h=host.getBoundingClientRect(),nodes=[...host.querySelectorAll('.scene-label')].filter(el=>getComputedStyle(el).visibility==='visible'),rects=nodes.map(el=>el.getBoundingClientRect());
  const overlapping=rects.some((a,i)=>rects.slice(i+1).some(b=>a.x<b.right+3&&a.right+3>b.x&&a.y<b.bottom+3&&a.bottom+3>b.y));
  const outside=rects.some(r=>r.x<h.x-1||r.right>h.right+1||r.y<h.y-1||r.bottom>h.bottom+1);
  return{count:nodes.length,overlapping,outside};
 }));
 result.forEach(r=>{assert.equal(r.overlapping,false,'label overlap');assert.equal(r.outside,false,'label outside its viewport');});return result;
}
try{
 await page.goto(`${base}/?run=${run}`);await page.locator('[data-testid="scene-canvas"]').first().waitFor({timeout:30000});
 await wait(()=>engine(e=>e.annotations.nodes.size>=4),'default callouts');
 const initial=await engine(e=>({native:JSON.stringify(e.props.native),input:e.props.view.trajectory.input_hash,agents:e.figures.frames[0].agents.map(a=>[a.id,a.x,a.y]),count:e.figures.count}));
 await labelsAreClear();
 assert.equal(await page.locator('.scene-label[data-object-id="floor:0"]').isVisible(),true);
 assert.equal(await page.locator('.scene-label[data-object-id="floor:1"]').isVisible(),true);
 assert.equal(await engine(e=>e.outline.isGroup&&e.outline.children.length>5),true);
 const distinct=await engine(e=>{const colors={};for(const [m,s] of e.appearances)if(!colors[s.id])colors[s.id]=s.base.getHex();return [colors['floor:0'],colors['wall:0:SW1'],colors['facility:0:F1'],colors['facility:0:F4'],colors['stair']];});
 assert.equal(new Set(distinct).size,5,'floor/wall/counter/bench/stair materials distinguishable');
 await page.screenshot({path:'output/studio-materials-default.png',fullPage:true});
 await page.getByRole('button',{name:'构件配色图例',exact:true}).click();assert.match(await page.locator('.material-legend').innerText(),/服务台.*亭台[\s\S]*座椅/);await labelsAreClear();
 await page.getByRole('button',{name:'关闭配色图例',exact:true}).click();
 // Hover only adds the object actually under the pointer; callouts cannot steal picks.
 const counter=await engine(e=>{const mesh=e.objectGroups.get('facility:0:F1').at(-1),p=mesh.getWorldPosition(e.camera.position.clone()).project(e.camera),r=e.renderer.domElement.getBoundingClientRect();return{x:r.x+(p.x+1)*r.width/2,y:r.y+(1-p.y)*r.height/2};});
 await page.mouse.move(counter.x,counter.y);await wait(()=>engine(e=>e.hovered==='facility:0:F1'),'counter hover');
 await page.mouse.click(counter.x,counter.y);await wait(()=>engine(e=>e.props.selected==='facility:0:F1'),'counter pick through labels');
 assert.match(await page.locator('.scene-label.is-selected').innerText(),/中庭服务台/);
 const before=await engine(e=>e.camera.position.distanceTo(e.controls.target));
 await page.getByRole('button',{name:'定位所选构件',exact:true}).click();
 await wait(()=>engine(e=>e.camera.position.distanceTo(e.controls.target)<20),'focus camera');
 assert.ok(await engine(e=>e.camera.position.distanceTo(e.controls.target))<before);
 assert.equal(await page.getByTestId('current-time').innerText(),'20.00');
 await page.screenshot({path:'output/studio-materials-focus.png',fullPage:true});
 await page.getByRole('button',{name:'适应全场',exact:true}).click();
 await wait(()=>engine(e=>e.camera.position.distanceTo(e.controls.target)>60),'fit camera persists after focus');
 await page.locator('.connector-row').click();await page.mouse.move(250,160);
 await page.getByRole('button',{name:'构件标签',exact:true}).click();assert.equal(await page.locator('.scene-annotations').isVisible(),false);
 await page.getByRole('button',{name:'构件标签',exact:true}).click();await labelsAreClear();
 const saturation=()=>engine(e=>{const selected=[...e.appearances].filter(([m,s])=>s.id==='facility:0:F1');return selected.map(([m])=>m.color.getHSL({}).s).reduce((a,b)=>a+b,0)/selected.length;});
 const beforeHeat=await saturation();await page.getByRole('button',{name:'分析',exact:true}).click();await page.getByRole('button',{name:'显示密度图',exact:true}).click();
 await wait(()=>engine(e=>e.heatMesh.count>0&&e.heatMesh.visible),'density drawn');assert.ok(await saturation()<beforeHeat,'building material saturation reduced for analysis');
 await page.getByRole('button',{name:'构件配色图例',exact:true}).click();assert.match(await page.locator('.material-legend').innerText(),/建筑配色已减弱/);await labelsAreClear();
 const overlayOverlap=await page.evaluate(()=>{const a=document.querySelector('.heat-legend').getBoundingClientRect(),b=document.querySelector('.material-legend').getBoundingClientRect();return a.x<b.right&&a.right>b.x&&a.y<b.bottom&&a.bottom>b.y;});assert.equal(overlayOverlap,false,'density scale must remain readable beside material explanation');
 assert.match(await page.locator('.heat-legend').innerText(),/不着色[\s\S]*6\+/);
 const heatCheck=await page.locator('.scene-host').first().evaluate(async el=>{
   const e=el.__studioScene,{densityHex}=await import('/src/visuals.mjs'),raw=e.props.view.trajectory,s=e.props.view.scene,f=raw.frames.findLast(f=>f.time_s<=e.props.time),cells=new Map();
   for(const a of f.agents){const ix=Math.floor((a.position_m[0]-s.grid.origin[0])/s.grid.dx),iy=Math.floor((a.position_m[1]-s.grid.origin[1])/s.grid.dy),key=iy*s.grid.nx+ix;cells.set(key,(cells.get(key)||0)+1);}
   const first=[...cells].sort((a,b)=>a[0]-b[0])[0],sample=[...e.appearances.keys()][0].color.clone(),expected=sample.clone().setHex(densityHex(first[1]/s.grid.dx/s.grid.dy));e.heatMesh.getColorAt(0,sample);
   return Math.max(...['r','g','b'].map(k=>Math.abs(sample[k]-expected[k])));
 });assert.ok(heatCheck<1e-6,'cell color matches the shared legend ramp');
 await page.screenshot({path:'output/studio-materials-heat.png',fullPage:true});
 await page.getByRole('button',{name:'关闭配色图例',exact:true}).click();await page.getByRole('button',{name:'关闭密度图',exact:true}).click();
 const after=await engine(e=>({native:JSON.stringify(e.props.native),input:e.props.view.trajectory.input_hash,agents:e.figures.frames[0].agents.map(a=>[a.id,a.x,a.y]),count:e.figures.count}));assert.deepEqual(after,initial,'display changes do not mutate source geometry or people');
 await page.getByRole('button',{name:'比较',exact:true}).click();await wait(async()=>await page.locator('.scene-host').count()===2,'paired views');await labelsAreClear();await page.screenshot({path:'output/studio-materials-comparison.png',fullPage:true});
 for(const [width,height] of [[1440,900],[1024,820],[390,844]]){
  await page.setViewportSize({width,height});await page.waitForTimeout(250);await labelsAreClear();
  const controls=await page.locator('.canvas-toolbar button').evaluateAll(nodes=>nodes.filter(n=>getComputedStyle(n).display!=='none').map(n=>({label:n.getAttribute('aria-label')||n.innerText,x:n.getBoundingClientRect().x,right:n.getBoundingClientRect().right})));
  controls.forEach(c=>assert.ok(c.x>=0&&c.right<=width+1,`toolbar clipped ${width}: ${c.label}`));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.screenshot({path:`output/studio-materials-${width}.png`,fullPage:true});
 }
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
 console.log('PASS: differentiated materials, floor/exit/stair callouts, label collision/bounds, pointer picking, focus/time preservation, analysis desaturation/shared density ramp, unchanged source geometry/people, synchronized comparison and 1440/1024/390 controls; no API writes or pageerror');
}catch(e){await page.screenshot({path:'output/studio-materials-failure.png',fullPage:true}).catch(()=>{});throw e;}finally{await browser.close();}
