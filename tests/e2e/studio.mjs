import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const base=process.env.CROWDTURB_STUDIO_URL||'http://127.0.0.1:8873';
const runId=process.env.CROWDTURB_STUDIO_RUN||'preview-1fa5d9789bf049f392a38fa4549a74e4';
const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'chrome'});
const errors=[],requests=[];
const context=await browser.newContext({viewport:{width:1600,height:1000},reducedMotion:'reduce'});
const page=await context.newPage();
page.on('pageerror',e=>errors.push(e.message));
page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/'))requests.push({method:r.method(),url:r.url()});});
const wait=async(fn,label)=>{for(let i=0;i<80;i++){if(await fn())return;await page.waitForTimeout(100);}throw new Error('Timeout: '+label);};
const setRange=async value=>page.getByRole('slider',{name:'回放时刻',exact:true}).evaluate((el,value)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,String(value));el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));},value);
const engine=fn=>page.locator('.scene-host').first().evaluate((el,source)=>Function('engine',`return (${source})(engine)`)(el.__studioScene),fn.toString());
async function open(){await page.goto(`${base}/?run=${runId}`);await page.locator('[data-testid="scene-canvas"]').first().waitFor({timeout:30000});await wait(()=>engine(e=>e.figures.count===36),'initial figures');}
try{
 await open();
 assert.match(await page.locator('.properties').innerText(),/55\.20\s*s[\s\S]*43\.60/);
 assert.equal(await page.locator('.scene-host').count(),1);
 const raw=await (await page.request.get(`${base}/api/workbench/runs/${runId}`)).json();
 const originalHash=raw.run.input_hash;
 const canvas=page.locator('[data-testid="scene-canvas"]').first();

 // Direct scene picking, rather than selecting every object as the staircase.
 await page.locator('.tree-items button').filter({hasText:'中庭服务台'}).first().click();
 assert.equal(await engine(e=>e.props.selected),'facility:0:F1');
 const pick=await engine(e=>{e.scene.updateMatrixWorld(true);const mesh=e.stairRoot.children[9],p=mesh.getWorldPosition(e.camera.position.clone()).project(e.camera),r=e.renderer.domElement.getBoundingClientRect();return{x:r.left+(p.x+1)*r.width/2,y:r.top+(-p.y+1)*r.height/2};});
 await page.mouse.click(pick.x,pick.y);
 await wait(()=>engine(e=>e.props.selected==='stair'),'direct staircase pick');
 assert.equal(await page.locator('.connector-row.active').count(),1);
 assert.ok(Math.abs(await engine(e=>e.props.view.scene.building.stair.right_m-e.props.view.scene.building.stair.left_m)-2.4)<1e-8);
 const identity=await engine(e=>{const a=e.props.view.trajectory.frames.findLast(f=>f.time_s<=e.props.time).agents.find(a=>!e.props.view.trajectory.exit_events.some(x=>x.agent_id===a.agent_id&&x.time_s<=e.props.time));const figure=e.figures.frames[0].agents.find(p=>p.id===a.agent_id);return [a.agent_id,figure.id,a.position_m[0],figure.x,a.position_m[1],figure.y];});
 assert.equal(identity[0],identity[1]);assert.equal(identity[2],identity[3]);assert.equal(identity[4],identity[5]);

 // View mode and selected object persist across task modes.
 await page.getByRole('button',{name:'2D',exact:true}).click();
 await page.getByLabel('查看楼层',{exact:true}).selectOption('1');
 await wait(()=>engine(e=>e.camera.isOrthographicCamera===true),'2D camera');
 await page.getByRole('button',{name:'分析',exact:true}).click();
 assert.equal(await page.getByLabel('查看楼层',{exact:true}).inputValue(),'1');
 assert.equal(await page.locator('.connector-row.active').count(),1);
 assert.equal(await page.getByTestId('current-time').innerText(),'20.00');
 await page.getByRole('button',{name:'显示密度图',exact:true}).click();
 await wait(()=>engine(e=>e.heatLayers.some(l=>l.mesh.visible && l.field.some(v=>v>0))),'real position heat aggregation');
 assert.equal(requests.some(r=>r.url.endsWith('/field')),false);
 await page.getByRole('button',{name:'3D',exact:true}).click();
 await page.getByLabel('查看楼层',{exact:true}).selectOption('-1');
 await wait(()=>engine(e=>e.camera.isPerspectiveCamera===true),'3D camera');
 await page.getByRole('button',{name:'关闭密度图',exact:true}).click();
 await page.getByRole('button',{name:'回放',exact:true}).click();
 await setRange(60);
 await wait(()=>engine(e=>e.figures.count===0),'exact exits hide all figures');
 assert.equal(await page.getByTestId('present-count').innerText(),'0 人');
 await setRange(0);await wait(()=>engine(e=>e.figures.count===72),'initial 72 figures');
 await page.getByRole('button',{name:'下一记录帧',exact:true}).click();
 assert.equal(await page.getByTestId('current-time').innerText(),await engine(e=>e.props.view.trajectory.frames[1].time_s.toFixed(2)));
 await page.getByRole('button',{name:'播放回放',exact:true}).click();
 await wait(async()=>Number(await page.getByTestId('current-time').innerText())>.2,'playback time advances');
 await page.getByRole('button',{name:'暂停回放',exact:true}).click();
 await setRange(20);

 // Bidirectional camera sync, same frame and explicit unrun states.
 await page.getByRole('button',{name:'比较',exact:true}).click();
 await wait(async()=>await page.locator('[data-testid="scene-canvas"]').count()===2,'paired canvases');
 assert.match(await page.locator('.properties').innerText(),/\+1\.76 s[\s\S]*-0\.40 s/);
 const second=page.locator('[data-testid="scene-canvas"]').nth(1),rect=await second.boundingBox();
 await page.mouse.move(rect.x+rect.width*.75,rect.y+rect.height*.72);await page.mouse.down();await page.mouse.move(rect.x+rect.width*.75+55,rect.y+rect.height*.72-18,{steps:8});await page.mouse.up();
 await wait(()=>page.locator('.scene-host').evaluateAll(hosts=>{const [a,b]=hosts.map(h=>h.__studioScene.getPose());return a.position.every((v,i)=>Math.abs(v-b.position[i])<1e-5)&&a.target.every((v,i)=>Math.abs(v-b.target[i])<1e-5);}), 'right-to-left camera sync');
 await page.getByLabel('修改方案',{exact:true}).selectOption('S0001');
 await wait(async()=>await page.locator('[data-testid="scene-canvas"]').count()===1,'unrun candidate has no fake scene results');
 assert.match(await page.locator('.no-results').innerText(),/没有计算结果[\s\S]*超出预算/);
 await page.getByLabel('修改方案',{exact:true}).selectOption('S0002');
 await wait(async()=>await page.locator('[data-testid="scene-canvas"]').count()===2,'return to real candidate');
 await page.screenshot({path:'output/studio-comparison.png',fullPage:true});
 const exportPromise=page.waitForEvent('download');
 await page.getByRole('button',{name:'导出真实比较记录'}).click();
 const exportFile=await exportPromise;assert.match(exportFile.suggestedFilename(),/方案比较/);

 // Changing a draft removes prior results; invalid input doesn't change geometry.
 await page.getByRole('button',{name:'建筑',exact:true}).click();
 await page.getByLabel('楼梯设计宽度',{exact:true}).fill('5');
 await page.getByLabel('楼梯设计宽度',{exact:true}).press('Enter');
 await wait(async()=>/需要修正/.test(await page.getByTestId('layout-check').innerText()),'invalid width remains correctable draft');
 await page.getByRole('button',{name:'撤销修改',exact:true}).click();
 await page.getByLabel('楼梯设计宽度',{exact:true}).fill('1.8');
 await page.getByLabel('楼梯设计宽度',{exact:true}).press('Enter');
 await wait(()=>engine(e=>e.props.native.stair.width_m===1.8),'draft geometry');
 assert.equal(await engine(e=>e.props.geometryOnly&&!e.figures),true);
 await page.getByRole('button',{name:'分析',exact:true}).click();
 assert.match(await page.locator('.toast').innerText(),/上次计算/);
 assert.equal(await engine(e=>e.props.native.stair.width_m),2);
 await page.getByRole('button',{name:'建筑',exact:true}).click();
 assert.equal(await engine(e=>e.props.native.stair.width_m),1.8);
 await page.getByRole('button',{name:'撤销修改',exact:true}).click();
 await wait(()=>engine(e=>e.props.native.stair.width_m===2),'undo restores source');
 await page.getByRole('button',{name:'重做修改',exact:true}).click();
 await wait(()=>engine(e=>e.props.native.stair.width_m===1.8),'redo draft');
 await page.getByRole('button',{name:'撤销修改',exact:true}).click();
 await page.getByRole('button',{name:'回放',exact:true}).click();

 // Real backend validation rejects a disconnected staircase and retains old data.
 const invalid=structuredClone(raw.scene);invalid.stair.lower_y_m=invalid.stair.upper_y_m;
 await page.locator('input[type=file]').setInputFiles({name:'invalid-building.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(invalid))});
 await wait(async()=>await page.getByRole('alert').count()>0,'real invalid geometry rejection');
 assert.match(await page.getByRole('alert').innerText(),/楼梯/);
 await page.getByRole('button',{name:'关闭错误'}).click();
 assert.match(await page.locator('.primary-metric').innerText(),/55\.20/);

 // Desktop and narrow layouts retain access to properties, without page clipping.
 for(const [width,height] of [[1440,900],[1024,820],[390,844]]){
  await page.setViewportSize({width,height});
  if(width<900){
    if(await page.getByRole('button',{name:'收起对象面板'}).isVisible())await page.getByRole('button',{name:'收起对象面板'}).click();
    if(await page.getByRole('button',{name:'收起属性面板'}).isVisible())await page.getByRole('button',{name:'收起属性面板'}).click();
    await page.getByRole('button',{name:'打开属性面板'}).click();
    assert.equal(await page.locator('.properties').isVisible(),true);
    await page.getByRole('button',{name:'收起属性面板'}).click();
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`page clipping ${width}`);
  const controls=await page.locator('.timeline-panel').boundingBox(),status=await page.locator('.app-status').boundingBox();assert.ok(controls.y+controls.height<=status.y+1,`timeline overlap ${width}`);
  await page.screenshot({path:`output/studio-${width}.png`,fullPage:true});
 }

 if(process.env.CROWDTURB_STUDIO_ALLOW_WRITES==='1'){
  await page.setViewportSize({width:1440,height:900});await open();
  if(await page.getByRole('button',{name:'打开属性面板'}).isVisible())await page.getByRole('button',{name:'打开属性面板'}).click();
  await page.getByRole('button',{name:'人群',exact:true}).click();
  await page.getByLabel('一层初始人数',{exact:true}).fill('2');await page.getByLabel('二层初始人数',{exact:true}).fill('2');await page.getByLabel('观察时长',{exact:true}).fill('8');
  await page.getByRole('button',{name:'预览后应用全场设置'}).click();
  await page.getByRole('button',{name:'保存布局',exact:true}).click();
  await wait(async()=>/场景已保存到本地服务/.test(await page.locator('.toast').innerText()),'real save');
  const saved=await (await page.request.get(`${base}/api/workbench/scene/confirmed`)).json();
  assert.equal(saved.building.floors.reduce((n,f)=>n+f.crowd.zones.reduce((n,z)=>n+z.count,0),0),4);
  await page.getByRole('button',{name:'运行仿真',exact:true}).click();
  await page.getByRole('button',{name:'检查并开始计算',exact:true}).click();
  await page.waitForURL(url=>url.searchParams.has('task'),{timeout:15000});
  const taskId=new URL(page.url()).searchParams.get('task');
  await page.reload();
  await page.waitForURL(url=>url.searchParams.get('run')===taskId&&!url.searchParams.has('task'),{timeout:90000});
  await page.locator('[data-testid="scene-canvas"]').first().waitFor({timeout:30000});
  await wait(async()=>await page.getByRole('button',{name:'运行仿真',exact:true}).isEnabled(),'task completed after refresh');
  const computed=await (await page.request.get(`${base}/api/workbench/runs/${taskId}`)).json();
  assert.equal(computed.run.status,'succeeded');assert.notEqual(computed.run.input_hash,originalHash);
  const original=await (await page.request.get(`${base}/api/workbench/runs/${runId}`)).json();assert.equal(original.run.input_hash,originalHash);
  assert.match(await page.locator('.result-context').innerText(),/4 人 · 8 s/);
  assert.equal((await page.locator('.properties').innerText()).includes('55.20'),false);
  console.log('PASS: isolated DB real save, geometry validation, STDDN run, reload reconnection and result identity; original archive preserved',taskId);
 }
 await page.setViewportSize({width:1600,height:1000});await open();
 await page.screenshot({path:'output/studio-workspace.png',fullPage:true});
 assert.deepEqual(errors,[]);
 console.log('PASS: scene picking and tree linkage, preserved view state, true 2D/3D cameras, event counts and playback, bidirectional A/B sync, unrun states, draft isolation/undo, invalid geometry, export, 1440/1024/390 layouts; no pageerror');
}finally{await browser.close();}
