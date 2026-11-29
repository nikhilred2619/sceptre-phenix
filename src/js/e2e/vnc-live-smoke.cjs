const { chromium } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const zlib = require('node:zlib');
const base = 'http://127.0.0.1:3000';
const api = base + '/api/v1/experiments/vnc-demo/vms';
const out = process.env.VNC_EVIDENCE;
fs.mkdirSync(out, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function call(vm, path, method = 'GET', data, token = process.env.ADMIN_TOKEN, status = 200) {
  const res = await fetch(api + '/' + vm + '/vnc/' + path, {
    method, headers: { 'X-Phenix-Auth-Token': 'Bearer ' + token, 'Content-Type': 'application/json' },
    ...(data === undefined ? {} : { body: JSON.stringify(data) })
  });
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(res.status, status, method + ' ' + vm + '/' + path + ': ' + buf.toString().slice(0,500));
  console.log(method, vm, path, res.status);
  return buf;
}
const json = b => JSON.parse(b.toString());
(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:1000}});
    await page.goto(base+'/signin');
    await page.locator('.signin-form input[type="text"]').fill('vnc-test-admin');
    await page.locator('.signin-form input[type="password"]').fill(process.env.ADMIN_PASS);
    await page.getByRole('button',{name:'Submit'}).click();
    await page.waitForURL('**/experiments', {timeout:30000});
    for (const vm of ['rec-src','rec-dst']) {
      let row;
      for(let i=0;i<30;i++) {
        const res = await fetch(api+'/'+vm, {headers:{'X-Phenix-Auth-Token':'Bearer '+process.env.ADMIN_TOKEN}});
        if(res.ok) { row=await res.json(); if(row.state==='RUNNING') break; }
        await sleep(2000);
      }
      assert.equal(row?.state,'RUNNING',vm+' must be RUNNING');
      console.log(vm, row.state);
    }
    await page.goto(base+'/experiment/vnc-demo');
    await page.getByText('rec-src',{exact:true}).first().waitFor({timeout:30000});
    await page.getByText('rec-dst',{exact:true}).first().waitFor({timeout:30000});
    await page.screenshot({path:out+'/01-experiment-running.png'});
    await page.goto(base+'/vnc?vm=vnc-demo/rec-src');
    const canvas=page.getByRole('application',{name:'Console of VM rec-src in experiment vnc-demo'}).locator('canvas');
    await canvas.waitFor({timeout:60000});
    await page.getByRole('button',{name:/Connected/}).first().waitFor({timeout:60000});
    // A connected VNC transport is not proof that the guest display is ready.
    // Wake the console and wait for a visible boot/login screen, not a black frame.
    await canvas.click();
    await page.keyboard.press('Shift');
    let ready = false;
    for (let i = 0; i < 36; i++) {
      ready = await canvas.evaluate(c => {
        const ctx = c.getContext('2d');
        if (!ctx || !c.width || !c.height) return false;
        const pixels = ctx.getImageData(0,0,c.width,c.height).data;
        let lit = 0;
        for (let p=0;p<pixels.length;p+=16) {
          if (pixels[p]+pixels[p+1]+pixels[p+2] > 90) lit++;
          if(lit>30) return true;
        }
        return false;
      });
      if (ready) break;
      if (i % 6 === 0) await page.keyboard.press('Shift');
      await sleep(5000);
    }
    await page.screenshot({path:out+'/02-console.png'});
    assert.ok(ready, 'Guest console stayed black for 180 seconds; inspect VM boot diagnostics');
    const kb=json(await call('rec-src','recordings','POST',{type:'kb'},process.env.ADMIN_TOKEN,201));
    await call('rec-src','recordings','POST',{type:'kb'},process.env.ADMIN_TOKEN,409);
    await call('rec-src','recordings/'+kb.id,'GET',undefined,process.env.ADMIN_TOKEN,409);
    await canvas.click();
    await page.keyboard.type('phenix-vnc-test',{delay:150});
    await page.screenshot({path:out+'/03-recording-keyboard.png'});
    await call('rec-src','recordings?type=kb','DELETE');
    const events=await call('rec-src','recordings/'+kb.id);
    assert.match(events.toString(),/KeyEvent/);
    fs.writeFileSync(out+'/keyboard.kb',events);
    await call('rec-dst','playback','POST',{recording:kb.id,vm:'rec-src'},process.env.ADMIN_TOKEN,204);
    await page.goto(base+'/vnc?vm=vnc-demo/rec-dst');
    await page.getByRole('button',{name:/Connected/}).first().waitFor({timeout:60000});
    await sleep(3000);
    await page.screenshot({path:out+'/06-playback-target.png'});
    await page.goto(base+'/vnc?vm=vnc-demo/rec-src');
    await page.getByRole('button',{name:/Connected/}).first().waitFor({timeout:60000});
    const fb=json(await call('rec-src','recordings','POST',{type:'fb'},process.env.ADMIN_TOKEN,201));
    await canvas.click();
    await page.keyboard.type('-screen',{delay:150});
    await sleep(10000);
    await call('rec-src','recordings?type=fb','DELETE');
    const frame=await call('rec-src','recordings/'+fb.id);
    assert.ok(zlib.gunzipSync(frame).length>0);
    fs.writeFileSync(out+'/screen.fb',frame);
    await call('rec-src','recordings','GET',undefined,process.env.VIEWER_TOKEN);
    await call('rec-src','recordings/'+kb.id,'GET',undefined,process.env.VIEWER_TOKEN);
    await call('rec-src','recordings','POST',{type:'kb'},process.env.VIEWER_TOKEN,403);
    await call('rec-src','recordings','DELETE',undefined,process.env.VIEWER_TOKEN,403);
    await call('rec-dst','playback','POST',{recording:kb.id,vm:'rec-src'},process.env.VIEWER_TOKEN,403);
    console.log('Live API smoke checks passed; guest command execution and browser framebuffer playback not yet proven.');
  } finally { await browser.close(); }
})().catch(e=>{ console.error(e.message); process.exitCode=1; });
