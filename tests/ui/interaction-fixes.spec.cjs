const { test, expect } = require('@playwright/test');
const card=(id,x,y,width=100,height=100)=>({id,type:'text',text:id,x,y,width,height});
async function open(page,nodes) {
  await page.addInitScript(()=>{
    window.bridgeMessages=[];
    let version=1;
    window.acquireVsCodeApi=()=>({getState:()=>null,setState(){},postMessage(m){
      window.bridgeMessages.push(m);
      if(m.type==='updateCanvas'||m.type==='saveDocument') setTimeout(()=>window.postMessage({type:'saved',requestId:m.requestId,version:++version,model:{data:m.data,sourceData:m.data}},'*'),10);
    }});
  });
  await page.goto('/');
  await page.evaluate(nodes=>window.postMessage({type:'render',version:1,model:{data:{nodes,edges:[]},sourceData:{nodes,edges:[]}}},'*'),nodes);
  await expect(page.locator('#nodes>.node')).toHaveCount(nodes.length);
}
const node=(page,id)=>page.locator(`.node[data-node-id="${id}"]`);

test('group rename hides the old label and preserves native clipboard and focus',async({page,context},testInfo)=>{
  await context.grantPermissions(['clipboard-read','clipboard-write']);
  await open(page,[{...card('g',0,100,500,300),type:'group',label:'A very long group name behind the editor'}]);
  const old=node(page,'g').locator('.group-label');
  await old.dblclick();
  const input=page.locator('.group-label-editor');
  await expect(input).toBeFocused();
  await expect(old).toBeHidden();
  await page.screenshot({path:testInfo.outputPath('group-rename.png')});
  await input.fill('Copied group title');
  await page.evaluate(()=>{window.editorKeys=[];window.addEventListener('keydown',e=>window.editorKeys.push(e.key.toLowerCase()));});
  const modifier=process.platform==='darwin'?'Meta':'Control';
  await input.press(`${modifier}+a`);await input.press(`${modifier}+c`);
  await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe('Copied group title');
  await input.evaluate(el=>el.blur());
  await expect(input).toBeVisible();
  await input.focus();await input.press('End');await input.press(`${modifier}+v`);
  await expect(input).toHaveValue('Copied group titleCopied group title');
  expect(await page.evaluate(()=>window.editorKeys)).toContain('c');
  expect(await page.evaluate(()=>window.bridgeMessages.some(m=>['clipboardCopy','clipboardPasteRequest'].includes(m.type)))).toBe(false);
  await input.press('Enter');
  await expect(node(page,'g').locator('.group-label')).toHaveText('Copied group titleCopied group title');
});

test('a long drag never saves intermediate positions or stops when a prior save is acknowledged',async({page})=>{
  await open(page,[card('a',0,0),card('b',400,200)]);
  const box=await node(page,'a').boundingBox();
  await page.mouse.move(box.x+40,box.y+40);await page.mouse.down();
  await page.mouse.move(box.x+75,box.y+70);
  await page.waitForTimeout(550);
  expect(await page.evaluate(()=>window.bridgeMessages.filter(m=>m.type==='updateCanvas'))).toHaveLength(0);
  await page.mouse.move(box.x+115,box.y+100);await page.mouse.up();
  await expect.poll(()=>page.evaluate(()=>window.bridgeMessages.filter(m=>m.type==='updateCanvas').length)).toBe(1);
  expect(await page.evaluate(()=>window.CanvasApp.getData().nodes.find(n=>n.id==='a').x)).toBe(75);
});

test('equal-distance guides work with grid enabled and disappear on release',async({page},testInfo)=>{
  await open(page,[card('a',0,0),card('b',150,0),card('m',450,0)]);
  await page.evaluate(()=>window.CanvasApp.setSettings({grid:true,gridSize:20}));
  const box=await node(page,'m').boundingBox();
  await page.mouse.move(box.x+40,box.y+40);await page.mouse.down();
  await page.mouse.move(box.x+40-156,box.y+40,{steps:8});
  await expect(page.locator('#snap-guides .snap-spacing[data-axis="x"]')).toHaveCount(1);
  expect(await page.evaluate(()=>window.CanvasApp.getData().nodes.find(n=>n.id==='m').x)).toBe(300);
  await page.screenshot({path:testInfo.outputPath('equal-spacing.png')});
  await page.mouse.up();await expect(page.locator('#snap-guides>*')).toHaveCount(0);
});

test('rapid undo waits for its model before the next flush and cannot resurrect the saved move',async({page})=>{
  await open(page,[card('a',0,0)]);
  await page.evaluate(async()=>{window.CanvasApp.mutate(d=>d.nodes[0].x=120);await window.CanvasApp.flush();});
  await page.evaluate(()=>{
    // Capture each host request and deliberately delay the authoritative undo model.
    window.undoAck=()=>{
      const m=window.bridgeMessages.filter(m=>m.type==='history').at(-1);
      const data={nodes:[{id:'a',type:'text',text:'a',x:0,y:0,width:100,height:100}],edges:[]};
      window.postMessage({type:'historyApplied',requestId:m.requestId,version:3,model:{data,sourceData:data}},'*');
    };
  });
  await page.keyboard.press('Control+z');await page.keyboard.press('Control+z');
  await expect.poll(()=>page.evaluate(()=>window.bridgeMessages.filter(m=>m.type==='history').length)).toBe(1);
  await page.waitForTimeout(150);
  expect(await page.evaluate(()=>window.bridgeMessages.filter(m=>m.type==='history').length)).toBe(1);
  await page.evaluate(()=>window.undoAck());
  await expect.poll(()=>page.evaluate(()=>window.bridgeMessages.filter(m=>m.type==='history').length)).toBe(2);
  await page.evaluate(()=>window.undoAck());
  await page.waitForTimeout(550);
  expect(await page.evaluate(()=>window.CanvasApp.getData().nodes[0].x)).toBe(0);
  expect(await page.evaluate(()=>window.bridgeMessages.filter(m=>m.type==='updateCanvas').length)).toBe(1);
});


test('older canvases keep cards visible and reachable when colored groups follow their contents',async({page},testInfo)=>{
  const children=[card('output',40,40,180,80),card('input',40,230,180,80)];
  const groups=[{...card('preset',0,0,260,130),type:'group',label:'Output',color:'6'},
    {...card('custom',0,200,260,130),type:'group',label:'Input',color:'#a882ff'}];
  await open(page,[children[0],groups[0],children[1],groups[1]]);
  for(const id of ['preset','custom']){
    const alpha=await node(page,id).evaluate(el=>Number(getComputedStyle(el).backgroundColor.match(/[,/]\s*([\d.]+)\s*\)$/)?.[1]));
    expect(alpha).toBeLessThan(0.15);
  }
  expect(await page.evaluate(()=>window.CanvasApp.getData().nodes.map(n=>n.id))).toEqual(['output','preset','input','custom']);
  await expect(page.locator('#canvas-tools-dialog')).toBeHidden();
  await expect(page.locator('#canvas-controls')).toBeHidden();
  await expect(page.locator('#workspace-toolbar')).toBeHidden();
  await page.screenshot({path:testInfo.outputPath('legacy-groups.png')});
  await node(page,'output').dblclick();await expect(page.locator('.node-text-editor')).toHaveValue('output');
  await page.locator('.node-text-editor').press('Escape');
  await node(page,'custom').locator('.group-label').dblclick();await expect(page.locator('.group-label-editor')).toHaveValue('Input');
});

test('canvas tools are available on demand from the background menu and can be dismissed',async({page})=>{
  await open(page,[card('a',0,0)]);
  await expect(page.locator('#canvas-tools-dialog')).toBeHidden();
  await page.mouse.click(950,550,{button:'right'});
  await page.getByText('Canvas tools…',{exact:true}).click();
  await expect(page.getByRole('dialog',{name:'Canvas tools',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Add files',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Close canvas tools'}).click();
  await expect(page.locator('#canvas-tools-dialog')).toBeHidden();
});
